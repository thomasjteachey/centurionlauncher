import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, type BigIntStats } from 'node:fs';
import { link, lstat, unlink } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';

import fs from 'fs-extra';
import yauzl from 'yauzl-promise';

import { activeRemasteredPacks, FileMap, type RealmId } from '~common/constants';

import resumableFetch from './resumableFetch';
import { RETIRED_DLL_SHA256, RETIRED_PATCHES } from './retiredPatchFiles';
import { migrateAddonSaves } from './retiredAddons';
import {
	minimapFiles, mpqPackages, mpqPaths, patchUrl, patchVersions, readPatch, realmPackages, runtimeRequired,
	type FileEntry, type GamePatch, type Versions
} from './madosPatches';

const scratchName = '.launcher/mados-download';
const stateName = '.launcher/mados-install.json';
const verifiedName = '.launcher/mados-verified.json';
const markerName = 'CenturionOptions/LiveGraphics.enabled';
const packName = 'CenturionOptions/ActiveTestPacks.txt';
const skyboxPack = 'forever-skyboxes';
const initialPacks = ['hd-textures', 'hd-creatures', 'hd-spells', 'hd-players', skyboxPack, 'forever-weather'];
const managedAddonFiles = new Set(minimapFiles.map(path => path.toLowerCase()));
// Archives older launchers installed that no Mados package replaces.
const retiredArchives = [
	'Data/patch-Z.MPQ', 'Data/patch-P.MPQ', 'Data/patch-Y.MPQ', 'Data/patch-L.MPQ',
	'Data/enUS/patch-enUS-V.MPQ', 'Data/enUS/patch-enUS-X.MPQ',
	'CenturionOptions/DisabledGraphics/Data/patch-L.MPQ'
];

type InstallState = {
	versions?: Versions;
	complete: boolean;
	migrated?: boolean;
	uiRepairVersion?: number;
};
type LocalFile = { path: string; info?: BigIntStats };
export type ReleaseProgress = { done: number; total: number; phase: string };

const fileKey = (name: string) => name.toLowerCase();
const samePath = (a: string, b: string) => process.platform === 'win32' ? fileKey(a) === fileKey(b) : a === b;

export class InstallPaths {
	private checkedDirectories = new Set<string>();
	constructor(readonly root: string) {}

	async file(name: string, ignoreMissing = false) {
		return (await this.inspect(name, ignoreMissing)).path;
	}

	async inspect(name: string, ignoreMissing = false): Promise<LocalFile> {
		// Only validated package paths and launcher-owned paths reach the filesystem.
		const path = resolve(this.root, name);
		const underRoot = relative(this.root, path);
		if (underRoot.startsWith('..') || !underRoot) throw new Error('The update path is outside the game folder.');

		const parent = dirname(path);
		if (!this.checkedDirectories.has(parent)) {
			const parts = relative(this.root, parent).split(/[\\/]/).filter(Boolean);
			let current = this.root;
			for (const part of parts) {
				current = join(current, part);
				if (this.checkedDirectories.has(current)) continue;
				try {
					const info = await fs.lstat(current);
					if (!info.isDirectory() || !samePath(await fs.realpath(current), current)) {
						throw new Error('A game folder resolves outside the installation. Move it into the game folder before updating.');
					}
				} catch (error) {
					if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
					if (ignoreMissing) return { path };
					await fs.mkdir(current);
				}
				this.checkedDirectories.add(current);
			}
		}
		return inspectFile(path);
	}
}

async function inspectFile(path: string): Promise<LocalFile> {
	try {
		const info = await lstat(path, { bigint: true });
		if (!info.isFile()) throw new Error('A file to be updated is linked or is a directory.');
		return { path, info };
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
		return { path };
	}
}

const fileIdentity = (info: BigIntStats) => `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}`;
const fileFingerprint = (info: BigIntStats) => `${fileIdentity(info)}:${info.ctimeNs}`;

