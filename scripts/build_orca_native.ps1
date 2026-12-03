param([int]$Jobs = 6)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$orcaSource = Join-Path $projectRoot '.vendor\OrcaSlicer'
$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
if (-not (Test-Path -LiteralPath $vswhere)) { throw 'Visual Studio C++ Build Tools are required.' }
$vsPath = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (-not $vsPath) { throw 'Install the Visual Studio Desktop development with C++ workload.' }
$cmakeBin = Join-Path $vsPath 'Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin'
$env:PATH = $cmakeBin + ';' + $env:PATH
Push-Location -LiteralPath $orcaSource
try {
    & .\build_win.bat -d -s -i --vs 2022 --jobs $Jobs --no-gettext
    if ($LASTEXITCODE -ne 0) { throw "Native Orca build failed: $LASTEXITCODE" }
    Write-Output 'ORCA_NATIVE_BUILD_VERIFIED'
} finally { Pop-Location }
