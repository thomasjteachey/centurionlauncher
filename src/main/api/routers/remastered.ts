import { execFile, spawn, type ChildProcess } from 'child_process';
import { randomUUID } from 'node:crypto';
import { isAbsolute, join } from 'path';
import { promisify } from 'util';

import fs from 'fs-extra';
import { z } from 'zod';

import {
	activeRemasteredPacks,
	DEFAULT_AZEROTHCORE_REALMLIST,
	DEFAULT_REALMLIST,
	FileMap,
	REALMS,
	REALM_IDS,
	type RealmId
} from '~common/constants';
import { getMainWindow } from '~main/index';
import { hasMadosPatchUpdate, migrateMados, readInstallState, retireLegacyClientFiles, retireNativeUiAddons, retireLooseUi, retireBattlefieldMinimapOverride, syncRealmPacks, type ReleaseProgress } from '~main/modules/madosRelease';
import { isGameRunning, trackGameProcess } from '~main/modules/updater';
import Preferences from '~main/modules/preferences';
import { hasMadosUpdate, installMadosUpdate, stageMadosUpdate } from '~main/modules/madosUpdate';
import { installDownlevelRuntime } from '~main/modules/downlevelRuntime';
import { isMadosLauncher, isMadosRelease } from '~common/launcherMode';

import { createTRPCRouter, publicProcedure } from '../trpc';

const run = promisify(execFile);
const isTestPack = (key: string) => key === 'hd-players' || !!FileMap[key]?.optional;
const launchScript = 'Launch-Azeroth-Remastered.ps1';
const liveGraphicsMarker = join('CenturionOptions', 'LiveGraphics.enabled');

let capabilities: Promise<boolean> | undefined;
const canRenderMados = () => {
	if (!capabilities) {
		capabilities = run(join(process.resourcesPath, 'mados-vulkan-probe.exe'), [], {
			windowsHide: true, timeout: 20000
		}).then(() => true, () => false);
	}
	return capabilities;
};

const configuredLocale = async (dir: string) => {
	const config = join(dir, 'WTF', 'Config.wtf');
	const value = await fs.readFile(config, 'utf8').catch(e => {
		if (e.code !== 'ENOENT') throw e;
		return '';
	});
	return /^\s*SET\s+locale\s+"([^"]+)"/im.exec(value)?.[1].toLowerCase() ?? 'enus';
};

const publicDirectory = async (dir?: string) => {
	if (!dir || !isAbsolute(dir)) return false;
	try {
		return (await fs.stat(dir)).isDirectory();
	} catch {
		return false;
	}
};

export const getRemasteredClientDir = () =>
	Preferences.data.clientDir ?? process.env.CENTURION_REMASTERED_CLIENT;

export const getMadosClientDir = () =>
	Preferences.data.clientDir ??
	process.env.CENTURION_MADOS_CLIENT ??
	process.env.PORTABLE_EXECUTABLE_DIR;

const isTestClientDir = async (dir: string | undefined, marker: string) => {
	if (!dir || !isAbsolute(dir)) return false;
	try {
		const [script, executable, requiredFile, data] = await Promise.all([
			fs.readFile(join(dir, launchScript), 'utf8'),
			fs.stat(join(dir, 'WowClient64.exe')),
			fs.stat(join(dir, marker)),
			fs.stat(join(dir, 'Data'))
		]);
		return executable.isFile() && requiredFile.isFile() && data.isDirectory()
			&& /\[switch\]\s*\$PrepareOnly\b/i.test(script);
	} catch {
		return false;
	}
};

export const isRemasteredClientDir = (dir?: string) =>
	isTestClientDir(dir, join('CenturionOptions', 'Sync-ModelProfile.ps1'));

export const isMadosClientDir = (dir?: string) => isMadosRelease ? publicDirectory(dir) : isTestClientDir(dir, liveGraphicsMarker);

export const madosClientMessage = 'Choose a Mados test folder with the in-game graphics pack build.';

const getClientDirectory = async () => {
	const dir = getRemasteredClientDir();
	if (!dir || !(await isRemasteredClientDir(dir))) {
		throw new Error('Select a Remastered test folder with the updated launch script in Settings.');
	}
	return dir;
};

const writeWtfSettings = async (file: string, settings: Record<string, string>) => {
	const previous = (await fs.pathExists(file)) ? await fs.readFile(file, 'utf8') : '';
	const eol = previous.includes('\r\n') ? '\r\n' : '\n';
	const keys = new Set(Object.keys(settings).map(key => key.toLowerCase()));
	const lines = previous.split(/\r?\n/).filter(line => {
		const key = /^\s*set\s+(\S+)/i.exec(line)?.[1];
		return !key || !keys.has(key.toLowerCase());
	});
	const retained = lines.join(eol).trimEnd();
	const updated = [
		retained,
		...Object.entries(settings).map(([key, value]) => 'SET ' + key + ' "' + value + '"')
	].filter(Boolean).join(eol) + eol;
	if (updated === previous) return;
	const staged = file + '.launcher-' + randomUUID();
	try {
		await fs.outputFile(staged, updated);
		await fs.rename(staged, file);
	} finally {
		await fs.remove(staged);
	}
};

