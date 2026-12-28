import { Agent } from 'node:https';
import { posix } from 'node:path';

import { DEFAULT_LAUNCHER_UPDATE_URL, REALMS, type RealmId } from '~common/constants';

import updateFetch from './updateFetch';

// The Remastered copies have different UI and graphics data from the legacy ZIPs.
// Only the launcher determines where a package may write.
export const realmPackages = new Set(Object.values(REALMS).flatMap(realm => realm.madosPacks ?? []));
export const mpqPaths = [
	...['common-2', 'common', 'expansion', 'lichking', 'patch', 'patch-2', 'patch-3',
		...Array.from('4FGHJMNOQRTUVWX', letter => 'patch-' + letter)]
		.map(name => 'Data/' + name + '.MPQ'),
	...['base', 'expansion-locale', 'expansion-speech', 'lichking-locale', 'lichking-speech',
		'locale', 'patch', 'speech'].map(name => 'Data/enUS/' + name + '-enUS.MPQ'),
	...Array.from('2367ABKLOPZ', letter => 'Data/enUS/patch-enUS-' + letter + '.MPQ'),
	...['all', 'original', 'players', 'stock'].map(name => 'CenturionOptions/ModelProfiles/' + name + '.MPQ'),
	...['K', 'Y'].map(letter => 'CenturionOptions/DisabledGraphics/Data/patch-' + letter + '.MPQ'),
	// A realm's own game data (REALMS[id].madosPacks). The client does not read
	// this folder: madosRelease.syncRealmPacks loads the selected realm's archives.
	...Array.from(realmPackages, name => 'CenturionOptions/Realms/' + name + '.MPQ')
];

export const mpqPackages = new Map(mpqPaths.map(path => [posix.basename(path, '.MPQ'), path]));
export const runtimeRequired = [
	'WowClient64.exe', 'XvidDecoder.dll', 'msvcp140.dll', 'msvcp140_atomic_wait.dll',
	'vcruntime140.dll', 'vcruntime140_1.dll', 'forever_data/ar_world_light.txt'
];
const addon = 'Interface/AddOns/CENTURION_GMMinimapLayout/';
export const minimapFiles = [addon + 'MinimapLayout.lua', addon + 'CENTURION_GMMinimapLayout.toc'];
export type FileEntry = { path: string; size: number; sha256: string };
export type GamePatch = { name: string; zip: FileEntry; files: FileEntry[] };
export type Versions = Record<string, string>;

const agent = new Agent({ keepAlive: true, maxSockets: 6 });
export const patchUrl = (file: string, version?: string) => {
	const url = new URL('mados/patches/' + file, DEFAULT_LAUNCHER_UPDATE_URL);
	if (version) url.searchParams.set('v', version);
	return url.href;
};

async function readPatchText(file: string, version?: string, maxBytes = 8 * 1024 * 1024) {
	const response = await updateFetch(patchUrl(file, version), {
		agent, redirect: 'error', headers: { 'Cache-Control': 'no-cache' }, retries: 1,
		timeout: 15000, size: maxBytes
	});
	if (!response.ok) throw new Error('Could not check ' + file + ' (' + response.status + ').');
	return (await response.text()).trim();
}

// Share the index request, but select and validate packages separately for
// each caller. The dropdown can change while a status check is in flight.
let pending: Promise<unknown> | undefined;
export async function patchVersions(realm: RealmId): Promise<Versions> {
	pending ??= readPatchText('versions.json', undefined, 64 * 1024)
		.then(text => JSON.parse(text))
		.finally(() => { pending = undefined; });
	const index = await pending;
	const packs = REALMS[realm].madosPacks;
	const versions: Versions = {};
	for (const name of [...mpqPackages.keys(), 'extras', 'runtime']) {
		if (realmPackages.has(name) && !packs?.includes(name)) continue;
		const version = (index as Partial<Versions>)?.[name];
		if (typeof version !== 'string' || !/^\d+\.\d{5}$/.test(version)) {
			throw new Error('Invalid patch version for ' + name + '.');
		}
		versions[name] = version;
	}
	return versions;
}

function parseFile(line: string): FileEntry {
	const match = /^([0-9a-f]{64}) (\d+) (.+)$/.exec(line);
	if (!match || !Number.isSafeInteger(Number(match[2]))) throw new Error('Invalid patch checksum.');
	const [, sha256, size, path] = match;
	if (path.split('/').some(part => !/^[a-z0-9_-][a-z0-9_.-]*$/i.test(part) ||
		part.endsWith('.') || /^(?:aux|nul|prn|con|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) {
		throw new Error('Invalid patch file path.');
	}
	return { path, size: Number(size), sha256 };
}

export async function readPatch(name: string, version: string): Promise<GamePatch> {
	const text = await readPatchText(name + '.sha256', version);
	const [published, zipLine, ...lines] = text.split(/\r?\n/);
	if (published !== version) throw new Error('The patch changed during the update. Retry Update.');
	const zip = parseFile(zipLine);
	const files = lines.map(parseFile);
	const paths = new Set(files.map(file => file.path.toLowerCase()));
	if (zip.path !== name + '.zip' || !files.length || paths.size !== files.length) {
		throw new Error('Invalid package contents for ' + name + '.');
	}
	if (name === 'runtime') {
		if (!runtimeRequired.every(file => paths.has(file.toLowerCase())) ||
			files.some(file => !runtimeRequired.includes(file.path) &&
				!/^(?:Vulkan|HD|Cameras|CataWater|DLSS|forever_data|FSR|LICENSES)\//.test(file.path))) {
			throw new Error('Unexpected or missing runtime file.');
		}
	} else if (name === 'extras') {
		if (!minimapFiles.every(file => paths.has(file.toLowerCase())) ||
			files.some(file => !minimapFiles.includes(file.path) && !/^doublejump\/\d+\.djs$/.test(file.path))) {
			throw new Error('Unexpected or missing extra file.');
		}
	} else if (files.length !== 1 || files[0].path !== mpqPackages.get(name)) {
		throw new Error('Incorrect MPQ destination for ' + name + '.');
	}
	return { name, zip, files };
}
