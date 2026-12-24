# Builds the launcher for Windows 7, 8 and 8.1 (the 'legacy' update channel).
#
# Electron 23 and newer do not start on those systems (the main build fails with
# "DiscardVirtualMemory could not be located"). Electron 22 is the last version
# that supports them. This copies the project into .legacy-build, swaps in
# Electron 22 there, and builds with the 'legacy' update channel, so the main
# node_modules and dist are left alone.
#
# By default this builds the Mados release launcher, the same one the main
# channel gets from "npm run dist:mados-release", with the version from
# electron-builder.mados.release.yml. It also carries the two system libraries
# those Windows versions can lack (see src/main/modules/downlevelRuntime.ts):
# the Universal C Runtime from the Windows SDK and Electron 22's
# d3dcompiler_47.dll. release-tools\mados-vulkan-probe.exe must exist, as for
# the main Mados release.
#
# -OldClient builds the retired 3.3.5 launcher (version from package.json)
# instead. The old client stopped receiving updates on 2026-12-24.
#
# Output: dist-legacy\centurionlauncher-legacy.zip (contains CenturionLauncher.exe).
# Publish it beside centurionlauncher.zip, then write the version number into
# centurionlauncher-legacy.version on the server.

param([switch]$OldClient)

$ErrorActionPreference = 'Stop'

$legacyElectron = '22.3.27'
$projectRoot = Split-Path $PSScriptRoot -Parent
$work = Join-Path $projectRoot '.legacy-build'
$output = Join-Path $projectRoot 'dist-legacy'

if (-not $OldClient) {
	$probe = Join-Path $projectRoot 'release-tools\mados-vulkan-probe.exe'
	if (-not (Test-Path $probe)) { throw "Missing $probe" }
	$release = Get-Content (Join-Path $projectRoot 'electron-builder.mados.release.yml') -Raw
	if ($release -notmatch '(?m)^\s+version:\s*([0-9.]+)\s*$') { throw 'No version in electron-builder.mados.release.yml' }
	$version = $Matches[1]
	$runtime = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\Redist\*\ucrt\DLLs\x64" -Directory -ErrorAction SilentlyContinue |
		Sort-Object { [version]$_.Parent.Parent.Parent.Name } | Select-Object -Last 1
	if (-not $runtime) { throw 'The Windows SDK Universal C Runtime redistributable (Redist\<version>\ucrt\DLLs\x64) is not installed.' }
}

New-Item -ItemType Directory -Force $work | Out-Null
# Mirror the sources but keep the work tree's node_modules between runs.
robocopy $projectRoot $work /MIR /NFL /NDL /NJH /NJS /NP `
	/XD node_modules dist out dist-legacy .legacy-build .git `
		out-mados out-mados-release dist-mados dist-mados-release dist-mados-legacy `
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
	if ($OldClient) {
		npx electron-vite build
		if ($LASTEXITCODE -ne 0) { throw 'electron-vite build failed' }

		if (Test-Path dist) { Remove-Item -Recurse -Force dist }
		npx electron-builder --config
		if ($LASTEXITCODE -ne 0) { throw 'electron-builder failed' }
		$built = Join-Path $work 'dist\CenturionLauncher.exe'
	} else {
		$downlevel = Join-Path $work 'release-tools\downlevel'
		if (Test-Path $downlevel) { Remove-Item -Recurse -Force $downlevel }
		New-Item -ItemType Directory -Force $downlevel | Out-Null
		Copy-Item (Join-Path $runtime.FullName '*.dll') $downlevel
		Copy-Item node_modules\electron\dist\d3dcompiler_47.dll $downlevel
		if (-not (Test-Path (Join-Path $downlevel 'ucrtbase.dll'))) { throw "No ucrtbase.dll in $($runtime.FullName)" }

		node scripts/test-downlevel-runtime.cjs
		if ($LASTEXITCODE -ne 0) { throw 'test-downlevel-runtime failed' }
		node scripts/test-mados-cleanup.cjs
		if ($LASTEXITCODE -ne 0) { throw 'test-mados-cleanup failed' }

		npx electron-vite build --mode mados-release --outDir out-mados-release
		if ($LASTEXITCODE -ne 0) { throw 'electron-vite build failed' }

		if (Test-Path dist-mados-legacy) { Remove-Item -Recurse -Force dist-mados-legacy }
		npx electron-builder --config electron-builder.mados.legacy.yml --publish never "-c.extraMetadata.version=$version"
		if ($LASTEXITCODE -ne 0) { throw 'electron-builder failed' }
		$built = Join-Path $work 'dist-mados-legacy\CenturionLauncher.exe'
	}
}
finally {
	Remove-Item Env:CENTURION_LAUNCHER_CHANNEL -ErrorAction SilentlyContinue
	Pop-Location
}

New-Item -ItemType Directory -Force $output | Out-Null
Copy-Item $built $output -Force
Compress-Archive `
	-LiteralPath (Join-Path $output 'CenturionLauncher.exe') `
	-DestinationPath (Join-Path $output 'centurionlauncher-legacy.zip') `
	-CompressionLevel Optimal `
	-Force

$label = if ($OldClient) { 'old client' } else { "Mados $version" }
Write-Host "Created $output\centurionlauncher-legacy.zip ($label, Electron $legacyElectron)"
