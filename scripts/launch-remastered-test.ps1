param([Parameter(Mandatory=$true)][string] $ClientDirectory)

$ErrorActionPreference = 'Stop'
$checkout = Split-Path -Parent $PSScriptRoot
$env:CENTURION_REMASTERED_CLIENT = (Resolve-Path -LiteralPath $ClientDirectory).ProviderPath
$electron = Join-Path $checkout 'node_modules\electron\dist\electron.exe'
Start-Process -FilePath $electron -ArgumentList ('"' + $checkout + '"') -WorkingDirectory $checkout
