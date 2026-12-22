const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const esbuild = require('esbuild');

const repo = path.resolve(__dirname, '..');
const archives = [
    'Data/common.MPQ', 'Data/enUS/locale-enUS.MPQ', 'Data/enUS/patch-enUS-A.MPQ',
    ...['F', 'G', 'H', 'R', 'T', 'U', 'V'].map(letter => 'Data/patch-' + letter + '.MPQ'),
    'CenturionOptions/DisabledGraphics/Data/patch-Y.MPQ',
    ...['stock', 'original', 'players', 'all'].map(name => 'CenturionOptions/ModelProfiles/' + name + '.MPQ'),
    'Interface/AddOns/CENTURION_GMMinimapLayout/CENTURION_GMMinimapLayout.toc'
];
const runtime = ['WowClient64.exe', 'XvidDecoder.dll', 'msvcp140.dll', 'msvcp140_atomic_wait.dll',
    'vcruntime140.dll', 'vcruntime140_1.dll', 'forever_data/ar_world_light.txt'];
const old = ['AnimSpeedFix.ini', 'AnimSpeedFix.log', 'Battle.net.dll', 'WoW.exe', 'Lumenveil/effect.ini'];
const keep = ['WTF/Account/Test/SavedVariables/Custom.lua', 'Screenshots/family.jpg',
    'Interface/AddOns/PlayerAddon/PlayerAddon.toc', 'Vulkan/shaders/current.spv',
    'Logs/gx.log', 'CenturionLauncher.exe', 'Personal/notes.txt'];
const stale = ['Interface/FrameXML/BuffFrame.lua', 'Interface/GlueXML/GlueXML.toc',
    'Data/enUS/patch-enUS-T.MPQ', 'Interface/AddOns/CENTURION_AbsorbBar/old.lua'];

function entry(name) {
    return {path: name, size: Buffer.byteLength(name), sha256: createHash('sha256').update(name).digest('hex')};
}

async function checkGraphicsDefaults(fixture, install) {
    const core = 'hd-textures,hd-creatures,hd-spells,hd-players';
    const six = core + ',forever-skyboxes,forever-weather';
    const active = 'CenturionOptions/ActiveTestPacks.txt';
    const marker = 'CenturionOptions/LiveGraphics.enabled';
    const config = 'WTF/Config.wtf';
    const unrelated = 'SET hdAO "1"\nSET gxVSyncExtra "keep"\nSET Sound_MasterVolume "0.4"\n';
    const legacyConfig = '  set GXVSYNC "1"\nSET gxAPI "d3d9"\n' + unrelated + '\tSeT\tgxVSync\t"1"';
    const customConfig = 'SET gxApi "vulkan"\r\nSET gxVSync "1"\r\n';
    const weather = 'Data/patch-J.MPQ';
    const skyboxes = 'CenturionOptions/DisabledGraphics/Data/patch-K.MPQ';
    const cases = [
        {name: 'fresh', expected: six},
        {name: 'legacy empty', legacy: [], config: legacyConfig, expected: six},
        {name: 'legacy custom', legacy: ['hd-creatures', 'hd-spells'], expected: six},
        {name: 'legacy battlegrounds', legacy: ['world-terrain', 'hd-bgs'],
            expected: 'hd-textures,hd-creatures,hd-spells,hd-bgs,hd-players,forever-skyboxes,forever-weather'},
        {name: 'legacy Alt World', legacy: ['hd-bgs', 'world-terrain'],
            expected: 'hd-textures,hd-creatures,hd-spells,world-terrain,hd-players,forever-weather'},
        {name: 'no optional archives', optional: [], expected: core},
        {name: 'only weather', optional: [weather], expected: core + ',forever-weather'},
        {name: 'only skyboxes', optional: [skyboxes], expected: core + ',forever-skyboxes'},
        {name: 'alternate locations', optional: ['CenturionOptions/DisabledGraphics/Data/patch-J.MPQ', 'Data/patch-K.MPQ'], expected: six},
        {name: 'existing opt out', saved: 'none', legacy: ['hd-bgs'], expected: 'none'},
        {name: 'existing custom', saved: 'hd-spells,forever-skyboxes', expected: 'hd-spells,forever-skyboxes'},
        {name: 'existing Alt World', saved: 'world-terrain,forever-weather', expected: 'world-terrain,forever-weather'},
        {name: 'existing marker', configured: true, legacy: [], config: customConfig, expected: 'none'},
        {name: 'existing receipt', migrated: true, config: unrelated + 'SET GXVSYNC "1"\n', expected: 'none'},
        {name: 'repair missing marker', migrated: true, force: true, config: unrelated, expected: 'none'}
    ];
    for (const c of cases) {
        const root = path.join(fixture, c.name);
        async function write(name, content = name) {
            const target = path.join(root, name);
            await fs.mkdir(path.dirname(target), {recursive: true});
            await fs.writeFile(target, content);
        }
        const files = [...archives, ...(c.optional ?? [weather, skyboxes])];
        const manifest = {schema: 1, release: '1.2.36', archives: files.map(entry),
            runtime: runtime.map(entry), bundle: entry('runtime.zip')};
        for (const file of [...files, ...runtime]) await write(file);
        if (c.legacy) await write('.launcher/settings.json', JSON.stringify({optionalPatches: c.legacy}));
        if (c.saved) await write(active, c.saved + '\n');
        if (c.config) await write(config, c.config);
        if (c.configured) await write(marker);
        if (c.migrated) await write('.launcher/mados-install.json', JSON.stringify({release: '1.2.35', complete: true}));
        const update = force => install(root, manifest, () => {}, () => assert.fail('unexpected transfer'), force);
        const read = () => fs.readFile(path.join(root, active), 'utf8');
        const readConfig = () => fs.readFile(path.join(root, config), 'utf8');
        await update(!!c.force);
        assert.equal(await read(), c.expected + '\n', c.name);
        if (c.configured) assert.equal(await readConfig(), c.config, c.name);
        if (c.migrated) assert.equal(await readConfig(), c.config + 'SET gxApi "vulkan"\n', c.name);
        if (c.config === legacyConfig) {
            assert.equal(await readConfig(), unrelated + 'SET gxApi "vulkan"\nSET gxVSync "0"\n', c.name);
        }
        if (c.name === 'fresh') {
            assert.equal(await readConfig(), 'SET gxApi "vulkan"\r\nSET gxVSync "0"\r\n');
            await write(config, customConfig);
            await write(active, 'none\n');
            manifest.release = '1.2.37';
            await update(false);
            assert.equal(await read(), 'none\n', 'upgrade preserves opt out');
            assert.equal(await readConfig(), customConfig, 'upgrade preserves VSync');
            await write(active, 'hd-players,forever-weather\n');
            await update(true);
            assert.equal(await read(), 'hd-players,forever-weather\n', 'Force Update preserves choices');
            assert.equal(await readConfig(), customConfig, 'Force Update preserves VSync');
        }
    }
    console.log('Verified initial VSync and graphics packs, legacy migration, optional archives and saved choices on update and repair.');
}

