// Run with node scripts/test-mados-patches.cjs. No network or real game files.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { loadInstaller, publish, files, downloads } = require('./mados-patch-fixture.cjs');

async function run() {
    const fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'centurion-patches-'));
    try {
        const { mpqPaths, runtime, extras, hasMadosPatchUpdate, migrateMados, syncRealmPacks } = await loadInstaller(fixture);
        const root = path.join(fixture, 'client');
        const write = async (file, data) => {
            const target = path.join(root, file);
            await fs.mkdir(path.dirname(target), {recursive: true});
            await fs.writeFile(target, data);
        };
        const read = file => fs.readFile(path.join(root, file), 'utf8');
        const update = (realm = 'centurion', force = false) => migrateMados(root, realm, () => {}, force);
        const pending = (realm = 'centurion') => hasMadosPatchUpdate(root, realm);
        const receipt = '.launcher/mados-install.json';
        const patch = 'Data/enUS/patch-enUS-A.MPQ';
        const name = 'patch-enUS-A';
        for (const file of [...mpqPaths, ...runtime, ...extras]) {
            if (!file.startsWith('CenturionOptions/Realms/')) await write(file, file);
        }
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
        assert.deepEqual(downloads.splice(0), ['runtime.zip']);
        assert.equal(await read('WowClient64.exe'), 'new runtime');
        assert.equal(await pending(), false);

        // A realm's data packs are loaded only while that realm is selected.
        const packs = ['eternity', 'eternity-world'];
        const parked = 'CenturionOptions/Realms/eternity.MPQ';
        const land = 'CenturionOptions/Realms/eternity-world.MPQ';
        const slot = 'Data/patch-{.MPQ';
        const landSlot = 'Data/patch-}.MPQ';
        const slotInfo = (name = slot) => fs.stat(path.join(root, name), {bigint: true});
        assert.ok(mpqPaths.includes(parked) && mpqPaths.includes(land));
        const installed = async () => JSON.parse(await read(receipt)).versions;
        assert.equal((await installed()).eternity, undefined);
        const index = files.get('versions.json');
        const incomplete = JSON.parse(index);
        delete incomplete['eternity-world'];
        files.set('versions.json', JSON.stringify(incomplete));
        assert.equal(await pending(), false, 'Centurion works without a published Eternity pack');
        await assert.rejects(pending('eternity'), /Invalid patch version for eternity-world/);
        files.set('versions.json', index);
        assert.deepEqual(await Promise.all([pending(), pending('eternity')]), [false, true]);
        await update('centurion', true);
        assert.deepEqual(downloads, [], 'Force Update skips unselected packs');
        await assert.rejects(read(parked), {code: 'ENOENT'});
        await assert.rejects(read(land), {code: 'ENOENT'});

        const worldZip = files.get('eternity-world.zip');
        files.set('eternity-world.zip', Buffer.alloc(worldZip.length));
        await assert.rejects(update('eternity'));
        assert.equal(await pending(), false, 'failed realm-only download leaves Centurion playable');
        assert.equal(await pending('eternity'), true);
        files.set('eternity-world.zip', worldZip);
        downloads.length = 0;
        await update('eternity');
        assert.deepEqual(downloads.splice(0), ['eternity-world.zip'], 'reuse the first verified pack');
        assert.equal(await pending('eternity'), false);
        await syncRealmPacks(root);
        await assert.rejects(slotInfo(), {code: 'ENOENT'});
        await syncRealmPacks(root, packs);
        assert.equal(await read(slot), parked);
        assert.equal(await read(landSlot), land);
        const loaded = await slotInfo();
        assert.equal(loaded.ino, (await fs.stat(path.join(root, parked), {bigint: true})).ino, 'the pack is not stored twice');
        await syncRealmPacks(root, packs);
        assert.equal((await slotInfo()).ino, loaded.ino, 'an unchanged pack is not copied again');
        await new Promise(resolve => setTimeout(resolve, 20));
        await publish('eternity', [[parked, 'new realm data']], '1.00002');
        assert.equal(await pending(), false, 'an Eternity change does not prompt Centurion');
        assert.equal(await pending('eternity'), true);
        await publish(name, [[patch, 'shared update']], '1.00004');
        await update();
        assert.deepEqual(downloads.splice(0), [name + '.zip']);
        assert.equal((await installed()).eternity, '1.00001', 'the parked version is preserved');
        assert.equal(await read(parked), parked);
        assert.equal(await pending('eternity'), true);
        await update('eternity');
        assert.deepEqual(downloads.splice(0), ['eternity.zip']);
        assert.equal(await read(slot), parked, 'an update leaves the loaded copy for the next start');
        assert.equal(await pending('eternity'), false, 'the loaded copy is not a package file');
        const landBefore = await slotInfo(landSlot);
        await syncRealmPacks(root, packs);
        assert.equal(await read(slot), 'new realm data');
        assert.equal((await slotInfo(landSlot)).ino, landBefore.ino, 'the other pack stays');
        await syncRealmPacks(root, ['eternity']);
        await assert.rejects(slotInfo(landSlot), {code: 'ENOENT'}, 'a realm with one pack does not keep the second');
        await syncRealmPacks(root, packs);

        // Without hard links the packs are copied.
        await syncRealmPacks(root);
        const { link } = fs;
        fs.link = async () => { throw Object.assign(new Error('no links'), {code: 'EPERM'}); };
        try {
            await syncRealmPacks(root, packs);
        } finally {
            fs.link = link;
        }
        assert.equal(await read(slot), 'new realm data');
        assert.equal(await read(landSlot), land);
        const copied = await slotInfo();
        assert.notEqual(copied.ino, (await fs.stat(path.join(root, parked), {bigint: true})).ino, 'a real copy');
        await syncRealmPacks(root, packs);
        assert.equal((await slotInfo()).ino, copied.ino, 'an unchanged copy is not made again');

        await syncRealmPacks(root);
        await assert.rejects(slotInfo(), {code: 'ENOENT'});
        await assert.rejects(slotInfo(landSlot), {code: 'ENOENT'});
        assert.equal(await read(parked), 'new realm data');
        assert.equal(await read(land), land);
        await fs.unlink(path.join(root, parked));
        assert.equal(await pending(), false);
        assert.equal(await pending('eternity'), true, 'only Eternity needs its missing pack restored');
        await assert.rejects(syncRealmPacks(root, packs), /Force Update/);
        await assert.rejects(syncRealmPacks(root, ['nowhere']), /Unknown realm data pack/);
        console.log('Verified migration, independent MPQ and runtime updates, unchanged files, corrupt downloads, retry and realm data packs.');
    } finally {
        await fs.rm(fixture, {recursive: true, force: true});
    }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
