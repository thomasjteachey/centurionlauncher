import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

import fs from 'fs-extra';

const updateDirectory = (clientDir: string) => join(clientDir, 'CenturionOptions', 'Updates');

const checksum = async (file: string) => {
	const hash = createHash('sha256');
	for await (const bytes of createReadStream(file)) hash.update(bytes);
	return hash.digest('hex');
};

const isMadosBuild = async (path: string) => {
	const file = await open(path, 'r');
	try {
		const dos = Buffer.alloc(64);
		if ((await file.read(dos, 0, dos.length, 0)).bytesRead !== dos.length) return false;
		if (dos.readUInt16LE(0) !== 0x5a4d) return false;
		const header = Buffer.alloc(6);
		const { bytesRead } = await file.read(header, 0, header.length, dos.readUInt32LE(60));
		if (bytesRead !== header.length || header.readUInt32LE(0) !== 0x4550 || header.readUInt16LE(4) !== 0x8664) {
			return false;
		}
		return (await file.readFile()).includes('CenturionGetGraphicsPacks');
	} finally {
		await file.close();
	}
};

const getPaths = async (clientDir: string) => {
	const directory = updateDirectory(clientDir);
	if ((await fs.pathExists(directory)) &&
		(await fs.realpath(directory)).toLowerCase() !== directory.toLowerCase()) {
		throw new Error('The test update folder must be inside the client folder.');
	}
	return {
		directory,
		installed: join(clientDir, 'WowClient64.exe'),
		queued: join(directory, 'WowClient64.exe')
	};
};

const copyAndVerify = async (source: string, target: string, digest: string) => {
	const staged = target + '.' + randomUUID() + '.tmp';
	try {
		await fs.copyFile(source, staged);
		if (await checksum(staged) !== digest) throw new Error('The copied build did not match its source.');
		await fs.rename(staged, target);
	} finally {
		await fs.remove(staged);
	}
};

const isQueuedBuild = async (path: string) => {
	try {
		return (await fs.lstat(path)).isFile();
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
		throw error;
	}
};

export const hasMadosUpdate = async (dir: string) => {
	const { installed, queued } = await getPaths(dir);
	if (!(await isQueuedBuild(queued))) return false;
	const [current, next] = await Promise.all([checksum(installed), checksum(queued)]);
	return current !== next;
};

export const stageMadosUpdate = async (dir: string, selected: string) => {
	if (!isAbsolute(selected) || !(await isMadosBuild(selected))) {
		throw new Error('Choose a Mados build with in-game graphics packs.');
	}
	const paths = await getPaths(dir);
	const [current, next] = await Promise.all([checksum(paths.installed), checksum(selected)]);
	if (current === next) {
		if (await isQueuedBuild(paths.queued)) await fs.unlink(paths.queued);
		return false;
	}
	await fs.ensureDir(paths.directory);
	await copyAndVerify(selected, paths.queued, next);
	return true;
};

export const installMadosUpdate = async (dir: string) => {
	const { installed, queued } = await getPaths(dir);
	if (!(await isQueuedBuild(queued))) return;
	if (!(await isMadosBuild(queued))) throw new Error('Choose a Mados build with in-game graphics packs in Settings.');
	const current = await checksum(installed);
	if (current === await checksum(queued)) {
		await fs.unlink(queued);
		return;
	}
	try {
		await fs.rename(queued, installed);
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES') {
			throw new Error('Close the game before updating.');
		}
		throw error;
	}
};
