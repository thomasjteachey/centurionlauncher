import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, type BigIntStats } from 'node:fs';
import { lstat, unlink } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';

import fs from 'fs-extra';
import yauzl from 'yauzl-promise';
import { z } from 'zod';

import { activeRemasteredPacks, DEFAULT_LAUNCHER_UPDATE_URL, FileMap } from '~common/constants';

import resumableFetch from './resumableFetch';
import { RETIRED_DLL_SHA256, RETIRED_PATCHES } from './retiredPatchFiles';
import { migrateAddonSaves } from './retiredAddons';
import updateFetch from './updateFetch';

declare const __MADOS_RELEASE__: { version: string; manifestSHA256: string };

const release = __MADOS_RELEASE__;
const scratchName = '.launcher/mados-download';
const stateName = '.launcher/mados-install.json';
const verifiedName = '.launcher/mados-verified.json';
const markerName = 'CenturionOptions/LiveGraphics.enabled';
const packName = 'CenturionOptions/ActiveTestPacks.txt';
const skyboxPack = 'forever-skyboxes';
const initialPacks = ['hd-textures', 'hd-creatures', 'hd-spells', 'hd-players', skyboxPack, 'forever-weather'];
const nativeUiArchive = 'data/patch-r.mpq';
const managedAddonFiles = new Set([
	'interface/addons/centurion_gmminimaplayout/minimaplayout.lua',
	'interface/addons/centurion_gmminimaplayout/centurion_gmminimaplayout.toc'
]);
const retiredInterfaceArchives = ['Data/patch-L.MPQ', 'CenturionOptions/DisabledGraphics/Data/patch-L.MPQ'];

// Receipts from before this updater had no record of which file versions were installed.
const publishedManifestHashes: Partial<Record<string, string>> = {
	'1.2.1': 'f329ac890d6f386faa86184831ae82c7b04a98a118f4bf04dc8d959fe494ea09',
	'1.2.2': 'a876f6a02b68b0440771f682be98d108312299082507de8a0348097035e54124',
	'1.2.3': '5160e396d9d64855076ccc6664406f4b221fd5ebf2fb586a3a24985525b8818c',
	'1.2.4': '73db09004524a794306b8091a643bd5f42213dedff51be7df3f28666110694c8',
	'1.2.6': '83815c478ba7f1ab9472bb502829c44c19202dabb2cbc554576c226dfd7b27b1',
	'1.2.7': '720fc3b692a36a01c8288ea5030767afa577cff843d57a68ee218a08362ffbcd',
	'1.2.10': 'e12e31236dc221e078d810088bbed29a9b1377106090c8547791c41e848b2efd',
	'1.2.11': 'f1aeace44cd067a65a7e9e124505c7f4e35cb70b2cbf9f1eab285a4d80e56c82',
	'1.2.12': '8d11834403abd4d29d503d3689e62b3fa6670e7dcc5b553002f3e3230377fbae',
	'1.2.14': '65ab3c511756aee1d20f549d7a0328f6b14b50e528d4ced5c49e7f3752dcc551',
	'1.2.15': '24b95d857f16087c3b40c01021f5b9f584ff349eb3ba23809e5185875612a7b6',
	'1.2.17': '6e2ba2a9a3d2ece08cb5bd1c018e06762dc81622698a246f1492d8ab6d2e2812',
	'1.2.19': 'c3b611c932dc304d0c76893af5ce3bda2e5ac908c09398251cc072bdf59caa59',
	'1.2.20': '3673a106e0370bca392594cedf65bdb7fb5a58e888565fb6f1668ad3aa3d38f8',
	'1.2.22': 'c9c7f37035c114c7ac983d948173feb510afe6c4a2a745881edf1adade690911',
	'1.2.23': 'a7058dabfa27c53a01041701c242fb5c89febce25ef885ecde2adcef7449a189',
	'1.2.24': '2ad2e62175ebfb668e88212ed2f074257117e049bb0dd031e7a53f2955d215d2',
	'1.2.25': '260ec8188f2ff60ee5418ae5a74a27afd9c928d4ad2fee62e4a2d1d796b0f8dd',
	'1.2.26': 'e05d2213da0af7e5fa48993a07b207cb214662fcc7f03c62ceab4bbb2265fbfc',
	'1.2.27': '33aa2b058d734de30cb1df2fd01e20a6c996651621b87fece9aed2dfe9434667',
	'1.2.28': 'd12a87c91eae82a713cbe627325cee965c124082a123f621a30c7b793e7b18b4',
	'1.2.29': '27c433c0c69903fc40024b9c85e4c3269591926d0edad758a518478daaefd4b8'
};

