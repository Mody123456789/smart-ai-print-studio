# Run through upload_to_github.bat. Tokens are not written into the project.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$ProjectRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location -LiteralPath $ProjectRoot
$env:GH_HOST = 'github.com'

function Invoke-Tool {
    param(
        [Parameter(Mandatory = $true)][string]$Name,
        [Parameter(Mandatory = $true)][string[]]$Arguments,
        [int[]]$AllowedExitCodes = @(0),
        [switch]$Capture
    )
    # Native stderr may be progress output. Use the exit code on PS 5.1 and 7.
    $PreviousPreference = $ErrorActionPreference
    $OutputLines = @()
    try {
        $ErrorActionPreference = 'Continue'
        if ($Capture) { $OutputLines = @(& $Name @Arguments 2>$null) }
        else { & $Name @Arguments | Out-Host }
        $Code = $LASTEXITCODE
    }
    finally { $ErrorActionPreference = $PreviousPreference }
    if ($AllowedExitCodes -notcontains $Code) {
        throw "$Name $($Arguments[0]) failed (exit $Code). Fix the error above, then run this file again."
    }
    return [pscustomobject]@{ ExitCode = $Code; Text = ($OutputLines -join [char]10).Trim() }
}

function Ensure-Command {
    param([string]$Name, [string]$WingetId, [string]$InstallLabel)
    if (Get-Command $Name -ErrorAction SilentlyContinue) { return }
    if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
        throw "$InstallLabel is required. Install $WingetId, then run this file again."
    }
    Write-Host "Installing $InstallLabel..." -ForegroundColor Cyan
    Invoke-Tool winget @('install', '--id', $WingetId, '--exact', '--source', 'winget',
        '--accept-source-agreements', '--accept-package-agreements') | Out-Null
    $MachinePath = [Environment]::GetEnvironmentVariable('Path', 'Machine')
    $UserPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    $env:Path = @($env:Path, $MachinePath, $UserPath) -join ';'
    if (-not (Get-Command $Name -ErrorAction SilentlyContinue)) {
        throw "$InstallLabel was installed. Close this window and run the script again."
    }
}