const prepareGameSettings = async (dir: string, prefs: typeof Preferences.data, setDisplay: boolean) => {
	const { cleanWdb, borderlessFullscreen, selectedRealm } = prefs;
	const realm = REALMS[selectedRealm];
	const host = realm.realmlistType === 'azerothcore'
		? prefs.azerothcoreRealmList ?? DEFAULT_AZEROTHCORE_REALMLIST
		: prefs.realmList ?? DEFAULT_REALMLIST;
	if (!/^[a-z0-9.:[\]_-]+$/i.test(host)) {
		throw new Error('Enter a realmlist hostname or address in Settings.');
	}

	await writeWtfSettings(join(dir, 'WTF', 'Config.wtf'), {
		realmList: host,
		realmName: realm.realmName,
		...(setDisplay && { gxWindow: '1', gxMaximize: borderlessFullscreen ? '1' : '0' })
	});

	const dataDir = join(dir, 'Data');
	if (await fs.pathExists(dataDir)) {
		const locales = await fs.readdir(dataDir, { withFileTypes: true });
		for (const locale of locales) {
			if (!locale.isDirectory() || !/^[a-z]{4}$/i.test(locale.name)) continue;
			const override = join(dataDir, locale.name, 'realmlist.wtf');
			if (await fs.pathExists(override)) await writeWtfSettings(override, { realmlist: host });
		}
	}

	if (cleanWdb) {
		const root = await fs.realpath(dir);
		for (const cache of [join(root, 'WDB'), join(root, 'Cache', 'WDB')]) {
			if (!(await fs.pathExists(cache))) continue;
			if ((await fs.realpath(cache)).toLowerCase() !== cache.toLowerCase()) {
				throw new Error('The WDB cache points outside its normal install location.');
			}
			await fs.remove(cache);
		}
	}
};

let launching = false;
let updating = false;
let activeGame: ChildProcess | undefined;