function parseVerificationCache(cache: unknown) {
	const files = new Map<string, string>();
	if (Array.isArray(cache)) {
		for (const entry of cache) {
			const record = typeof entry === 'string' ? /^([0-9a-f]{64}):(.+)$/.exec(entry) : undefined;
			if (record) files.set(record[2], record[1]);
		}
	}
	return files;
}

class VerifiedFiles {
	private readonly checked = new Map<string, string>();

	constructor(private readonly cached: Map<string, string>) {}

	async match({ path, info }: LocalFile, spec: FileEntry, onBytes?: (bytes: number) => void) {
		if (!info || Number(info.size) !== spec.size) return undefined;
		const key = fileFingerprint(info);
		const known = info.ino ? this.checked.get(key) ?? this.cached.get(key) : undefined;
		if (known) {
			if (known !== spec.sha256) return undefined;
			this.checked.set(key, known);
			return info;
		}

		const hash = createHash('sha256');
		let bytes = 0;
		try {
			if (spec.size <= 1024 * 1024) {
				hash.update(await fs.readFile(path));
			} else {
				for await (const chunk of createReadStream(path, { highWaterMark: 1024 * 1024 })) {
					hash.update(chunk);
					bytes += chunk.length;
					onBytes?.(bytes);
				}
			}
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
			throw error;
		}
		if (hash.digest('hex') !== spec.sha256) return undefined;
		const after = (await inspectFile(path)).info;
		if (!after || fileFingerprint(after) !== key) return undefined;
		if (info.ino) this.checked.set(key, spec.sha256);
		return info;
	}

	async rememberInstalled(path: string, spec: FileEntry, verified: BigIntStats) {
		const { info } = await inspectFile(path);
		// Renaming or linking a verified file can update its change time.
		if (info?.ino && fileIdentity(info) === fileIdentity(verified)) this.checked.set(fileFingerprint(info), spec.sha256);
	}

	save(file: string, complete = false) {
		const files = complete ? this.checked : new Map([...this.cached, ...this.checked]);
		return writeText(file, JSON.stringify(Array.from(files, ([key, sha]) => `${sha}:${key}`)));
	}
}

async function writeText(file: string, text: string) {
	const staged = `${file}.${randomUUID()}.tmp`;
	try {
		await fs.writeFile(staged, text, { flag: 'wx' });
		await fs.rename(staged, file);
	} finally {
		await safeUnlink(staged);
	}
}

/** Reads a file with `read`, or returns `fallback` when it does not exist. */
async function readOptional<T>(read: () => Promise<T>, fallback: T): Promise<T> {
	try {
		return await read();
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
		return fallback;
	}
}

async function safeUnlink(file: string) {
	try {
		await unlink(file);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
	}
}

export async function readInstallState(root: string): Promise<InstallState | undefined> {
	const file = await new InstallPaths(root).file(stateName, true);
	return readOptional(() => fs.readJson(file), undefined);
}

async function changedPackages(root: string, installed: InstallState | undefined, versions: Versions) {
	const paths = new InstallPaths(root);
	const changed = new Set<string>();
	for (const [name, version] of Object.entries(versions)) {
		if (!installed?.complete || installed.versions?.[name] !== version) {
			changed.add(name);
			continue;
		}
		const mpq = mpqPackages.get(name);
		for (const file of mpq ? [mpq] : name === 'runtime' ? runtimeRequired : minimapFiles) {
			if (!(await paths.inspect(file, true)).info) changed.add(name);
		}
	}
	return changed;
}

export async function hasMadosPatchUpdate(root: string, realm: RealmId, installed?: InstallState) {
	const state = installed ?? await readInstallState(root);
	if (!state?.complete || !state.versions || !(await fs.pathExists(join(root, markerName)))) return true;
	return (await changedPackages(root, state, await patchVersions(realm))).size !== 0;
}

type Report = (progress: ReleaseProgress) => void;

