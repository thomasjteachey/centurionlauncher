import { execFile } from 'child_process';
import { isAbsolute, join } from 'path';
import { promisify } from 'util';

import fs from 'fs-extra';
import { z } from 'zod';

import { FileMap } from '~common/constants';
import { createTRPCRouter, publicProcedure } from '../trpc';

const run = promisify(execFile);
const isTestPack = (key: string) => key === 'hd-players' || !!FileMap[key]?.optional;

const getClientDirectory = async () => {
	const dir = process.env.CENTURION_REMASTERED_CLIENT;
	if (
		!dir || !isAbsolute(dir) ||
		!(await fs.pathExists(join(dir, 'WowClient64.exe'))) ||
		!(await fs.pathExists(join(dir, 'CenturionOptions', 'Sync-ModelProfile.ps1')))
	) {
		throw new Error('Open the Remastered test launcher from its desktop shortcut.');
	}
	return dir;
};

let launching = false;

export const remasteredRouter = createTRPCRouter({
	packs: publicProcedure.query(async () => {
		const dir = await getClientDirectory();
		const receipt = join(dir, 'CenturionOptions', 'ActiveTestPacks.txt');
		if (!(await fs.pathExists(receipt))) return [];
		return (await fs.readFile(receipt, 'utf8')).trim().split(',').filter(isTestPack);
	}),
	play: publicProcedure
		.input(z.array(z.string().refine(isTestPack)).max(10))
		.mutation(async ({ input }) => {
			if (launching) throw new Error('The Remastered client is starting.');
			launching = true;
			try {
				const dir = await getClientDirectory();
				const env = { ...process.env };
				delete env.PSModulePath;
				const powershell = join(process.env.SystemRoot || 'C:\\Windows',
					'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
				await run(powershell, [
					'-NoProfile', '-NonInteractive', '-File',
					join(dir, 'Launch-Azeroth-Remastered.ps1'),
					'-Packs', input.join(',') || 'none'
				], { cwd: dir, env, windowsHide: true });
			} catch (error) {
				const failure = error as Error & { stderr?: string };
				const message = failure.stderr?.split(/\r?\n/).find(line => line.trim());
				throw new Error(message?.trim() || failure.message);
			} finally {
				launching = false;
			}
		})
});
