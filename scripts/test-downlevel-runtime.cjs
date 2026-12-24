// Checks src/main/modules/downlevelRuntime.ts against a pretend Windows version
// and a pretend System32, since no Windows 7 or 8 machine is at hand.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const esbuild = require('esbuild');

const repo = path.resolve(__dirname, '..');
const bundled = ['ucrtbase.dll', 'api-ms-win-crt-runtime-l1-1-0.dll', 'd3dcompiler_47.dll'];

async function main() {
    const fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'downlevel-'));
    try {
        const outfile = path.join(fixture, 'downlevel.cjs');
        await esbuild.build({
            absWorkingDir: repo, outfile, bundle: true, platform: 'node', format: 'cjs',
            tsconfig: 'tsconfig.node.json', entryPoints: ['src/main/modules/downlevelRuntime.ts'], logLevel: 'error'
        });
        const { installDownlevelRuntime } = require(outfile);

        const resources = path.join(fixture, 'resources');
        await fs.mkdir(path.join(resources, 'downlevel'), { recursive: true });
        for (const name of bundled) await fs.writeFile(path.join(resources, 'downlevel', name), 'bundled ' + name);
        Object.defineProperty(process, 'resourcesPath', { value: resources, configurable: true });
        Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });

        let step = 0;
        const run = async (release, systemFiles, clientFiles = {}) => {
            const root = path.join(fixture, String(++step));
            const system = path.join(root, 'Windows', 'System32');
            const client = path.join(root, 'client');
            await fs.mkdir(system, { recursive: true });
            await fs.mkdir(client, { recursive: true });
            for (const name of systemFiles) await fs.writeFile(path.join(system, name), 'system');
            for (const [name, text] of Object.entries(clientFiles)) await fs.writeFile(path.join(client, name), text);
            process.env.SystemRoot = path.join(root, 'Windows');
            os.release = () => release;
            await installDownlevelRuntime(client);
            return { client, names: (await fs.readdir(client)).sort() };
        };
        const all = [...bundled].sort();
        const runtime = bundled.filter(name => name !== 'd3dcompiler_47.dll').sort();

        // Windows 7 with neither library: everything is placed beside the client.
        assert.deepEqual((await run('6.1.7601', [])).names, all);
        // Windows 8.1 has the shader compiler but may lack the C runtime.
        assert.deepEqual((await run('6.3.9600', ['d3dcompiler_47.dll'])).names, runtime);
        // Windows 7 with the C runtime update but no shader compiler.
        assert.deepEqual((await run('6.1.7601', ['ucrtbase.dll'])).names, ['d3dcompiler_47.dll']);
        // A system that has both gets nothing.
        assert.deepEqual((await run('6.2.9200', ['ucrtbase.dll', 'd3dcompiler_47.dll'])).names, []);
        // Windows 10 and newer are never touched.
        assert.deepEqual((await run('10.0.19045', [])).names, []);
        // A file already beside the client is left as it is.
        const kept = await run('6.1.7601', [], { 'ucrtbase.dll': 'theirs' });
        assert.deepEqual(kept.names, all);
        assert.equal(await fs.readFile(path.join(kept.client, 'ucrtbase.dll'), 'utf8'), 'theirs');

        // The main build carries no downlevel folder: nothing happens, no error.
        await fs.rm(path.join(resources, 'downlevel'), { recursive: true });
        assert.deepEqual((await run('6.1.7601', [])).names, []);

        console.log('Verified the Windows 7/8 runtime step: missing libraries placed, present ones and Windows 10+ left alone.');
    } finally {
        await fs.rm(fixture, { recursive: true, force: true });
    }
}

main().catch(error => { console.error(error); process.exit(1); });
