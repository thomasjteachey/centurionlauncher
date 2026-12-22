param(
    [string] $ClientDirectory,
    [string] $InstallExecutable
)

$ErrorActionPreference = 'Stop'
$checkout = Split-Path -Parent $PSScriptRoot
$defaultClient = Join-Path $checkout '..\..\clients\centurion-remastered-test'

if ($InstallExecutable) {
    if (-not $ClientDirectory) {
        # The launcher prefers its saved client directory to the shortcut's fallback.
        $profilePath = Join-Path $env:APPDATA 'Centurion Remastered Test\settings.json'
        if (Test-Path -LiteralPath $profilePath -PathType Leaf) {
            $ClientDirectory = (Get-Content -Raw -LiteralPath $profilePath | ConvertFrom-Json).clientDir
        }
    }

    if (-not $ClientDirectory) { $ClientDirectory = $defaultClient }
    $client = (Resolve-Path -LiteralPath $ClientDirectory).ProviderPath
    $target = Join-Path $client 'WowClient64.exe'
    $prepare = Join-Path $client 'Launch-Azeroth-Remastered.ps1'
    $modelSync = Join-Path $client 'CenturionOptions\Sync-ModelProfile.ps1'
    if (!(Test-Path -LiteralPath $target -PathType Leaf) -or
        !(Test-Path -LiteralPath $modelSync -PathType Leaf) -or
        !(Test-Path -LiteralPath $prepare -PathType Leaf) -or
        (Get-Content -LiteralPath $prepare -Raw) -notmatch '\[switch\]\s*\$PrepareOnly\b') {
        throw "The launcher cannot use the client in $client."
    }

    $source = (Resolve-Path -LiteralPath $InstallExecutable).ProviderPath
    $sourceHash = (Get-FileHash -LiteralPath $source).Hash
    if ($sourceHash -eq (Get-FileHash -LiteralPath $target).Hash) {
        Write-Output "Already installed in $target"
        return
    }

    $staged = "$target.installing-$([guid]::NewGuid().ToString('N'))"
    try {
        Copy-Item -LiteralPath $source -Destination $staged
        if ((Get-FileHash -LiteralPath $staged).Hash -ne $sourceHash) {
            throw 'The copied executable failed verification.'
        }
        [IO.File]::Replace($staged, $target, "$target.previous", $false)
        Write-Output "Installed $target"
    } finally {
        if (Test-Path -LiteralPath $staged) { Remove-Item -LiteralPath $staged }
    }
    return
}

if (-not $ClientDirectory) { $ClientDirectory = $defaultClient }
$env:CENTURION_REMASTERED_CLIENT = (Resolve-Path -LiteralPath $ClientDirectory).ProviderPath
$electron = Join-Path $checkout 'node_modules\electron\dist\electron.exe'
Start-Process -FilePath $electron -ArgumentList ('"' + $checkout + '"') -WorkingDirectory $checkout