async function download(paths: InstallPaths, patch: GamePatch, version: string, verified: VerifiedFiles, report: Report) {
	const { zip } = patch;
	const name = scratchName + '/' + zip.sha256 + '.zip';
	const output = await paths.file(name);
	await paths.file(name + '.partial', true);
	for (const force of [false, true]) {
		await resumableFetch(patchUrl(zip.path, version), output, progress => {
			report({ done: Math.min(zip.size, progress.done + progress.initialPartial), total: zip.size,
				phase: 'Downloading ' + zip.path });
		}, { throttle: 200, force });
		if (await verified.match(await inspectFile(output), zip)) return output;
		await safeUnlink(output);
	}
	throw new Error('Failed to verify ' + zip.path + '. Retry Update.');
}

const archiveAlternates: Record<string, string> = {
	'CenturionOptions/DisabledGraphics/Data/patch-Y.MPQ': 'Data/patch-Y.MPQ',
	'CenturionOptions/ModelProfiles/all.MPQ': 'Data/patch-Z.MPQ'
};

async function legacyCaches(root: string, folder: 'cached' | 'downloads' = 'cached') {
	const cache = join(root, '.launcher', folder);
	if (!(await fs.pathExists(cache))) return [];
	if (!(await fs.lstat(cache)).isDirectory() || !samePath(await fs.realpath(cache), cache)) {
		throw new Error('The legacy patch cache is linked outside the game folder.');
	}
	const files: string[] = [];
	const visit = async (parent: string) => {
		for (const item of await fs.readdir(parent, { withFileTypes: true })) {
			const path = join(parent, item.name);
			if (item.isDirectory()) {
				if (!samePath(await fs.realpath(path), path)) throw new Error('The legacy cache contains a linked path.');
				await visit(path);
			} else if (item.isFile()) {
				files.push(path);
			} else {
				throw new Error('The legacy cache contains a linked path.');
			}
		}
	};
	await visit(cache);
	return files;
}

async function installPatch(paths: InstallPaths, patch: GamePatch, version: string, verified: VerifiedFiles,
	caches: string[], report: Report) {
	const mpq = mpqPackages.get(patch.name);
	const pending = new Set<string>();
	const expected = new Map<string, FileEntry>();
	for (const file of patch.files) expected.set(mpq ? patch.name + '.MPQ' : file.path, file);
	for (let start = 0; start < patch.files.length; start += 32) {
		const batch = patch.files.slice(start, start + 32);
		await Promise.all(batch.map(async spec => {
			if (!(await verified.match(await paths.inspect(spec.path, true), spec))) pending.add(spec.path);
		}));
		report({ done: start + batch.length, total: patch.files.length, phase: 'Checking ' + patch.name });
	}
	if (!pending.size) return;

	// Reuse an installed legacy pack only when it matches the Remastered bytes.
	if (mpq) {
		const alternate = archiveAlternates[mpq];
		const candidates = caches.filter(file => fileKey(basename(file)) === fileKey(patch.name + '.MPQ'));
		if (alternate) candidates.unshift(await paths.file(alternate, true));
		const target = await paths.file(mpq);
		for (const candidate of candidates) {
			const match = await verified.match(await inspectFile(candidate), patch.files[0]);
			if (match) {
				await fs.rename(candidate, target);
				await verified.rememberInstalled(target, patch.files[0], match);
				return;
			}
		}
	}

	const bundle = await download(paths, patch, version, verified, report);
	const staged = await paths.file(scratchName + '/install.pending');
	const zip = await yauzl.open(bundle);
	const total = pending.size;
	let done = 0;
	try {
		if (mpq && zip.entryCount !== 1) throw new Error('Expected one MPQ in ' + patch.zip.path);
		for await (const file of zip) {
			const spec = expected.get(file.filename);
			if (!spec || file.uncompressedSize !== spec.size) throw new Error('Unexpected file in ' + patch.zip.path);
			expected.delete(file.filename);
			if (!pending.has(spec.path)) continue;
			const target = await paths.file(spec.path);
			await safeUnlink(staged);
			const hash = createHash('sha256');
			await pipeline(await zip.openReadStream(file), async function* (source: AsyncIterable<Buffer>) {
				for await (const chunk of source) {
					hash.update(chunk);
					yield chunk;
				}
			}, createWriteStream(staged, { flags: 'wx' }));
			const { info } = await inspectFile(staged);
			if (!info || Number(info.size) !== spec.size || hash.digest('hex') !== spec.sha256) {
				throw new Error('Failed to verify ' + spec.path + '.');
			}
			await fs.rename(staged, target);
			await verified.rememberInstalled(target, spec, info);
			report({ done: ++done, total, phase: 'Installing ' + patch.name });
		}
		if (expected.size) throw new Error('Missing files in ' + patch.zip.path);
	} finally {
		await zip.close();
		await safeUnlink(staged);
	}
	await safeUnlink(bundle);
}