const versionSchema = z.string().regex(/^\d+\.\d+\.\d+$/);
const fileSchema = z.object({
	path: z.string().min(1),
	size: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
	sha256: z.string().regex(/^[0-9a-f]{64}$/)
});
const manifestSchema = z.object({
	schema: z.literal(1),
	release: versionSchema,
	archives: z.array(fileSchema).min(1),
	runtime: z.array(fileSchema).min(1),
	bundle: fileSchema
});
type FileEntry = z.infer<typeof fileSchema>;
type Manifest = z.infer<typeof manifestSchema>;
const baselineSchema = z.object({ release: versionSchema, completedAtNs: z.string().regex(/^[1-9]\d{0,19}$/) });
type InstallBaseline = z.infer<typeof baselineSchema>;
type InstallState = {
	release: string;
	complete: boolean;
	previous?: InstallBaseline;
	migrated?: boolean;
	nativeUiMigrated?: boolean;
	verifiedFiles?: boolean;
	uiRepairVersion?: number;
};
type InstalledRelease = { completedAtNs: bigint; files: Map<string, FileEntry> };
type LocalFile = { path: string; info?: BigIntStats };
export type ReleaseProgress = { done: number; total: number; phase: string };

const feedRoot = (version: string) =>
	new URL(`mados/${version}/`, DEFAULT_LAUNCHER_UPDATE_URL);
const fileKey = (name: string) => name.toLowerCase();
const samePath = (a: string, b: string) => process.platform === 'win32' ? fileKey(a) === fileKey(b) : a === b;

