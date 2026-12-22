import path from 'path';

import fs from 'fs-extra';

import Logger from '~main/modules/logger';

// The CENTURION_ addons that moved into the default UI (patch-enUS-A FrameXML,
// 2026-12-19). Their settings are now saved with RegisterForSave into
// WTF\Account\<account>\SavedVariables.lua and, per character,
// WTF\Account\<account>\<realm>\<character>\SavedVariables.lua.
//
// GM tools (CENTURION_BotStats, CENTURION_GMOnline) are not on this list and
// are never touched.
export const RETIRED_ADDONS = [
	'CENTURION_AbsorbBar',
	'CENTURION_AllStar',
	'CENTURION_Arbitration',
	'CENTURION_ArenaMaster',
	'CENTURION_AutoAuction',
	'CENTURION_BotMap',
	'CENTURION_BountyBoard',
	'CENTURION_CharacterPane',
	'CENTURION_ClassBoot',
	'CENTURION_DefaultOptions',
	'CENTURION_Diminish',
	'CENTURION_EnergyTicker',
	'CENTURION_GurubashiTimer',
	'CENTURION_HeirloomColorFix',
	'CENTURION_KeyBindingsProfiler',
	'CENTURION_Mokgora',
	'CENTURION_Replay',
	'CENTURION_Rift',
	'CENTURION_Scoreboard',
	'CENTURION_TemporalTint',
	'CENTURION_Tooltips',
	'CENTURION_VioletHold',
	'CENTURION_WSGHelper',
	'CENTURION_ZoneBands'
];

const retired = new Set(RETIRED_ADDONS.map(n => n.toLowerCase()));

// Entries of dir whose name matches one of names, ignoring case: the client may
// sit on a case-sensitive filesystem (Proton/Wine), where Interface/AddOns and
// Interface/Addons are different paths.
const entriesNamed = async (dir: string, names: string[]) => {
	const wanted = names.map(n => n.toLowerCase());
	const entries = await fs.readdir(dir).catch(() => [] as string[]);
	return entries
		.filter(e => wanted.includes(e.toLowerCase()))
		.map(e => path.join(dir, e));
};

const subdirs = async (dir: string) => {
	const entries = await fs.readdir(dir).catch(() => [] as string[]);
	const dirs: string[] = [];
	for (const e of entries) {
		const full = path.join(dir, e);
		const stats = await fs.stat(full).catch(() => undefined);
		if (stats?.isDirectory()) dirs.push(full);
	}
	return dirs;
};

// The client writes each saved global as a top-level assignment that starts in
// column 0 ("NAME = {" ... "}"); nested lines are indented and the closing
// brace is no assignment, so a block runs until the next top-level assignment.
const TOP_LEVEL = /^([A-Za-z_][A-Za-z0-9_]*)\s*=/;

const splitBlocks = (text: string) => {
	const blocks: { name: string; lines: string[] }[] = [];
	for (const line of text.split(/\r?\n/)) {
		const m = line.match(TOP_LEVEL);
		if (m) blocks.push({ name: m[1], lines: [line] });
		else if (blocks.length) blocks[blocks.length - 1].lines.push(line);
	}
	for (const b of blocks) {
		while (b.lines.length && b.lines[b.lines.length - 1].trim() === '') b.lines.pop();
	}
	return blocks;
};

const definedNames = (text: string) => {
	const names = new Set<string>();
	for (const line of text.split(/\r?\n/)) {
		const m = line.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
		if (m && m[2].trim() !== 'nil') names.add(m[1]);
	}
	return names;
};

// Copies every saved global of the retired addons' own files in svDir
// (SavedVariables\CENTURION_X.lua) into target (the SavedVariables.lua beside
// it), unless target already has that global: a client that ran with the
// stub addons has saved the current value there itself.
const migrateFolder = async (svDir: string, target: string, addons: string[]) => {
	const files = await entriesNamed(svDir, addons.map(a => `${a}.lua`));
	if (!files.length) return 0;

	const raw = (await fs.pathExists(target)) ? await fs.readFile(target, 'utf-8') : '';
	const eol = raw.includes('\r\n') ? '\r\n' : '\n';
	const have = definedNames(raw);
	const add: string[] = [];

	for (const file of files) {
		const blocks = splitBlocks(await fs.readFile(file, 'utf-8'));
		for (const b of blocks) {
			if (have.has(b.name) || /=\s*nil\s*$/.test(b.lines.join(' '))) continue;
			have.add(b.name);
			add.push(b.lines.join(eol));
		}
	}
	if (!add.length) return 0;

	const sep = raw === '' || raw.endsWith('\n') ? '' : eol;
	const text = raw + sep + add.join(eol) + eol;
	const temp = `${target}.launcher-tmp`;
	await fs.writeFile(temp, text, 'utf-8');
	await fs.move(temp, target, { overwrite: true });
	return add.length;
};

// Every WTF\Account\<account> folder, and in each every <realm>\<character>.
const accountFolders = async (clientDir: string) => {
	const wtf = await entriesNamed(clientDir, ['WTF']);
	const accounts: { dir: string; characters: string[] }[] = [];
	for (const w of wtf) {
		for (const accountRoot of await entriesNamed(w, ['Account'])) {
			for (const dir of await subdirs(accountRoot)) {
				const characters: string[] = [];
				for (const realm of await subdirs(dir)) {
					if (path.basename(realm).toLowerCase() === 'savedvariables') continue;
					characters.push(...(await subdirs(realm)));
				}
				accounts.push({ dir, characters });
			}
		}
	}
	return accounts;
};

export const migrateAddonSaves = async (clientDir: string, addons: string[]) => {
	let copied = 0;
	for (const account of await accountFolders(clientDir)) {
		for (const sv of await entriesNamed(account.dir, ['SavedVariables'])) {
			copied += await migrateFolder(sv, path.join(account.dir, 'SavedVariables.lua'), addons);
		}
		for (const character of account.characters) {
			for (const sv of await entriesNamed(character, ['SavedVariables'])) {
				copied += await migrateFolder(sv, path.join(character, 'SavedVariables.lua'), addons);
			}
		}
	}
	return copied;
};

// Moves the settings of the retired CENTURION_ addons over to the default UI's
// saved variables, then deletes the addon folders. Runs only while one of
// those folders is still installed, so it happens once per install; a fresh
// install has neither folders nor old settings. If copying fails the folders
// stay, and the stub addons keep loading the old settings in the meantime.
export const retireCenturionAddons = async (clientDir: string) => {
	const interfaceDirs = await entriesNamed(clientDir, ['Interface']);
	const addonDirs: string[] = [];
	for (const i of interfaceDirs) addonDirs.push(...(await entriesNamed(i, ['AddOns'])));

	const installed: string[] = [];
	for (const a of addonDirs) {
		for (const dir of await subdirs(a)) {
			if (retired.has(path.basename(dir).toLowerCase())) installed.push(dir);
		}
	}
	if (!installed.length) return;

	const names = [...new Set(installed.map(d => path.basename(d)))];
	try {
		const copied = await migrateAddonSaves(clientDir, RETIRED_ADDONS);
		void Logger.log(`Retired addons: copied ${copied} saved setting(s) into the default UI's saved variables`);
	} catch (e) {
		void Logger.log(`Retired addons: could not copy their settings, leaving the addons installed: ${e}`);
		return;
	}

	for (const dir of installed) {
		await fs.remove(dir).catch(e => Logger.log(`Retired addons: could not delete ${dir}: ${e}`));
	}
	void Logger.log(`Retired addons: deleted ${names.join(', ')}`);
};
