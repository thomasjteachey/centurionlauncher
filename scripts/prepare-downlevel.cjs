// Fills release-tools/downlevel with the two system libraries WowClient64.exe
// needs that Windows 7, 8 and 8.1 can lack: the Universal C Runtime, from the
// Windows SDK, and Electron's own Direct3D shader compiler. The launcher puts
// them beside the client there (src/main/modules/downlevelRuntime.ts).
const fs = require('node:fs');
const path = require('node:path');

const repo = path.resolve(__dirname, '..');
const electron = path.join(repo, 'node_modules', 'electron');
const target = path.join(repo, 'release-tools', 'downlevel');

// Electron 23 and newer do not start on Windows 7, 8 or 8.1.
const { version } = JSON.parse(fs.readFileSync(path.join(electron, 'package.json'), 'utf8'));
if (version.split('.')[0] !== '22') throw new Error(`Electron ${version} does not run on Windows 7 and 8; use 22.`);

const redist = path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Windows Kits', '10', 'Redist');
const source = (fs.existsSync(redist) ? fs.readdirSync(redist) : [])
    .filter(name => /^[\d.]+$/.test(name))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
    .map(name => path.join(redist, name, 'ucrt', 'DLLs', 'x64'))
    .filter(dir => fs.existsSync(path.join(dir, 'ucrtbase.dll')))
    .pop();
if (!source) throw new Error('The Windows SDK Universal C Runtime (Redist\\<version>\\ucrt\\DLLs\\x64) is not installed.');

fs.rmSync(target, { recursive: true, force: true });
fs.mkdirSync(target, { recursive: true });
for (const name of fs.readdirSync(source).filter(name => /\.dll$/i.test(name)))
    fs.copyFileSync(path.join(source, name), path.join(target, name));
fs.copyFileSync(path.join(electron, 'dist', 'd3dcompiler_47.dll'), path.join(target, 'd3dcompiler_47.dll'));
console.log(`Prepared ${fs.readdirSync(target).length} libraries for Windows 7 and 8 from ${source}`);
