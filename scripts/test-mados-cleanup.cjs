const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { loadInstaller, publish, downloads } = require('./mados-patch-fixture.cjs');

const old = ['AnimSpeedFix.ini', 'AnimSpeedFix.log', 'Battle.net.dll', 'WoW.exe', 'Lumenveil/effect.ini'];
const keep = ['WTF/Account/Test/SavedVariables/Custom.lua', 'Screenshots/family.jpg',
    'Interface/AddOns/PlayerAddon/PlayerAddon.toc', 'Vulkan/shaders/current.spv',
    'Logs/gx.log', 'CenturionLauncher.exe', 'Personal/notes.txt'];
const stale = ['Interface/FrameXML/BuffFrame.lua', 'Interface/GlueXML/GlueXML.toc',
    'Data/enUS/patch-enUS-T.MPQ', 'Interface/AddOns/CENTURION_AbsorbBar/old.lua'];

async function checkGraphicsDefaults(fixture, {mpqPaths, runtime, extras, setArchives, migrateMados}) {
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
    const archives = mpqPaths.filter(file => file !== weather && file !== skyboxes);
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
        await setArchives([...archives, ...(c.optional ?? [weather, skyboxes])]);
        for (const file of [...mpqPaths, ...runtime, ...extras]) await write(file);
        if (c.legacy) await write('.launcher/settings.json', JSON.stringify({optionalPatches: c.legacy}));
        if (c.saved) await write(active, c.saved + '\n');
        if (c.config) await write(config, c.config);
        if (c.configured) await write(marker);
        if (c.migrated) await write('.launcher/mados-install.json', JSON.stringify({release: '1.2.35', complete: true}));
        const update = force => migrateMados(root, 'centurion', () => {}, force);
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
            await publish('patch-J', [[weather, weather]], '1.00002');
            await update(false);
            assert.equal(await read(), 'none\n', 'upgrade preserves opt out');
            assert.equal(await readConfig(), customConfig, 'upgrade preserves VSync');
            await write(active, 'hd-players,forever-weather\n');
            await update(true);
            assert.equal(await read(), 'hd-players,forever-weather\n', 'Force Update preserves choices');
            assert.equal(await readConfig(), customConfig, 'Force Update preserves VSync');
        }
    }
    assert.deepEqual(downloads, [], 'matching assets require no transfers');
    await setArchives();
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
        const installer = await loadInstaller(fixture);
        const {mpqPaths, runtime, extras, migrateMados, retireLegacyClientFiles} = installer;
        await checkGraphicsDefaults(fixture, installer);
        for (const name of [...mpqPaths, ...runtime, ...extras, ...keep, ...old, ...stale]) await write(name);
        await write('.launcher/mados-install.json', JSON.stringify({release: '1.2.26', complete: true, nativeUiMigrated: true}));
        const patch = 'Data/enUS/patch-enUS-A.MPQ';
        await write(patch, 'X'.repeat(patch.length));
        await migrateMados(client, 'centurion', () => {});
        assert.deepEqual(downloads, ['patch-enUS-A.zip']);
        for (const name of [...old, ...stale]) {
            await assert.rejects(fs.stat(path.join(client, name)), {code: 'ENOENT'}, name);
        }
        for (const name of [...mpqPaths, ...runtime, ...extras, ...keep]) {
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