async function run() {
    const fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'centurion-mixed-install-'));
    const client = path.join(fixture, 'client');
    const write = async (name, data = name) => {
        const target = path.join(client, name);
        await fs.mkdir(path.dirname(target), {recursive: true});
        await fs.writeFile(target, data);
    };
    try {
        const installer = path.join(fixture, 'installer.cjs');
        await esbuild.build({
            absWorkingDir: repo, entryPoints: ['src/main/modules/madosRelease.ts'], outfile: installer,
            bundle: true, platform: 'node', format: 'cjs', tsconfig: 'tsconfig.node.json',
            define: {__MADOS_RELEASE__: '{}'},
            plugins: [{name: 'fixture-logger', setup(build) {
                build.onResolve({filter: /^yauzl-promise$/}, () => ({path: require.resolve('yauzl-promise'), external: true}));
                build.onResolve({filter: /(?:modules\/|^\.\/)logger$/}, () => ({path: 'logger', namespace: 'fixture'}));
                build.onLoad({filter: /.*/, namespace: 'fixture'}, () => ({contents: 'export default {log(){}};'}));
            }}]
        });
        const {installMadosManifest, retireLegacyClientFiles} = require(installer);
        const manifest = {schema: 1, release: '1.2.31', archives: archives.map(entry),
            runtime: runtime.map(entry), bundle: entry('runtime.zip')};
        for (const name of [...archives, ...runtime, ...keep, ...old, ...stale]) await write(name);
        await write('.launcher/mados-install.json', JSON.stringify({release: '1.2.26', complete: true, nativeUiMigrated: true}));
        await checkGraphicsDefaults(fixture, installMadosManifest);
        const patch = 'Data/enUS/patch-enUS-A.MPQ';
        await write(patch, 'X'.repeat(patch.length));
        const repaired = [];
        await installMadosManifest(client, manifest, () => {}, async (file, target) => {
            repaired.push(file.path);
            await fs.writeFile(target, file.path);
        });
        assert.deepEqual(repaired, [patch]);
        for (const name of [...old, ...stale]) {
            await assert.rejects(fs.stat(path.join(client, name)), {code: 'ENOENT'}, name);
        }
        for (const name of [...archives, ...runtime, ...keep]) {
            assert.equal(await fs.readFile(path.join(client, name), 'utf8'), name, name);
        }
        const backup = path.join(client, '.launcher', 'retired-client');
        const first = await fs.readdir(backup);
        assert.equal(first.length, 1);
        for (const name of old) assert.equal(await fs.readFile(path.join(backup, first[0], name), 'utf8'), name);
        await retireLegacyClientFiles(client);
        assert.deepEqual(await fs.readdir(backup), first);
        await write('AnimSpeedFix.ini', 'restored after upgrade');
        await retireLegacyClientFiles(client);
        await assert.rejects(fs.stat(path.join(client, 'AnimSpeedFix.ini')), {code: 'ENOENT'});
        assert.equal((await fs.readdir(backup)).length, 2);
        console.log('Verified mixed-install upgrade, archive repair, UI cleanup, backups and repeated cleanup before Play.');
    } finally {
        await fs.rm(fixture, {recursive: true, force: true});
    }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