try {
    Ensure-Command git 'Git.Git' 'Git for Windows'
    Ensure-Command gh 'GitHub.cli' 'GitHub CLI'
    Ensure-Command git-lfs 'GitHub.GitLFS' 'Git LFS'
    if (-not (Test-Path -LiteralPath (Join-Path $ProjectRoot '.git'))) {
        Invoke-Tool git @('init', '--initial-branch=main') | Out-Null
    }
    $GitRoot = (Invoke-Tool git @('rev-parse', '--show-toplevel') -Capture).Text
    if ([IO.Path]::GetFullPath($GitRoot) -ne [IO.Path]::GetFullPath($ProjectRoot)) {
        throw 'The Git repository root must be this project folder.'
    }
    $Branch = (Invoke-Tool git @('symbolic-ref', '--quiet', '--short', 'HEAD') -Capture).Text
    if (-not $Branch) { throw 'Check out a branch before uploading.' }
    $Conflicts = (Invoke-Tool git @('diff', '--name-only', '--diff-filter=U') -Capture).Text
    if ($Conflicts) { throw 'Resolve the existing Git merge conflicts before uploading.' }
    Invoke-Tool git @('lfs', 'install', '--local') | Out-Null

    $Auth = Invoke-Tool gh @('auth', 'status', '--hostname', 'github.com') -AllowedExitCodes @(0, 1) -Capture
    if ($Auth.ExitCode -ne 0) {
        Write-Host 'Sign in using the browser and the one-time code shown below.' -ForegroundColor Cyan
        Invoke-Tool gh @('auth', 'login', '--hostname', 'github.com', '--git-protocol', 'https', '--web') | Out-Null
    }
    Invoke-Tool gh @('auth', 'setup-git', '--hostname', 'github.com') | Out-Null
    $UserJson = (Invoke-Tool gh @('api', '--hostname', 'github.com', 'user') -Capture).Text
    $User = $UserJson | ConvertFrom-Json
    if (-not $User.login -or -not $User.id) { throw 'Could not read the signed-in GitHub account.' }
    Write-Host "Signed in as: $($User.login)" -ForegroundColor Cyan
    # Keep an existing Git identity; otherwise configure a noreply email locally.
    $GitName = Invoke-Tool git @('config', '--get', 'user.name') -AllowedExitCodes @(0, 1) -Capture
    if (-not $GitName.Text) {
        Invoke-Tool git @('config', '--local', 'user.name', [string]$User.login) | Out-Null
    }
    $GitEmail = Invoke-Tool git @('config', '--get', 'user.email') -AllowedExitCodes @(0, 1) -Capture
    if (-not $GitEmail.Text) {
        Invoke-Tool git @('config', '--local', 'user.email', "$($User.id)+$($User.login)@users.noreply.github.com") | Out-Null
    }

    $Origin = Invoke-Tool git @('config', '--get', 'remote.origin.url') -AllowedExitCodes @(0, 1) -Capture
    $CreateRepository = $false
    $AddOrigin = $false
    if ($Origin.Text) {
        $PushUrls = (Invoke-Tool git @('remote', 'get-url', '--push', '--all', 'origin') -Capture).Text -split [char]10
        if ($PushUrls.Count -ne 1) { throw 'Origin has multiple push destinations. Choose one before uploading.' }
        $PushUrl = $PushUrls[0].Trim()
        if ($PushUrl -notmatch '^(?:https://github\.com/|git@github\.com:|ssh://git@github\.com/)([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+?)(?:\.git)?/?$') {
            throw 'Origin must point to a repository on github.com.'
        }
        $RepoFullName = $Matches[1]
        $RepoInfo = (Invoke-Tool gh @('repo', 'view', "https://github.com/$RepoFullName", '--json', 'nameWithOwner,isPrivate,url') -Capture).Text | ConvertFrom-Json
    }
    else {
        $RepoName = ([string](Read-Host 'GitHub repository name [smart-ai-print-studio]')).Trim()
        if (-not $RepoName) { $RepoName = 'smart-ai-print-studio' }
        if ($RepoName -notmatch '^[A-Za-z0-9_.-]{1,100}$' -or $RepoName -in @('.', '..')) {
            throw 'Use a repository name of 1-100 letters, numbers, dots, underscores, or hyphens.'
        }
        $Visibility = ([string](Read-Host 'Visibility: [P]rivate or p[U]blic (Enter = private)')).Trim().ToLowerInvariant()
        if ($Visibility -notin @('', 'p', 'private', 'u', 'public')) { throw 'Choose P for private or U for public.' }
        $IsPrivate = $Visibility -notin @('u', 'public')
        $RepoFullName = "$($User.login)/$RepoName"
        $Lookup = Invoke-Tool gh @('repo', 'view', "https://github.com/$RepoFullName", '--json', 'nameWithOwner,isPrivate,url') -AllowedExitCodes @(0, 1) -Capture
        if ($Lookup.ExitCode -eq 0) {
            $RepoInfo = $Lookup.Text | ConvertFrom-Json
            if ([bool]$RepoInfo.isPrivate -ne $IsPrivate) {
                throw 'An existing repository has different visibility. Choose another name or the matching visibility.'
            }
            $AddOrigin = $true
        }
        else {
            $CreateRepository = $true
            $RepoInfo = [pscustomobject]@{ url = "https://github.com/$RepoFullName"; isPrivate = $IsPrivate }
        }
    }
    if (-not $RepoInfo.url -or $null -eq $RepoInfo.isPrivate) { throw 'Could not verify the destination repository.' }
    $VisibilityLabel = if ($RepoInfo.isPrivate) { 'PRIVATE' } else { 'PUBLIC' }
    Write-Host "Destination: $($RepoInfo.url) ($VisibilityLabel)" -ForegroundColor Yellow
    Write-Host 'Including source, docs, tests, and the ONNX model through Git LFS.'
    Write-Host 'Excluding local print jobs, caches, build output, and bundled Orca binaries.'

    Invoke-Tool git @('add', '--all') | Out-Null
    $IgnoredTracked = (Invoke-Tool git @('ls-files', '--cached', '--ignored', '--exclude-standard') -Capture).Text
    if ($IgnoredTracked) {
        throw 'Ignored files are already tracked. Remove them from the Git index (git rm --cached) before uploading; keep the local files.'
    }
    $PathsText = (Invoke-Tool git @('-c', 'core.quotepath=false', 'ls-files', '--cached') -Capture).Text
    $Paths = @($PathsText -split [char]10 | Where-Object { $_ })
    foreach ($RelativePath in $Paths) {
        $File = Get-Item -LiteralPath (Join-Path $ProjectRoot $RelativePath) -ErrorAction SilentlyContinue
        if ($File -and $File.Length -gt 100MB) {
            $BlobSize = [long](Invoke-Tool git @('cat-file', '-s', ":$RelativePath") -Capture).Text
            if ($BlobSize -gt 100MB) {
                throw "File exceeds the regular Git limit: $RelativePath. Add it to Git LFS or .gitignore before retrying."
            }
        }
    }
    Write-Host "Files included: $($Paths.Count)" -ForegroundColor Cyan
    $Changes = Invoke-Tool git @('diff', '--cached', '--quiet') -AllowedExitCodes @(0, 1) -Capture
    if ($Changes.ExitCode -eq 1) {
        Invoke-Tool git @('commit', '-m', 'Update Smart AI Print Studio project') | Out-Null
    }
    # A clean retry still pushes a previously created commit.
    $Head = (Invoke-Tool git @('rev-parse', '--verify', 'HEAD') -Capture).Text
    if ($CreateRepository) {
        $VisibilityFlag = if ($RepoInfo.isPrivate) { '--private' } else { '--public' }
        Invoke-Tool gh @('repo', 'create', $RepoFullName, $VisibilityFlag, '--source', $ProjectRoot, '--remote', 'origin') | Out-Null
    }
    elseif ($AddOrigin) {
        Invoke-Tool git @('remote', 'add', 'origin', "$($RepoInfo.url).git") | Out-Null
    }
    Invoke-Tool git @('push', '--set-upstream', 'origin', "HEAD:refs/heads/$Branch") | Out-Null
    $VerifyPushUrl = (Invoke-Tool git @('remote', 'get-url', '--push', 'origin') -Capture).Text
    $RemoteHead = (Invoke-Tool git @('ls-remote', '--exit-code', $VerifyPushUrl, "refs/heads/$Branch") -Capture).Text
    if (($RemoteHead -split '\s+')[0] -ne $Head) { throw 'The remote commit could not be verified. Run this file again.' }
    Write-Host ''
    Write-Host "Upload finished: $($RepoInfo.url)" -ForegroundColor Green
    exit 0
}
catch {
    Write-Host ''
    Write-Host "Upload stopped: $($_.Exception.Message)" -ForegroundColor Red
    Write-Host 'Your local files are still present. Run this file again after fixing the issue.'
    exit 1
}
