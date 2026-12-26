// Run with node scripts/test-mados-patches.cjs. No network or real game files.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { loadInstaller, publish, files, downloads } = require('./mados-patch-fixture.cjs');

async function run() {
    const fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'centurion-patches-'));
    try {
        const { mpqPaths, runtime, extras, hasMadosPatchUpdate, migrateMados, syncRealmPack } = await loadInstaller(fixture);
        const root = path.join(fixture, 'client');
        const write = async (file, data) => {
            const target = path.join(root, file);
            await fs.mkdir(path.dirname(target), {recursive: true});
            await fs.writeFile(target, data);
        };
        const read = file => fs.readFile(path.join(root, file), 'utf8');
        const update = () => migrateMados(root, () => {});
        const pending = () => hasMadosPatchUpdate(root);
        const receipt = '.launcher/mados-install.json';
        const patch = 'Data/enUS/patch-enUS-A.MPQ';
        const name = 'patch-enUS-A';
        for (const file of [...mpqPaths, ...runtime, ...extras]) await write(file, file);
        await write(receipt, JSON.stringify({release: '1.2.36', complete: true, nativeUiMigrated: true}));
        await write(patch, 'x'.repeat(patch.length));
        await update();
        assert.deepEqual(downloads.splice(0), [name + '.zip'], 'migration reuses matching files');
        assert.equal(await read(patch), patch);
        assert.equal(await pending(), false);
        await update();
        assert.deepEqual(downloads, [], 'unchanged versions require no ZIPs');

        await fs.unlink(path.join(root, patch));
        assert.equal(await pending(), true, 'a missing MPQ must be restored even at the current version');
        await update();
        assert.deepEqual(downloads.splice(0), [name + '.zip']);
        assert.equal(await read(patch), patch);

        await publish(name, [[patch, 'new spell data']], '1.00002');
        assert.equal(await pending(), true);
        await update();
        assert.deepEqual(downloads.splice(0), [name + '.zip']);
        assert.equal(await read(patch), 'new spell data');
        assert.equal(await pending(), false);

        await publish(name, [[patch, 'next spell data']], '1.00003');
        const good = files.get(name + '.zip');
        files.set(name + '.zip', Buffer.alloc(good.length));
        await assert.rejects(update());
        assert.equal(await read(patch), 'new spell data', 'failed verification preserves the active file');
        assert.equal(await pending(), true);
        assert.ok(downloads.length && downloads.every(file => file === name + '.zip'));
        downloads.length = 0;
        files.set(name + '.zip', good);
        await update();
        assert.equal(await read(patch), 'next spell data');
        assert.equal(await pending(), false);
        assert.deepEqual(downloads.splice(0), [name + '.zip']);

        await publish('runtime', runtime.map(file => [file, file === 'WowClient64.exe' ? 'new runtime' : file]), '1.00002');
        assert.equal(await pending(), true);
        await update();
        assert.deepEqual(downloads, ['runtime.zip']);
        assert.equal(await read('WowClient64.exe'), 'new runtime');
        assert.equal(await pending(), false);

        // A realm's data pack is loaded only while that realm is selected.
        const parked = 'CenturionOptions/Realms/eternity.MPQ';
        const slot = 'Data/patch-{.MPQ';
        const slotInfo = () => fs.stat(path.join(root, slot), {bigint: true});
        assert.ok(mpqPaths.includes(parked));
        await syncRealmPack(root);
        await assert.rejects(slotInfo(), {code: 'ENOENT'});
        await syncRealmPack(root, 'eternity');
        assert.equal(await read(slot), parked);
        const loaded = await slotInfo();
        await syncRealmPack(root, 'eternity');
        assert.equal((await slotInfo()).ino, loaded.ino, 'an unchanged pack is not copied again');
        await new Promise(resolve => setTimeout(resolve, 20));
        await publish('eternity', [[parked, 'new realm data']], '1.00002');
        await update();
        assert.equal(await read(slot), parked, 'an update leaves the loaded copy for the next start');
        assert.equal(await pending(), false, 'the loaded copy is not a package file');
        await syncRealmPack(root, 'eternity');
        assert.equal(await read(slot), 'new realm data');
        await syncRealmPack(root);
        await assert.rejects(slotInfo(), {code: 'ENOENT'});
        assert.equal(await read(parked), 'new realm data');
        await fs.unlink(path.join(root, parked));
        await assert.rejects(syncRealmPack(root, 'eternity'), /Force Update/);
        await assert.rejects(syncRealmPack(root, 'nowhere'), /Unknown realm data pack/);
        console.log('Verified migration, independent MPQ and runtime updates, unchanged files, corrupt downloads, retry and realm data packs.');
    } finally {
        await fs.rm(fixture, {recursive: true, force: true});
    }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
