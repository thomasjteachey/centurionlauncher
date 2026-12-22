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
