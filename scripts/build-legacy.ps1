# Builds the legacy launcher for Windows 7, 8 and 8.1.
#
# Electron 23 and newer do not start on those systems (the main build fails with
# "DiscardVirtualMemory could not be located"). Electron 22 is the last version
# that supports them. This copies the project into .legacy-build, swaps in
# Electron 22 there, and builds with the 'legacy' update channel, so the main
# node_modules and dist are left alone.
#
# Output: dist-legacy\centurionlauncher-legacy.zip (contains CenturionLauncher.exe).
# Publish it beside centurionlauncher.zip, then write the version number into
# centurionlauncher-legacy.version on the server.

$ErrorActionPreference = 'Stop'

$legacyElectron = '22.3.27'
$projectRoot = Split-Path $PSScriptRoot -Parent
$work = Join-Path $projectRoot '.legacy-build'
$output = Join-Path $projectRoot 'dist-legacy'

New-Item -ItemType Directory -Force $work | Out-Null
# Mirror the sources but keep the work tree's node_modules between runs.
robocopy $projectRoot $work /MIR /NFL /NDL /NJH /NJS /NP `
	/XD node_modules dist out dist-legacy .legacy-build .git `
	/XF src.zip *.tsbuildinfo | Out-Null
if ($LASTEXITCODE -ge 8) { throw "robocopy failed ($LASTEXITCODE)" }

Push-Location $work
try {
	$package = Get-Content package.json -Raw | ConvertFrom-Json
	$package.devDependencies.electron = $legacyElectron
	# No BOM: Windows PowerShell's utf8 encoding would add one.
	[System.IO.File]::WriteAllText(
		(Join-Path $work 'package.json'),
		($package | ConvertTo-Json -Depth 20),
		(New-Object System.Text.UTF8Encoding $false))

	npm install --no-audit --no-fund
	if ($LASTEXITCODE -ne 0) { throw 'npm install failed' }

	$installed = (Get-Content node_modules\electron\package.json -Raw | ConvertFrom-Json).version
	if ($installed -ne $legacyElectron) {
		throw "Expected Electron $legacyElectron, got $installed"
	}

	$env:CENTURION_LAUNCHER_CHANNEL = 'legacy'
	npx electron-vite build
	if ($LASTEXITCODE -ne 0) { throw 'electron-vite build failed' }

	if (Test-Path dist) { Remove-Item -Recurse -Force dist }
	npx electron-builder --config
	if ($LASTEXITCODE -ne 0) { throw 'electron-builder failed' }
}
finally {
	Remove-Item Env:CENTURION_LAUNCHER_CHANNEL -ErrorAction SilentlyContinue
	Pop-Location
}

New-Item -ItemType Directory -Force $output | Out-Null
Copy-Item (Join-Path $work 'dist\CenturionLauncher.exe') $output -Force
Compress-Archive `
	-LiteralPath (Join-Path $output 'CenturionLauncher.exe') `
	-DestinationPath (Join-Path $output 'centurionlauncher-legacy.zip') `
	-CompressionLevel Optimal `
	-Force

Write-Host "Created $output\centurionlauncher-legacy.zip (Electron $legacyElectron)"
