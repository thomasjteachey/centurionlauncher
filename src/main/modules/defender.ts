import { execFile } from 'node:child_process';
import path from 'node:path';

import Logger from './logger';

export type DefenderResult = { ok: boolean; message: string };

const quote = (value: string) => `'${value.replace(/'/g, "''")}'`;

// PowerShell's -EncodedCommand takes base64 of UTF-16LE, which spares every
// quoting problem of passing paths through two command lines.
const encode = (script: string) => Buffer.from(script, 'utf16le').toString('base64');

const ERROR_CANCELLED = 1223;

/**
 * Adds Windows Defender exclusions for the given absolute paths. Changing
 * Defender settings needs an administrator, so this starts an elevated
 * PowerShell and the player sees Windows' UAC prompt; declining it changes
 * nothing. The elevated side reads the exclusions back, because Group Policy
 * can silently ignore local ones.
 */
export const addDefenderExclusions = (paths: string[]): Promise<DefenderResult> => {
	const inner = [
		"$ErrorActionPreference = 'Stop'",
		'try {',
		`  $paths = @(${paths.map(quote).join(', ')})`,
		'  Add-MpPreference -ExclusionPath $paths',
		'  $have = @((Get-MpPreference).ExclusionPath)',
		'  foreach ($p in $paths) { if ($have -notcontains $p) { exit 3 } }',
		'  exit 0',
		'} catch { exit 2 }'
	].join('\n');

	const outer =
		'try { $p = Start-Process -FilePath powershell.exe -Verb RunAs -Wait -PassThru ' +
		"-WindowStyle Hidden -ArgumentList '-NoProfile','-NonInteractive','-EncodedCommand'," +
		`'${encode(inner)}'; exit $p.ExitCode } catch { exit ${ERROR_CANCELLED} }`;

	const systemRoot = process.env.SystemRoot ?? 'C:\\Windows';
	const powershell = path.win32.join(
		systemRoot,
		'System32',
		'WindowsPowerShell',
		'v1.0',
		'powershell.exe'
	);

	Logger.log(`Asking for Windows Defender exclusions: ${paths.join(', ')}`);
	return new Promise(resolve => {
		execFile(
			powershell,
			['-NoProfile', '-NonInteractive', '-Command', outer],
			{ windowsHide: true },
			error => {
				const code = error ? Number(error.code ?? 1) : 0;
				const result: DefenderResult =
					code === 0
						? { ok: true, message: 'Added to Windows Defender exclusions.' }
						: code === ERROR_CANCELLED
						  ? { ok: false, message: 'Cancelled at the Windows permission prompt.' }
						  : code === 3
						    ? {
										ok: false,
										message:
											'Windows did not keep the exclusion; it may be managed by your organisation.'
							  }
						    : {
										ok: false,
										message:
											'Could not change Windows Defender settings. Another antivirus may be in charge.'
							  };
				Logger.log(
					`Defender exclusion result: ${code} (${result.message})`,
					result.ok ? undefined : 'warning'
				);
				resolve(result);
			}
		);
	});
};
