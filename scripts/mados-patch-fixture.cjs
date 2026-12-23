const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const esbuild = require('esbuild');
const JSZip = require('jszip');

const repo = path.resolve(__dirname, '..');
const files = new Map();
const downloads = [];

function filename(url) {
    const { pathname } = new URL(url);
    assert.equal(path.posix.dirname(pathname), '/downloads/mados/patches');
    const name = path.posix.basename(pathname);
    assert.ok(files.has(name), 'Unexpected request for ' + name);
    return name;
}

exports.updateFetch = async url => {
    const data = files.get(filename(url));
    return { ok: true, status: 200, text: async () => data, buffer: async () => Buffer.from(data) };
};
exports.resumableFetch = async (url, target) => {
    const name = filename(url);
    downloads.push(name);
    await fs.writeFile(target, files.get(name));
};

async function loadInstaller(fixture) {
    const outfile = path.join(fixture, 'installer.cjs');
    await esbuild.build({
        absWorkingDir: repo, outfile, bundle: true, platform: 'node', format: 'cjs',
        tsconfig: 'tsconfig.node.json', stdin: {
            resolveDir: repo, contents: [
                'export * from "./src/main/modules/madosRelease";',
                'export { mpqPaths, mpqPackages, runtimeRequired, minimapFiles } from "./src/main/modules/madosPatches";'
            ].join('\n')
        },
        plugins: [{ name: 'fixture-feed', setup(build) {
            build.onResolve({filter: /(?:modules\/|^\.\/)logger$/}, () => ({path: 'logger', namespace: 'logger'}));
            build.onLoad({filter: /.*/, namespace: 'logger'}, () => ({contents: 'export default {log(){}};'}));
            build.onResolve({filter: /^yauzl-promise$/}, () => ({path: require.resolve('yauzl-promise'), external: true}));
            build.onResolve({filter: /\/(resumableFetch|updateFetch)$/}, args => ({
                path: path.basename(args.path), namespace: 'fixture'
            }));
            build.onLoad({filter: /.*/, namespace: 'fixture'}, args => ({
                contents: 'export default require(' + JSON.stringify(__filename) + ').' + args.path
            }));
            build.onResolve({filter: /mados-patch-fixture\.cjs$/}, args => ({path: args.path, external: true}));
        }}]
    });
    const installer = require(outfile);
    const {mpqPaths, mpqPackages, runtimeRequired: runtime, minimapFiles} = installer;
    const extras = ['doublejump/000.djs', ...minimapFiles];
    const defaults = [...mpqPaths];

    async function publishArchives() {
        for (const [name, file] of mpqPackages) await publish(name, [[file, file]]);
    }

    // Older graphics layouts use a different set of required patches.
    async function setArchives(paths = defaults) {
        mpqPaths.splice(0, mpqPaths.length, ...paths);
        mpqPackages.clear();
        for (const file of paths) mpqPackages.set(path.posix.basename(file, '.MPQ'), file);
        await publishArchives();
    }
    await publishArchives();
    await publish('runtime', runtime.map(file => [file, file]));
    await publish('extras', extras.map(file => [file, file]));
    return { ...installer, setArchives, runtime, extras };
}

const checksum = (name, data) => [createHash('sha256').update(data).digest('hex'), Buffer.byteLength(data), name].join(' ');
async function publish(name, entries, version = '1.00001') {
    const zip = new JSZip();
    for (const [file, bytes] of entries) {
        zip.file(file.endsWith('.MPQ') ? path.posix.basename(file) : file, bytes, {createFolders: false});
    }
    const data = await zip.generateAsync({type: 'nodebuffer'});
    files.set(name + '.zip', data);
    files.set(name + '.sha256', [version, checksum(name + '.zip', data), ...entries.map(([file, bytes]) => checksum(file, bytes))].join('\n') + '\n');
    files.set(name + '.version', version);
    // Like publish-mados-patch.py, rebuild the index from every .version last.
    const index = {};
    for (const [file, text] of files) if (file.endsWith('.version')) index[file.slice(0, -8)] = text;
    files.set('versions.json', JSON.stringify(index));
}

Object.assign(exports, { loadInstaller, publish, files, downloads });
