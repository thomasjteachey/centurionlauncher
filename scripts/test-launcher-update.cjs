// Runs the self-update scripts (src/main/modules/launcherUpdateScript.ts) for
// real: a stand-in launcher is replaced and reopened. Each step runs under the
// PowerShell installed here and, where the optional feature is present, under
// 2.0, which is what Windows 7 has.
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const esbuild = require('esbuild');

const repo = path.resolve(__dirname, '..');
const system = path.join(process.env.SystemRoot, 'System32');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const utf16 = text => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);

async function until(check, what) {
    for (let i = 0; i < 150; i++) {
        if (check()) return;
        await sleep(100);
    }
    throw new Error(`Timed out: ${what}`);
}

async function main() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'launcher-update-'));
    try {
        const outfile = path.join(root, 'script.cjs');
        await esbuild.build({
            absWorkingDir: repo, outfile, bundle: true, platform: 'node', format: 'cjs',
            tsconfig: 'tsconfig.node.json', entryPoints: ['src/main/modules/launcherUpdateScript.ts'], logLevel: 'error'
        });
        const { replaceScript, brokerScript } = require(outfile);

        const old = spawnSync('powershell.exe', ['-Version', '2', '-NoProfile', '-Command', '$PSVersionTable.PSVersion.Major'], { encoding: 'utf8' });
        const versions = [[]];
        if (old.stdout.trim() === '2') versions.push(['-Version', '2']);
        else console.warn('PowerShell 2.0 is not installed here: the Windows 7 half of this test was skipped.');

        for (const version of versions) {
            const label = version.length ? 'PowerShell 2.0' : 'installed PowerShell';
            // An apostrophe and a space, since a player's folder can have both.
            const dir = path.join(root, `it's ${version.length ? 'two' : 'new'}`);
            fs.mkdirSync(dir);
            const at = name => path.join(dir, name);
            // Exits at once when started, so nothing is left running.
            fs.copyFileSync(path.join(system, 'whoami.exe'), at('new.exe'));
            fs.writeFileSync(at('Launcher.exe'), 'old launcher');
            fs.writeFileSync(at('installed.version'), '1.0.0');
            const wanted = fs.readFileSync(at('new.exe'));

            const closing = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
            fs.writeFileSync(at('helper.ps1'), utf16(replaceScript({
                source: at('new.exe'), target: at('Launcher.exe'), backup: at('Launcher.exe.old'),
                candidate: at('Launcher.exe.update'), log: at('update.log'), ready: at('ready.tmp'),
                versionFile: at('installed.version'), newVersion: '1.0.1', scriptPath: at('helper.ps1'),
                brokerPath: at('broker.ps1'), helperErrorPath: at('error.log'),
                launcherPid: closing.pid, wrapperPid: closing.pid
            })));
            fs.writeFileSync(at('broker.ps1'), utf16(brokerScript(
                `powershell.exe ${version.join(' ')} -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File "${at('helper.ps1')}"`
            )));
            try {
                const broker = spawnSync('powershell.exe', [...version, '-NoLogo', '-NoProfile', '-NonInteractive',
                    '-ExecutionPolicy', 'Bypass', '-File', at('broker.ps1')], { encoding: 'utf8' });
                assert.equal(broker.status, 0, `${label}: ${broker.stderr}`);
                await until(() => fs.existsSync(at('ready.tmp')), `${label}: the helper never reported ready`);
                assert.equal(fs.readFileSync(at('Launcher.exe'), 'utf8'), 'old launcher', `${label}: replaced while still open`);
            } finally {
                closing.kill();
            }
            await until(() => !fs.existsSync(at('helper.ps1')),
                `${label}: ${fs.existsSync(at('update.log')) ? fs.readFileSync(at('update.log'), 'utf8') : 'no log'}`);
            assert.ok(fs.readFileSync(at('Launcher.exe')).equals(wanted), `${label}: wrong launcher installed`);
            assert.equal(fs.readFileSync(at('installed.version'), 'latin1'), '1.0.1');
            assert.match(fs.readFileSync(at('update.log'), 'utf8'), /succeeded on attempt 1\. Relaunched/);
            for (const name of ['Launcher.exe.old', 'Launcher.exe.update', 'new.exe', 'ready.tmp', 'broker.ps1'])
                assert.ok(!fs.existsSync(at(name)), `${label}: ${name} was left behind`);
            console.log(`Self-update works under ${label}.`);
        }
    } finally {
        await sleep(300);
        fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