const launchTestClient = async (getDirectory: () => Promise<string>, packs?: string[]) => {
	if (updating) throw new Error('Wait for the update to finish.');
	if (launching || activeGame) throw new Error('The game is already running or starting.');
	launching = true;
	try {
		const dir = await getDirectory();
		const prefs = Preferences.data;
		let legacy = false;
		if (isMadosRelease) {
			const status = await getReleaseStatus(dir, prefs.selectedRealm);
			legacy = status === 'legacy';
			if (status !== 'play' && !legacy) throw new Error('Complete the Mados update before playing.');
			if (await isGameRunning()) throw new Error('World of Warcraft is already running.');
		}
		const env = { ...process.env };
		delete env.PSModulePath;
		if (!isMadosRelease) {
			const powershell = join(process.env.SystemRoot || 'C:\\Windows',
				'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
			const { stdout } = await run(powershell, [
				'-NoProfile', '-NonInteractive', '-File', join(dir, launchScript),
				...(packs ? ['-Packs', packs.join(',') || 'none'] : []), '-PrepareOnly'
			], { cwd: dir, env, windowsHide: true });
			const environment = z.object({
				WXL_VK_MIP_BIAS: z.string().nullish(),
				WXL_VK_STATS: z.string(),
				WXL_VK_VALIDATION: z.string()
			}).parse(JSON.parse(stdout));
			delete env.WXL_VK_RECORD_SPLIT;
			delete env.WXL_VK_MIP_BIAS;
			if (environment.WXL_VK_MIP_BIAS) env.WXL_VK_MIP_BIAS = environment.WXL_VK_MIP_BIAS;
			env.WXL_VK_STATS = environment.WXL_VK_STATS;
			env.WXL_VK_VALIDATION = environment.WXL_VK_VALIDATION;
		} else if (!legacy) {
			await retireLegacyClientFiles(dir);
			await retireNativeUiAddons(dir);
			await retireLooseUi(dir);
			await retireBattlefieldMinimapOverride(dir);
			await installDownlevelRuntime(dir);
			delete env.WXL_VK_RECORD_SPLIT;
			delete env.WXL_VK_MIP_BIAS;
			env.WXL_VK_STATS = '0';
			env.WXL_VK_VALIDATION = '0';
			const config = await fs.readFile(join(dir, 'WTF', 'Config.wtf'), 'utf8');
			if (/^\s*SET\s+hd(?:FSR|DLSS)\s+"1"/im.test(config)) {
				const quality = Number(/^\s*SET\s+hdFSRQuality\s+"([0-3])"/im.exec(config)?.[1] ?? '1');
				env.WXL_VK_MIP_BIAS = (-Math.log2([1, 1.5, 1.7, 2][quality]) - 1).toFixed(2);
			}
		}
		if (isMadosRelease) {
			const realm = REALMS[prefs.selectedRealm];
			if (realm.madosPacks && legacy) {
				throw new Error(realm.label + ' needs the Mados client, which this system cannot run. Choose another server.');
			}
			await syncRealmPacks(dir, realm.madosPacks);
		}
		await prepareGameSettings(dir, prefs, packs !== undefined);

		const game = spawn(join(dir, legacy ? 'WoW.exe' : 'WowClient64.exe'), {
			cwd: dir,
			env,
			// Always detached: Windows ends a child that is not together with the launcher, so closing it closed the game.
			detached: true,
			stdio: 'ignore'
		});
		await new Promise<void>((resolve, reject) => {
			game.once('spawn', resolve);
			game.once('error', reject);
		});

		if (isMadosRelease) trackGameProcess(game);
		if (game.exitCode === null && game.signalCode === null) {
			activeGame = game;
			game.once('exit', () => {
				activeGame = undefined;
				if (prefs.reopenLauncher) getMainWindow()?.show();
			});
		}
		if (!prefs.reopenLauncher) {
			game.unref();
			getMainWindow()?.close();
		} else if (activeGame === game) {
			getMainWindow()?.hide();
		}
	} catch (error) {
		const failure = error as Error & { stderr?: string };
		const message = failure.stderr?.split(/\r?\n/).find(line => line.trim());
		throw new Error(message?.trim() || failure.message);
	} finally {
		launching = false;
	}
};

export const remasteredRouter = createTRPCRouter({
	packs: publicProcedure
		.input(z.string().optional())
		.query(async ({ input }) => {
			const dir = await getClientDirectory();
			if (input && input !== dir) return [];
			const receipt = join(dir, 'CenturionOptions', 'ActiveTestPacks.txt');
			if (!(await fs.pathExists(receipt))) return [];
			return activeRemasteredPacks((await fs.readFile(receipt, 'utf8')).trim().split(','));
		}),
	play: publicProcedure
		.input(z.array(z.string().refine(isTestPack)).max(10))
		.mutation(({ input }) => launchTestClient(getClientDirectory, activeRemasteredPacks(input)))
});

const getMadosDirectory = async () => {
	if (!isMadosLauncher) throw new Error('Open the Mados test launcher.');
	const dir = getMadosClientDir();
	if (!dir || !(await isMadosClientDir(dir))) throw new Error(madosClientMessage);
	return fs.realpath(dir);
};

const changeMadosVersion = async <T>(action: (dir: string) => Promise<T>) => {
	if (launching || activeGame) throw new Error('Close the game before updating.');
	if (updating) throw new Error('Wait for the update to finish.');
	updating = true;
	try {
		return await action(await getMadosDirectory());
	} finally {
		updating = false;
	}
};

let installation: ReleaseProgress | undefined;

const getReleaseStatus = async (dir: string, realm: RealmId) => {
	const installed = await readInstallState(dir);
	if (installed?.complete) return (await hasMadosPatchUpdate(dir, realm, installed)) ? 'update' : 'play';
	if (installed) return 'update';
	if (!(await canRenderMados()) || await configuredLocale(dir) !== 'enus') {
		return (await fs.pathExists(join(dir, 'WoW.exe'))) ? 'legacy' : 'unsupported';
	}
	return 'update';
};

export const madosRouter = createTRPCRouter({
	status: publicProcedure.input(z.object({
		clientDir: z.string().optional(),
		selectedRealm: z.enum(REALM_IDS)
	})).query(async ({ input }) => {
		if (!isMadosLauncher) return 'missing';
		const dir = getMadosClientDir();
		if (!dir || !(await isMadosClientDir(dir))) return 'missing';
		const root = await fs.realpath(dir);
		return isMadosRelease ? getReleaseStatus(root, input.selectedRealm) :
			(await hasMadosUpdate(root)) ? 'update' : 'play';
	}),
	progress: publicProcedure.query(() => installation),
	stageUpdate: publicProcedure.input(z.string()).mutation(({ input }) =>
		changeMadosVersion(dir => {
			if (isMadosRelease) throw new Error('Use the hosted Mados update.');
			return stageMadosUpdate(dir, input);
		})),
	update: publicProcedure.input(z.object({ force: z.boolean() }).optional()).mutation(({ input }) => changeMadosVersion(async dir => {
		if (!isMadosRelease) return installMadosUpdate(dir);
		const realm = Preferences.data.selectedRealm;
		const status = await getReleaseStatus(dir, realm);
		if (status !== 'update' && !(input?.force && status === 'play')) return;
		if (await isGameRunning()) throw new Error('Close World of Warcraft before starting the update.');
		try {
			await migrateMados(dir, realm, progress => { installation = progress; }, input?.force);
		} finally {
			installation = undefined;
		}
	})),
	play: publicProcedure.input(z.void()).mutation(() => launchTestClient(getMadosDirectory))
});
