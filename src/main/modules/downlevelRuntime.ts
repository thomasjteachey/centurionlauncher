import os from 'node:os';
import { join } from 'node:path';

import fs from 'fs-extra';

// Windows 7, 8 and 8.1 can lack two system libraries that WowClient64.exe
// needs: the Universal C Runtime (an optional update there) and the Direct3D
// shader compiler (missing from Windows 7 without its platform update). The
// launcher built for those systems (scripts/build-legacy.ps1) carries both in
// resources/downlevel and puts whichever the system lacks beside the client.
// Windows 10 and newer always have them, and the main build does not carry them.
const COMPILER = 'd3dcompiler_47.dll';

export async function installDownlevelRuntime(clientDir: string) {
	if (process.platform !== 'win32' || Number.parseInt(os.release(), 10) >= 10) return;
	const source = join(process.resourcesPath, 'downlevel');
	if (!(await fs.pathExists(source))) return;

	const system = join(process.env.SystemRoot || 'C:\\Windows', 'System32');
	const hasRuntime = await fs.pathExists(join(system, 'ucrtbase.dll'));
	const hasCompiler = await fs.pathExists(join(system, COMPILER));
	for (const name of await fs.readdir(source)) {
		if (name.toLowerCase() === COMPILER ? hasCompiler : hasRuntime) continue;
		const target = join(clientDir, name);
		if (!(await fs.pathExists(target))) await fs.copy(join(source, name), target);
	}
}