// Root files installed by the 3.3.5 client, its animation fix and retired optional packs.
const legacyRootFiles = new Set([
	'WoW.exe', 'WoW.zip', 'DivxDecoder.dll', 'dinput8.dll', 'CenturionLauncher.zip',
	'Battle.net.dll', 'dbghelp.dll', 'ijl15.dll', 'msvcr80.dll', 'Repair.exe',
	'AnimSpeedFix.ini', 'AnimSpeedFix.log', 'AnimSpeedFix.txt',
	'HDPlayers.log', 'Set_Language_enUS.bat',
	...Object.values(RETIRED_PATCHES).flatMap(pack => pack.files.filter(name => !name.includes('/')))
].map(fileKey));
// Preserve custom DLLs with these shared filenames. The stock 3.3.5 dbghelp is
// 32-bit and shadows the copy of dbghelp used by the 64-bit crash reporter.
const retiredDllHashes: Partial<Record<string, ReadonlySet<string>>> = {
	'version.dll': RETIRED_DLL_SHA256,
	'dbghelp.dll': new Set(['3f9ad6986eb1f3a09eb0b5cad888ba656f9148b3339399076f2541b3bc59213c'])
};
const legacyRootDirs = new Set(Object.values(RETIRED_PATCHES)
	.flatMap(pack => pack.dirs.filter(parts => parts.length === 1).map(parts => fileKey(parts[0]))));

export async function retireLegacyClientFiles(root: string) {
	const paths = new InstallPaths(await fs.realpath(root));
	const backup = `.launcher/retired-client/${randomUUID()}`;
	for (const entry of await fs.readdir(paths.root, { withFileTypes: true })) {
		const name = fileKey(entry.name);
		if (!(entry.isFile() && legacyRootFiles.has(name)) && !(entry.isDirectory() && legacyRootDirs.has(name))) continue;
		const source = join(paths.root, entry.name);
		if (!samePath(await fs.realpath(source), source)) continue;
		const hashes = retiredDllHashes[name];
		if (hashes) {
			const hash = createHash('sha256').update(await fs.readFile(source)).digest('hex');
			if (!hashes.has(hash)) continue;
		}
		const destination = await paths.file(`${backup}/${entry.name}`);
		await fs.rename(source, destination);
	}
}

export async function retireBattlefieldMinimapOverride(root: string) {
	// Native flag tracking hooks the stock minimap. Older installs may have a
	// loose Lua override that prevents the Blizzard addon from loading.
	const minimap = 'Blizzard_BattlefieldMinimap';
	const name = `Interface/AddOns/${minimap}/${minimap}.lua`;
	if (!(await fs.pathExists(join(root, name)))) return;
	const paths = new InstallPaths(root);
	const override = await paths.file(name, true);
	const backup = await paths.file(`.launcher/retired-ui/${minimap}-${randomUUID()}.lua`);
	try {
		await fs.rename(override, backup);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
	}
}

