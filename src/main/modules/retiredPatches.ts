import crypto from 'crypto';
import path from 'path';

import fs from 'fs-extra';

import Logger from '~main/modules/logger';

// Optional packs the launcher no longer offers (2026-12-19): Lumenveil (D3D9
// fog/lights mod) and WowPadX (WowPad controller mod; Centurion's own gamepad
// support in client-tweaks replaces it). Both installed a version.dll proxy
// beside Wow.exe, which keeps loading until something deletes it, so every
// client that ever had them is cleaned up here: the files in the client, the
// copies parked in .launcher/cached/<name> while the toggle was off, and the
// launcher's records of them.
//
// version.dll is deleted only when it is one of the two DLLs these packs
// shipped (SHA-256 below): a player may have put another mod's version.dll
// there since.
type RetiredPatch = {
	/** Files in the client folder, as the pack installed them. */
	files: string[];
	/** Folders (relative to the client) that belonged to the pack alone. */
	dirs: string[][];
};

export const RETIRED_PATCHES: Record<string, RetiredPatch> = {
	lumenveil: {
		files: [
			'version.dll',
			'CoAVolFog.dll',
			'CoAVolFog.ini',
			'CoAVolFog-regions.ini',
			'CoAVolFog.log',
			'lampdata.bin',
			'liquiddata.bin',
			'Lumenveil-Setup.cmd',
			'Lumenveil-Uninstall.cmd'
		],
		dirs: [['Lumenveil']]
	},
	wowpadx: {
		files: ['version.dll', 'wowpad.ini', 'wowpad.log'],
		dirs: [['Interface', 'AddOns', 'WowPad']]
	},
	'hd-misc': {
		files: ['Data/patch-L.MPQ'],
		dirs: []
	}
};

const RETIRED_DLL_SHA256 = new Set([
	'cc7e3045fca1ba0694d11d09e89723f58ff836eedebc09755414ab95a2fa925a', // Lumenveil 0.1.1
	'bf24eb36348f25fd63cd9022f1059013810329307207b0106cb7827f7964e258' // WowPad 1.4.2
]);

// The entry of dir named name, ignoring case: the client may sit on a
// case-sensitive filesystem (Proton/Wine), where Interface/AddOns and
// Interface/Addons are different folders.
const entriesNamed = async (dir: string, name: string) => {
	const entries = await fs.readdir(dir).catch(() => [] as string[]);
	return entries.filter(e => e.toLowerCase() === name.toLowerCase()).map(e => path.join(dir, e));
};

// Every path in the client matching these segments, case ignored per segment.
const resolveAll = async (clientDir: string, segments: string[]) => {
	let found = [clientDir];
	for (const segment of segments) {
		const next: string[] = [];
		for (const dir of found) next.push(...(await entriesNamed(dir, segment)));
		found = next;
	}
	return found;
};

const isRetiredDll = async (file: string) => {
	try {
		const hash = crypto.createHash('sha256').update(await fs.readFile(file)).digest('hex');
		return RETIRED_DLL_SHA256.has(hash);
	} catch {
		return false;
	}
};

/**
 * Removes what the retired packs left in the client and drops them from the
 * launcher's caches. Returns true when the caches changed (the caller saves
 * them).
 */
export const removeRetiredPatches = async (
	clientDir: string,
	caches: { versions: Record<string, string>; files: Record<string, string[]> }
) => {
	let changed = false;
	for (const [name, patch] of Object.entries(RETIRED_PATCHES)) {
		const removed: string[] = [];
		const files = new Set([...patch.files, ...(caches.files[name] ?? [])]);
		for (const file of files) {
			for (const onDisk of await resolveAll(clientDir, file.split(/[\\/]/))) {
				try {
					if ((await fs.stat(onDisk)).isDirectory()) continue;
					if (path.basename(onDisk).toLowerCase() === 'version.dll' && !(await isRetiredDll(onDisk))) {
						continue;
					}
					await fs.remove(onDisk);
					removed.push(path.relative(clientDir, onDisk));
				} catch (e) {
					Logger.log(`Retired ${name}: could not delete ${onDisk}`, 'error', e);
				}
			}
		}
		const dirs = [...patch.dirs, ['.launcher', 'cached', name]];
		for (const segments of dirs) {
			for (const dir of await resolveAll(clientDir, segments)) {
				try {
					await fs.remove(dir);
					removed.push(path.relative(clientDir, dir) + path.sep);
				} catch (e) {
					Logger.log(`Retired ${name}: could not delete ${dir}`, 'error', e);
				}
			}
		}
		if (name in caches.files || name in caches.versions) {
			delete caches.files[name];
			delete caches.versions[name];
			changed = true;
		}
		if (removed.length) Logger.log(`Retired ${name}: deleted ${removed.join(', ')}`);
	}
	return changed;
};