function validateRelative(name: string) {
	if (name.split('/').some(part => !/^[a-z0-9_-][a-z0-9_.-]*$/i.test(part) ||
		part.endsWith('.') || /^(?:aux|nul|prn|con|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) {
		throw new Error('The Mados manifest contains an invalid file path.');
	}
}

function validateManifest(manifest: Manifest, version: string) {
	if (manifest.release !== version || manifest.bundle.path !== 'runtime.zip') {
		throw new Error('The Mados manifest belongs to a different release.');
	}
	const names = new Set<string>();
	for (const file of [...manifest.archives, ...manifest.runtime]) {
		validateRelative(file.path);
		const key = fileKey(file.path);
		if (names.has(key)) throw new Error('The Mados manifest contains a duplicate file.');
		names.add(key);
	}
	const retiredKeys = retiredInterfaceArchives.map(fileKey);
	for (const file of manifest.archives) {
		if (retiredKeys.includes(fileKey(file.path))) {
			throw new Error('The Mados manifest contains a retired interface archive.');
		}
		if (!managedAddonFiles.has(fileKey(file.path)) &&
			!/^(?:Data\/(?:enUS\/)?[\w-]+\.MPQ|CenturionOptions\/(?:ModelProfiles|DisabledGraphics\/Data)\/[\w-]+\.MPQ|doublejump\/\d+\.djs)$/i.test(file.path)) {
			throw new Error('The Mados manifest contains an unsupported archive path.');
		}
	}
	for (const file of manifest.runtime) {
		if (!/^(?:(?:WowClient64\.exe|XvidDecoder\.dll|msvcp140(?:_atomic_wait)?\.dll|vcruntime140(?:_1)?\.dll)$|(?:Vulkan|HD|Cameras|CataWater|DLSS|forever_data|FSR|LICENSES)\/|Interface\/AddOns\/(?:CENTURION_ForeverPane|CENTURION_Nameplates|CENTURION_RemasteredUI|CENTURION_Balin|CENTURION_BotStats|CENTURION_GMOnline|WaystoneHD)\/)/i.test(file.path)) {
			throw new Error('The Mados manifest contains an unsupported runtime file.');
		}
		if (names.has(nativeUiArchive) && /^Interface\/AddOns\//i.test(file.path)) {
			throw new Error('The native Centurion UI release contains a duplicate add-on.');
		}
	}
	for (const required of ['wowclient64.exe', 'xviddecoder.dll', 'msvcp140.dll', 'msvcp140_atomic_wait.dll', 'vcruntime140.dll', 'vcruntime140_1.dll',
		'forever_data/ar_world_light.txt', 'data/common.mpq', 'data/enus/locale-enus.mpq', 'data/patch-f.mpq', 'data/patch-g.mpq', 'data/patch-h.mpq',
		'data/patch-t.mpq', 'data/patch-u.mpq', 'data/patch-v.mpq', 'centurionoptions/disabledgraphics/data/patch-y.mpq',
		'centurionoptions/modelprofiles/stock.mpq', 'centurionoptions/modelprofiles/original.mpq',
		'centurionoptions/modelprofiles/players.mpq', 'centurionoptions/modelprofiles/all.mpq']) {
		if (!names.has(required)) throw new Error('A required Mados file is missing from the manifest.');
	}
}

export class InstallPaths {
	private checkedDirectories = new Set<string>();
	constructor(readonly root: string) {}

	async file(name: string, ignoreMissing = false) {
		return (await this.inspect(name, ignoreMissing)).path;
	}

	async inspect(name: string, ignoreMissing = false): Promise<LocalFile> {
		// All metadata paths come from this module or from the authenticated manifest.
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

	constructor(private readonly cached: Map<string, string>, private readonly installed?: InstalledRelease) {}

	matchInstalled(file: LocalFile, spec: FileEntry, onBytes?: (bytes: number) => void) {
		const { info } = file;
		const previous = this.installed?.files.get(spec.path);
		// A completed receipt vouches for the previous manifest's files at their original paths.
		if (this.installed && previous && info?.ino && info.size === BigInt(previous.size) &&
			info.ctimeNs > 0n && info.ctimeNs <= this.installed.completedAtNs &&
			info.mtimeNs <= this.installed.completedAtNs) {
			const key = fileFingerprint(info);
			if (!this.cached.has(key) && !this.checked.has(key)) this.checked.set(key, previous.sha256);
		}
		return this.match(file, spec, onBytes);
	}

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

async function safeUnlink(file: string) {
	try {
		await unlink(file);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
	}
}

export async function readInstallState(root: string): Promise<InstallState | undefined> {
	const file = await new InstallPaths(root).file(stateName, true);
	return fs.readJson(file).catch(error => {
		if (error.code !== 'ENOENT') throw error;
		return undefined;
	});
}

async function fetchManifest(pin = release, timeout = 30000) {
	if (!versionSchema.safeParse(pin.version).success || !/^[0-9a-f]{64}$/.test(pin.manifestSHA256)) {
		throw new Error('This launcher has no published Mados release configured.');
	}
	const url = new URL('manifest.json', feedRoot(pin.version));
	const response = await updateFetch(url.href, { redirect: 'error', size: 8 * 1024 * 1024, timeout });
	if (!response.ok) throw new Error(`The Mados update server returned ${response.status}.`);
	const bytes = await response.buffer();
	if (createHash('sha256').update(bytes).digest('hex') !== pin.manifestSHA256) {
		throw new Error('The Mados update manifest did not match this launcher.');
	}
	const manifest = manifestSchema.parse(JSON.parse(bytes.toString('utf8')));
	if (manifest.release !== pin.version) throw new Error('The Mados manifest belongs to a different release.');
	return manifest;
}

async function loadInstalledRelease(baseline: InstallBaseline | undefined): Promise<InstalledRelease | undefined> {
	if (!baseline) return undefined;
	const pin = publishedManifestHashes[baseline.release];
	if (!pin) return undefined;
	const manifest = await fetchManifest({ version: baseline.release, manifestSHA256: pin }, 5000).catch(() => undefined);
	if (!manifest) return undefined;
	return {
		completedAtNs: BigInt(baseline.completedAtNs),
		files: new Map([...manifest.archives, ...manifest.runtime].map(entry => [entry.path, entry]))
	};
}

type Transfer = (entry: FileEntry, output: string, report: (bytes: number) => void) => Promise<void>;
type VerifiedTransfer = (...args: Parameters<Transfer>) => Promise<BigIntStats>;

async function download(entry: FileEntry, output: string, report: (bytes: number) => void,
	verify: () => Promise<BigIntStats | undefined>) {
	const name = entry.path === 'runtime.zip' ? entry.path : `assets/${entry.sha256}.bin`;
	const url = new URL(name, feedRoot(release.version));
	for (const force of [false, true]) {
		await resumableFetch(url.href, output, progress => {
			report(Math.min(entry.size, progress.done + progress.initialPartial));
		}, { throttle: 200, force });
		const match = await verify();
		if (match) return match;
		await safeUnlink(output);
	}
	throw new Error(`Downloaded file did not pass verification (${entry.path}). Retry Update.`);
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

async function transferArchives(paths: InstallPaths, manifest: Manifest, caches: string[], verified: VerifiedFiles,
	report: (value: ReleaseProgress) => void, transfer: VerifiedTransfer, saveVerified: () => Promise<void>) {
	const usedObjects = new Map<string, string>();
	const pending: Array<{ entry: FileEntry; target: string; reusable?: string; installedSize: number }> = [];
	const checkTotal = manifest.archives.reduce((bytes, entry) => bytes + entry.size, 0);
	let checked = 0;
	const checkProgress = (bytes = 0) => report({ done: Math.min(checked + bytes, checkTotal), total: checkTotal, phase: 'Checking game archives' });
	checkProgress();
	for (const entry of manifest.archives) {
		const file = await paths.inspect(entry.path);
		if (await verified.matchInstalled(file, entry, checkProgress)) {
			usedObjects.set(entry.sha256, file.path);
		} else {
			const alternate = archiveAlternates[entry.path];
			const candidates = caches.filter(cache => fileKey(cache.split(/[\\/]/).at(-1) ?? '') === fileKey(entry.path.split('/').at(-1) ?? ''));
			if (alternate) candidates.unshift(await paths.file(alternate, true));
			const reusable = await firstMatch(candidates, entry, verified);
			pending.push({ entry, target: file.path, reusable, installedSize: Number(file.info?.size ?? 0) });
		}
		checked += entry.size;
		checkProgress();
	}
	await saveVerified();
	let total = pending.reduce((bytes, task) => bytes + (task.reusable ? 0 : task.entry.size), 0);
	let done = 0;
	// Install files that free space first. Only one archive is staged at a time.
	pending.sort((a, b) => (b.installedSize - b.entry.size) - (a.installedSize - a.entry.size));
	for (const task of pending) {
		const { entry, target, reusable } = task;
		report({ done, total, phase: 'Installing game archives' });
		const installed = usedObjects.get(entry.sha256);
		const matchingInstall = installed ? await verified.match(await inspectFile(installed), entry) : undefined;
		if (installed && matchingInstall) {
			const link = target + '.' + randomUUID() + '.tmp';
			try {
				await fs.link(installed, link);
				await fs.rename(link, target);
				await verified.rememberInstalled(target, entry, matchingInstall);
				if (!reusable) done += entry.size;
				continue;
			} catch (error) {
				if (!['EXDEV', 'ENOTSUP', 'EOPNOTSUPP', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
			} finally {
				await safeUnlink(link);
			}
		}
		const matchingReuse = reusable ? await verified.match(await inspectFile(reusable), entry) : undefined;
		if (reusable && matchingReuse) {
			await fs.rename(reusable, target);
			await verified.rememberInstalled(target, entry, matchingReuse);
			usedObjects.set(entry.sha256, target);
			continue;
		}
		if (reusable) total += entry.size;
		const staged = await paths.file(`${scratchName}/${entry.sha256}.bin`);
		await paths.file(`${scratchName}/${entry.sha256}.bin.partial`, true);
		const downloaded = await transfer(entry, staged, bytes => report({ done: done + bytes, total, phase: 'Downloading game archives' }));
		await fs.rename(staged, target);
		await verified.rememberInstalled(target, entry, downloaded);
		usedObjects.set(entry.sha256, target);
		done += entry.size;
	}
}

async function firstMatch(candidates: string[], entry: FileEntry, verified: VerifiedFiles) {
	for (const candidate of candidates) {
		if (await verified.match(await inspectFile(candidate), entry)) return candidate;
	}
	return undefined;
}

// These shared addons are only shipped as defaults. Existing player copies take precedence.
const isSharedAddon = (spec: FileEntry) => /^Interface\/AddOns\/(CENTURION_Balin|CENTURION_BotStats|CENTURION_GMOnline)\//i.test(spec.path);

async function installRuntime(paths: InstallPaths, manifest: Manifest, verified: VerifiedFiles,
	report: (value: ReleaseProgress) => void, transfer: VerifiedTransfer, saveVerified: () => Promise<void>) {
	const checkTotal = manifest.runtime.length;
	const pending = new Set<string>();
	const checkProgress = (done: number) => report({ done, total: checkTotal, phase: 'Checking installed game runtime' });
	checkProgress(0);
	const batchSize = 32;
	for (let start = 0; start < checkTotal; start += batchSize) {
		const batch = manifest.runtime.slice(start, start + batchSize);
		await Promise.all(batch.map(async spec => {
			const file = await paths.inspect(spec.path, true);
			if (file.info && isSharedAddon(spec)) return;
			if (!(await verified.matchInstalled(file, spec))) pending.add(spec.path);
		}));
		checkProgress(start + batch.length);
	}
	await saveVerified();
	if (!pending.size) return;

	const bundle = await paths.file(`${scratchName}/runtime.zip`);
	await paths.file(`${scratchName}/runtime.zip.partial`, true);
	await transfer(manifest.bundle, bundle, bytes => {
		report({ done: bytes, total: manifest.bundle.size, phase: 'Downloading game runtime bundle' });
	});

	const expected = new Map(manifest.runtime.map(entry => [entry.path, entry]));
	const staged = await paths.file(`${scratchName}/runtime-file.pending`);
	const zip = await yauzl.open(bundle);
	const total = pending.size;
	const phase = 'Installing game runtime files';
	let done = 0;
	try {
		report({ done: 0, total, phase });
		for await (const file of zip) {
			const spec = expected.get(file.filename);
			if (!spec || file.uncompressedSize !== spec.size) throw new Error('Unexpected file in the Mados runtime bundle.');
			expected.delete(file.filename);
			if (!pending.has(spec.path)) continue;
			const target = await paths.inspect(spec.path);
			if (!(target.info && isSharedAddon(spec))) {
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
					throw new Error(`Failed to verify ${spec.path}.`);
				}
				await fs.rename(staged, target.path);
				await verified.rememberInstalled(target.path, spec, info);
			}
			done += 1;
			report({ done, total, phase });
		}
		if (expected.size !== 0) throw new Error('The runtime bundle is missing a Mados file.');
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

const retired = [
	'Data/patch-Z.MPQ', 'Data/patch-P.MPQ', 'Data/patch-Y.MPQ', 'Data/enUS/patch-enUS-V.MPQ',
	'Data/enUS/patch-enUS-X.MPQ'
];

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

async function finishInstall(paths: InstallPaths, manifest: Manifest, migrated: boolean) {
	const kept = new Set([...manifest.archives, ...manifest.runtime].map(entry => fileKey(entry.path)));
	await retireLegacyClientFiles(paths.root);
	await retireLooseUi(paths.root);
	await retireExtraPatches(paths, kept);
	const managed = Object.values(FileMap).flatMap(meta =>
		(meta.files ?? []).concat(meta.removeWhenUnused ?? []).map(name => `${meta.extractPath}/${name}`));
	for (const name of new Set([...retired, ...retiredInterfaceArchives, ...managed])) {
		const safe = name.replace(/\\/g, '/').replace(/^\.\//, '');
		if (!safe || kept.has(fileKey(safe)) || /^(?:WTF|Interface|Fonts|Screenshots|\.launcher)\//i.test(safe)) continue;
		const file = await paths.file(safe, true);
		await safeUnlink(file);
	}
	for (const folder of ['cached', 'downloads'] as const) {
		const cache = join(paths.root, '.launcher', folder);
		if (!(await fs.pathExists(cache))) continue;
		await legacyCaches(paths.root, folder);
		await fs.remove(cache);
	}

	const active = await paths.file(packName);
	const saved = await fs.readFile(active, 'utf8').catch(error => {
		if (error.code !== 'ENOENT') throw error;
		return undefined;
	});
	const previous = saved === undefined
		? await fs.readJson(await paths.file('.launcher/settings.json', true), { throws: false }).catch(error => {
			if (error.code !== 'ENOENT') throw error;
			return undefined;
		})
		: undefined;
	const marker = await paths.file(markerName);
	const configured = await fs.pathExists(marker);
	let packs: string[] = saved !== undefined
		? saved.trim().split(',')
		: Array.isArray(previous?.optionalPatches)
			? previous.optionalPatches.filter((pack: unknown) => typeof pack === 'string')
			: [];
	// The old launcher saves [] even if the player never touched graphics.
	// A Mados selection (including "none"), marker or receipt always wins.
	if (!migrated && !configured && saved === undefined) {
		const legacy = activeRemasteredPacks(packs).filter(pack => pack === 'hd-bgs' || pack === 'world-terrain');
		// Alt World takes precedence over the default skyboxes.
		packs = [...initialPacks, ...legacy];
	}
	// Core pack archives are mandatory. Weather and skyboxes can be stored in
	// either location supported by the native client or absent in older feeds.
	const hasArchive = (name: string) => kept.has('data/' + name) || kept.has('centurionoptions/disabledgraphics/data/' + name);
	const useSkyboxes = hasArchive('patch-k.mpq') && packs.lastIndexOf(skyboxPack) > packs.lastIndexOf('world-terrain');
	const selection = activeRemasteredPacks(useSkyboxes ? packs.filter(pack => pack !== 'world-terrain') : packs);
	if (useSkyboxes) selection.push(skyboxPack);
	if (packs.includes('forever-weather') && hasArchive('patch-j.mpq')) {
		selection.push('forever-weather');
	}
	const normalized = (selection.join(',') || 'none') + '\n';
	if (saved !== normalized) await writeText(active, normalized);
	if (!configured) {
		const config = await paths.file('WTF/Config.wtf');
		const text = await fs.readFile(config, 'utf8').catch(error => {
			if (error.code !== 'ENOENT') throw error;
			return '';
		});
		// A missing marker can also mean a repair. Restore Vulkan in that case,
		// but leave the player's VSync preference (including an absent key) alone.
		const eol = text && !text.includes('\r\n') ? '\n' : '\r\n';
		const lines = text.split(/\r?\n/).filter(line => {
			const key = /^\s*SET\s+(\S+)/i.exec(line)?.[1].toLowerCase();
			return key !== 'gxapi' && (migrated || key !== 'gxvsync');
		});
		if (lines[lines.length - 1] === '') lines.pop();
		lines.push('SET gxApi "vulkan"');
		if (!migrated) lines.push('SET gxVSync "0"');
		await writeText(config, lines.join(eol) + eol);
		await writeText(marker, 'Centurion in-game graphics packs\n');
	}
}

export async function migrateMados(root: string, report: (value: ReleaseProgress) => void, force = false) {
	report({ done: 0, total: 0, phase: 'Checking the Mados release' });
	const manifest = await fetchManifest();
	return installMadosManifest(root, manifest, report, undefined, force);
}

export async function installMadosManifest(root: string, manifest: Manifest,
	report: (value: ReleaseProgress) => void, transfer?: Transfer, force = false) {
	validateManifest(manifest, manifest.release);
	report({ done: 0, total: 0, phase: 'Preparing game update' });
	const paths = new InstallPaths(await fs.realpath(root));
	const receipt = await paths.inspect(stateName);
	const state: InstallState | undefined = receipt.info ? await fs.readJson(receipt.path, { throws: false }) : undefined;
	const migrated = state?.complete === true || state?.migrated === true;
	if (!migrated) report({ done: 0, total: 0, phase: 'Preparing client migration' });
	const caches = migrated ? [] : await legacyCaches(paths.root);
	const cacheFile = await paths.file(verifiedName);
	const fullCheck = force || state?.uiRepairVersion !== 1;
	const cache = fullCheck ? new Map<string, string>() : parseVerificationCache(await fs.readJson(cacheFile, { throws: false }).catch(error => {
		if (error.code !== 'ENOENT') throw error;
		return undefined;
	}));
	const parsedBaseline = baselineSchema.safeParse(state?.complete === true
		? (state.verifiedFiles && cache.size ? undefined : { release: state.release, completedAtNs: receipt.info?.mtimeNs.toString() })
		: state?.previous);
	const baseline = !fullCheck && parsedBaseline.success ? parsedBaseline.data : undefined;
	const installed = await loadInstalledRelease(baseline);
	const verified = new VerifiedFiles(cache, installed);
	let nativeUiMigrated = state?.nativeUiMigrated === true ||
		installed?.files.has('Data/patch-R.MPQ') === true;
	const fetchVerified: VerifiedTransfer = async (entry, output, onBytes) => {
		const verify = async () => {
			const phase = entry.path === 'runtime.zip' ? 'Verifying game runtime bundle' : 'Verifying downloaded archive';
			const progress = (done: number) => report({ done: Math.min(done, entry.size), total: entry.size, phase });
			progress(0);
			const match = await verified.match(await inspectFile(output), entry, progress);
			if (match) progress(entry.size);
			return match;
		};
		if (!transfer) return download(entry, output, onBytes, verify);
		await transfer(entry, output, onBytes);
		const match = await verify();
		if (!match) throw new Error(`Failed to verify ${entry.path}.`);
		return match;
	};
	const saveVerified = () => verified.save(cacheFile);
	await writeText(receipt.path, JSON.stringify({
		release: manifest.release, complete: false, migrated, previous: baseline, nativeUiMigrated
	}));
	try {
		await transferArchives(paths, manifest, caches, verified, report, fetchVerified, saveVerified);
		await installRuntime(paths, manifest, verified, report, fetchVerified, saveVerified);
	} catch (error) {
		await saveVerified().catch(() => {});
		throw error;
	}
	report({ done: 0, total: 0, phase: migrated ? 'Finalizing update' : 'Finishing client migration' });
	await finishInstall(paths, manifest, migrated);
	if (manifest.archives.some(entry => fileKey(entry.path) === nativeUiArchive)) {
		await retireBattlefieldMinimapOverride(paths.root);
		await retireNativeUiAddons(paths.root);
		nativeUiMigrated = true;
	}
	const stage = dirname(await paths.file(`${scratchName}/runtime.zip`, true));
	if (await fs.pathExists(stage)) {
		if (!samePath(await fs.realpath(stage), stage)) throw new Error('The update workspace is linked outside the installation.');
		await fs.remove(stage);
	}
	await verified.save(cacheFile, true);
	await writeText(receipt.path, JSON.stringify({
		release: manifest.release, complete: true, verifiedFiles: true, uiRepairVersion: 1, nativeUiMigrated
	}));
}