export async function retireNativeUiAddons(root: string) {
	const paths = new InstallPaths(await fs.realpath(root));
	const installed: { name: string; directory: string }[] = [];
	const addons = join(paths.root, 'Interface', 'AddOns');
	if (!(await fs.pathExists(addons))) return;
	if (!samePath(await fs.realpath(addons), addons)) throw new Error('The add-on folder is linked.');
	for (const entry of await fs.readdir(addons, { withFileTypes: true })) {
		if (!entry.isDirectory()) continue;
		const name = entry.name;
		const toc = `Interface/AddOns/${name}/${name}.toc`;
		if (managedAddonFiles.has(fileKey(toc))) continue;
		if (!/^centurion(?:[_ -]|$)/i.test(name) && fileKey(name) !== 'waystonehd') {
			const { path, info } = await paths.inspect(toc, true);
			if (!info) continue;
			const contents = (await fs.readFile(path, 'utf8')).replace(/\|c[0-9a-f]{8}|\|r/gi, '');
			if (!/^\s*##\s*Title(?:-enUS)?\s*:[ \t]*Centurion\b/im.test(contents)) continue;
		}
		installed.push({ name, directory: join(addons, name) });
	}
	if (!installed.length) return;

	// New releases use the account and character SavedVariables.lua files.
	await migrateAddonSaves(paths.root, installed.map(addon => addon.name));
	for (const { name, directory } of installed) {
		const backup = await paths.file(`.launcher/retired-ui/${name}-${randomUUID()}`);
		await fs.rename(directory, backup);
	}
}

// Preserve old UI files outside the client's search paths for recovery.
async function parkOverride(paths: InstallPaths, source: string) {
	const backup = await paths.file(`.launcher/retired-ui/${source.slice(paths.root.length + 1).replace(/[\\/]/g, '-')}-${randomUUID()}`);
	await fs.rename(source, backup);
}

export async function retireLooseUi(root: string) {
	const paths = new InstallPaths(await fs.realpath(root));
	for (const directory of ['FrameXML', 'GlueXML']) {
		const source = join(paths.root, 'Interface', directory);
		if (!(await fs.pathExists(source))) continue;
		if (!samePath(await fs.realpath(dirname(source)), dirname(source))) {
			throw new Error('The Interface folder points outside the game installation.');
		}
		await parkOverride(paths, source);
	}
}

async function retireExtraPatches(paths: InstallPaths, kept: Set<string>) {
	for (const directory of ['Data', 'Data/enUS']) {
		const parent = join(paths.root, directory);
		if (!samePath(await fs.realpath(parent), parent)) throw new Error('The game data folder is linked.');
		const pattern = directory === 'Data' ? /^patch-[0-9a-z]\.mpq$/i : /^patch-enUS-[0-9a-z]\.mpq$/i;
		for (const file of await fs.readdir(parent, { withFileTypes: true })) {
			const name = directory + '/' + file.name;
			if (file.isFile() && pattern.test(file.name) && !kept.has(fileKey(name))) {
				await parkOverride(paths, join(paths.root, name));
			}
		}
	}
}

// A realm's own game data goes in the patch slots after the letters. The client
// mounts Data\patch-?.MPQ for any single character, in case-insensitive order
// with later slots outranking earlier ones, and '{' and '}' follow 'z': there
// the archives replace the Centurion files of the same name and nothing else.
const realmSlots = ['Data/patch-{.MPQ', 'Data/patch-}.MPQ'];

/**
 * Loads a realm's data packs (packages parked outside Data, see mpqPaths) into
 * the client, or takes the last ones out when the realm has none. Runs before
 * every start: the packs replace spell and talent data, so no other realm may
 * be played with them loaded.
 */
export async function syncRealmPacks(root: string, packs: readonly string[] = []) {
	const paths = new InstallPaths(await fs.realpath(root));
	if (packs.length > realmSlots.length) throw new Error('Too many realm data packs.');
	for (const [index, name] of realmSlots.entries()) await syncRealmSlot(paths, name, packs[index]);
}

async function syncRealmSlot(paths: InstallPaths, name: string, pack?: string) {
	const slot = await paths.inspect(name, true);
	if (pack === undefined) {
		if (slot.info) await safeUnlink(slot.path);
		return;
	}
	const source = mpqPackages.get(pack);
	if (!source) throw new Error('Unknown realm data pack: ' + pack + '.');
	const parked = await paths.inspect(source, true);
	if (!parked.info) throw new Error('The game data for this realm is missing. Use Force Update, then Play.');
	// A link or copy keeps the source's size and modification time, and an
	// updated package is a new file with a new time.
	if (slot.info?.size === parked.info.size && slot.info.mtimeNs === parked.info.mtimeNs) return;
	const staged = `${slot.path}.${randomUUID()}.tmp`;
	try {
		// The packs are gigabytes: a second name for the same file costs neither
		// time nor space. Drives without hard links (exFAT) get a copy.
		await link(parked.path, staged).catch(() => fs.copyFile(parked.path, staged));
		await fs.rename(staged, slot.path);
	} finally {
		await safeUnlink(staged);
	}
}

async function retireOldFiles(paths: InstallPaths, kept: Set<string>) {
	await retireLegacyClientFiles(paths.root);
	await retireLooseUi(paths.root);
	await retireExtraPatches(paths, kept);
	const managed = Object.values(FileMap).flatMap(meta =>
		(meta.files ?? []).concat(meta.removeWhenUnused ?? []).map(name => `${meta.extractPath}/${name}`));
	for (const name of new Set([...retiredArchives, ...managed])) {
		const safe = name.replace(/\\/g, '/').replace(/^\.\//, '');
		if (!safe || kept.has(fileKey(safe)) || /^(?:WTF|Interface|Fonts|Screenshots|\.launcher)\//i.test(safe)) continue;
		await safeUnlink(await paths.file(safe, true));
	}
	for (const folder of ['cached', 'downloads'] as const) {
		const cache = join(paths.root, '.launcher', folder);
		if (!(await fs.pathExists(cache))) continue;
		await legacyCaches(paths.root, folder); // refuses a cache that links outside the game folder
		await fs.remove(cache);
	}
}

/**
 * Writes the in-game graphics pack selection. A saved Mados selection (even
 * "none") wins; otherwise the old launcher's choices carry over, and a first
 * install adds the default packs to its battleground and Alt World choices.
 */
async function selectGraphicsPacks(paths: InstallPaths, kept: Set<string>, firstInstall: boolean) {
	const active = await paths.file(packName);
	const saved = await readOptional(() => fs.readFile(active, 'utf8'), undefined);
	let packs: string[];
	if (saved !== undefined) {
		packs = saved.trim().split(',');
	} else {
		const settings = await paths.file('.launcher/settings.json', true);
		const previous = await readOptional(() => fs.readJson(settings, { throws: false }), undefined);
		packs = Array.isArray(previous?.optionalPatches)
			? previous.optionalPatches.filter((pack: unknown) => typeof pack === 'string')
			: [];
		// The old launcher saves [] even if the player never touched graphics.
		if (firstInstall) {
			packs = [...initialPacks, ...activeRemasteredPacks(packs).filter(pack => pack === 'hd-bgs' || pack === 'world-terrain')];
		}
	}
	// Weather and skyboxes may sit in either archive location the client reads,
	// or be absent from older feeds. Alt World and the skyboxes exclude each
	// other; whichever was chosen last wins.
	const hasArchive = (name: string) => kept.has('data/' + name) || kept.has('centurionoptions/disabledgraphics/data/' + name);
	const useSkyboxes = hasArchive('patch-k.mpq') && packs.lastIndexOf(skyboxPack) > packs.lastIndexOf('world-terrain');
	const selection = activeRemasteredPacks(useSkyboxes ? packs.filter(pack => pack !== 'world-terrain') : packs);
	if (useSkyboxes) selection.push(skyboxPack);
	if (packs.includes('forever-weather') && hasArchive('patch-j.mpq')) selection.push('forever-weather');
	const normalized = (selection.join(',') || 'none') + '\n';
	if (saved !== normalized) await writeText(active, normalized);
}

/**
 * Switches Config.wtf to Vulkan. A fresh install also starts with VSync off;
 * a repair (missing marker on a migrated client) keeps the player's VSync.
 */
async function seedConfig(paths: InstallPaths, migrated: boolean) {
	const config = await paths.file('WTF/Config.wtf');
	const text = await readOptional(() => fs.readFile(config, 'utf8'), '');
	const eol = text && !text.includes('\r\n') ? '\n' : '\r\n';
	const lines = text.split(/\r?\n/).filter(line => {
		const key = /^\s*SET\s+(\S+)/i.exec(line)?.[1].toLowerCase();
		return key !== 'gxapi' && (migrated || key !== 'gxvsync');
	});
	if (lines[lines.length - 1] === '') lines.pop();
	lines.push('SET gxApi "vulkan"');
	if (!migrated) lines.push('SET gxVSync "0"');
	await writeText(config, lines.join(eol) + eol);
}

async function finishInstall(paths: InstallPaths, kept: Set<string>, migrated: boolean) {
	await retireOldFiles(paths, kept);
	const marker = await paths.file(markerName);
	const configured = await fs.pathExists(marker);
	await selectGraphicsPacks(paths, kept, !migrated && !configured);
	if (!configured) {
		await seedConfig(paths, migrated);
		await writeText(marker, 'Centurion in-game graphics packs\n');
	}
}

export async function migrateMados(root: string, realm: RealmId, report: Report, force = false) {
	report({ done: 0, total: 0, phase: 'Checking game patches' });
	const versions = await patchVersions(realm);
	const paths = new InstallPaths(await fs.realpath(root));
	const receipt = await paths.file(stateName);
	const state: InstallState | undefined = await readInstallState(paths.root);
	const migrated = state?.complete === true || state?.migrated === true;
	const fullCheck = force || state?.uiRepairVersion !== 1;
	const changed = await changedPackages(paths.root, fullCheck ? undefined : state, versions);
	if (!changed.size && await fs.pathExists(join(paths.root, markerName))) return;
	const patches = await Promise.all(Array.from(changed, name => readPatch(name, versions[name])));
	const caches = migrated ? [] : await legacyCaches(paths.root);
	const cacheFile = await paths.file(verifiedName);
	const cache = fullCheck ? new Map<string, string>()
		: parseVerificationCache(await readOptional(() => fs.readJson(cacheFile, { throws: false }), undefined));
	const verified = new VerifiedFiles(cache);
	// An interrupted shared update blocks every realm. For a realm-only
	// download, mark just those packs pending so other realms can still play.
	const previous = { ...state?.versions };
	let sharedComplete = !!state?.complete && changed.size > 0;
	for (const name of changed) {
		if (realmPackages.has(name)) delete previous[name];
		else sharedComplete = false;
	}
	await writeText(receipt, JSON.stringify({
		complete: sharedComplete, migrated, versions: previous, uiRepairVersion: state?.uiRepairVersion
	} satisfies InstallState));
	try {
		for (const patch of patches) {
			await installPatch(paths, patch, versions[patch.name], verified, caches, report);
		}
	} catch (error) {
		await verified.save(cacheFile).catch(() => {});
		throw error;
	}
	report({ done: 0, total: 0, phase: migrated ? 'Finalizing update' : 'Finishing client migration' });
	// Keep unchanged MPQs as well. Only changed packages were opened above.
	await finishInstall(paths, new Set(mpqPaths.map(fileKey)), migrated);
	await retireBattlefieldMinimapOverride(paths.root);
	await retireNativeUiAddons(paths.root);
	const stage = dirname(await paths.file(scratchName + '/install.pending', true));
	if (await fs.pathExists(stage)) {
		if (!samePath(await fs.realpath(stage), stage)) throw new Error('The update workspace is linked outside the installation.');
		await fs.remove(stage);
	}
	await verified.save(cacheFile, fullCheck);
	// Keep other realms at their last installed versions until selected.
	await writeText(receipt, JSON.stringify({
		versions: { ...previous, ...versions }, complete: true, uiRepairVersion: 1
	} satisfies InstallState));
}
