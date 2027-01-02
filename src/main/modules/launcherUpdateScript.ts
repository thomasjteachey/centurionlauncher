// The PowerShell that swaps the launcher's exe after it closes. Windows 7 ships
// PowerShell 2.0 and Windows 8 ships 3.0, so nothing newer may be used here: no
// Get-FileHash (4.0), Invoke-CimMethod (3.0) or Set-Content -NoNewline (5.0).
// scripts/test-launcher-update.cjs runs both scripts under 2.0.
const quote = (value: string) => value.replace(/'/g, "''");

export type ReplacePaths = {
	source: string;
	target: string;
	backup: string;
	candidate: string;
	log: string;
	ready: string;
	versionFile: string;
	newVersion: string;
	scriptPath: string;
	brokerPath: string;
	helperErrorPath: string;
	launcherPid: number;
	wrapperPid: number;
};

export const replaceScript = (paths: ReplacePaths) => `
$ErrorActionPreference = 'Stop'
$source = '${quote(paths.source)}'
$target = '${quote(paths.target)}'
$backup = '${quote(paths.backup)}'
$candidate = '${quote(paths.candidate)}'
$log = '${quote(paths.log)}'
$ready = '${quote(paths.ready)}'
$versionFile = '${quote(paths.versionFile)}'
$newVersion = '${quote(paths.newVersion)}'
$scriptPath = '${quote(paths.scriptPath)}'
$brokerPath = '${quote(paths.brokerPath)}'
$helperErrorPath = '${quote(paths.helperErrorPath)}'
$launcherPid = ${paths.launcherPid}
$wrapperPid = ${paths.wrapperPid}
$hadPreviousVersion = Test-Path -LiteralPath $versionFile
$previousVersion = if ($hadPreviousVersion) { [System.IO.File]::ReadAllText($versionFile) } else { $null }

function Get-Sha256([string] $path) {
    $stream = [System.IO.File]::OpenRead($path)
    try {
        $sha = [System.Security.Cryptography.SHA256]::Create()
        return [System.BitConverter]::ToString($sha.ComputeHash($stream))
    } finally {
        $stream.Close()
    }
}

function Write-UpdateLog([string] $message) {
    $timestamp = Get-Date -Format 'yyyy-MM-dd HH:mm:ss.fff'
    Add-Content -LiteralPath $log -Value "[$timestamp] $message" -ErrorAction SilentlyContinue
}

Write-UpdateLog "Waiting for launcher PID $launcherPid and portable wrapper PID $wrapperPid."
Set-Content -LiteralPath $ready -Value $PID -Force
Wait-Process -Id $launcherPid,$wrapperPid -ErrorAction SilentlyContinue
Remove-Item -LiteralPath $ready -Force -ErrorAction SilentlyContinue
Write-UpdateLog 'Launcher processes exited; beginning replacement.'

for ($attempt = 1; $attempt -le 120; $attempt++) {
    try {
        if (-not (Test-Path -LiteralPath $source)) {
            throw 'Downloaded launcher is missing.'
        }
        if (Test-Path -LiteralPath $candidate) {
            Remove-Item -LiteralPath $candidate -Force
        }
        Copy-Item -LiteralPath $source -Destination $candidate -Force
        $sourceHash = Get-Sha256 $source
        $candidateHash = Get-Sha256 $candidate
        if ($sourceHash -ne $candidateHash) {
            throw 'Staged launcher hash does not match the downloaded launcher.'
        }
        if (Test-Path -LiteralPath $backup) {
            Remove-Item -LiteralPath $backup -Force
        }
        if (Test-Path -LiteralPath $target) {
            Move-Item -LiteralPath $target -Destination $backup -Force
        }
		Move-Item -LiteralPath $candidate -Destination $target -Force
		[System.IO.File]::WriteAllText($versionFile, $newVersion, [System.Text.Encoding]::ASCII)
		$launchedProcess = Start-Process -FilePath $target -PassThru
        Write-UpdateLog "Replacement succeeded on attempt $attempt. Relaunched PID $($launchedProcess.Id)."
        if (Test-Path -LiteralPath $backup) {
            Remove-Item -LiteralPath $backup -Force -ErrorAction SilentlyContinue
        }
        if (Test-Path -LiteralPath $source) {
            Remove-Item -LiteralPath $source -Force -ErrorAction SilentlyContinue
        }
        Write-UpdateLog 'Launcher update completed successfully.'
		Remove-Item -LiteralPath $helperErrorPath -Force -ErrorAction SilentlyContinue
		Remove-Item -LiteralPath $brokerPath -Force -ErrorAction SilentlyContinue
		Remove-Item -LiteralPath $scriptPath -Force -ErrorAction SilentlyContinue
        exit 0
	} catch {
		Write-UpdateLog "Attempt $attempt failed: $($_.Exception.Message)"
		if ($hadPreviousVersion) {
			[System.IO.File]::WriteAllText($versionFile, $previousVersion, [System.Text.Encoding]::ASCII)
		} elseif (Test-Path -LiteralPath $versionFile) {
			Remove-Item -LiteralPath $versionFile -Force -ErrorAction SilentlyContinue
		}
        if (Test-Path -LiteralPath $backup) {
            if (Test-Path -LiteralPath $target) {
                Remove-Item -LiteralPath $target -Force -ErrorAction SilentlyContinue
            }
            Move-Item -LiteralPath $backup -Destination $target -Force
        }
        if (Test-Path -LiteralPath $candidate) {
            Remove-Item -LiteralPath $candidate -Force -ErrorAction SilentlyContinue
        }
        Start-Sleep -Milliseconds 500
    }
}

Write-UpdateLog 'Launcher update failed after 120 attempts. The original launcher was preserved.'
exit 1
`;

// Starts the helper through WMI, so it is no child of the closing launcher.
export const brokerScript = (commandLine: string) => `
$ErrorActionPreference = 'Stop'
$commandLine = '${quote(commandLine)}'
$result = ([wmiclass]'Win32_Process').Create($commandLine)
if ($result.ReturnValue -ne 0) {
    throw "Win32_Process.Create failed with code $($result.ReturnValue)."
}
`;
