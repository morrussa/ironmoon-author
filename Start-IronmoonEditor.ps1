[CmdletBinding()]
param(
    [string]$RuntimePath,
    [string]$Project,
    [string]$GameRoot = (Join-Path $PSScriptRoot 'reference-runtime'),
    [ValidatePattern('^[A-Za-z0-9_-]{1,48}$')][string]$ProfileName = 'profile',
    [switch]$CheckOnly
)

$ErrorActionPreference = 'Stop'
$forkRoot = $PSScriptRoot
$editorPath = Join-Path $forkRoot 'editor'
$profilePath = Join-Path $forkRoot ".ironmoon-local\$ProfileName"
if ($Project) {
    $Project = (Resolve-Path -LiteralPath $Project).Path
    if (-not (Test-Path -LiteralPath (Join-Path $Project 'ironmoon.project.lua')) -and
        -not (Test-Path -LiteralPath (Join-Path $Project 'ironmoon.project.json'))) {
        throw 'Choose an RPG Rebuilder author project containing ironmoon.project.lua.'
    }
}

if (-not $RuntimePath) {
    $RuntimePath = Join-Path $forkRoot 'nwjs-win\nw.exe'
}
if (-not (Test-Path -LiteralPath $RuntimePath -PathType Leaf)) {
    throw 'NW.js is missing. Put a trusted Windows runtime in nwjs-win, or pass -RuntimePath.'
}
if (-not (Test-Path -LiteralPath (Join-Path $editorPath 'node_modules') -PathType Container)) {
    throw 'Editor dependencies are missing. Run npm ci in the editor directory first.'
}

$package = Get-Content -LiteralPath (Join-Path $editorPath 'package.json') -Raw -Encoding UTF8 |
    ConvertFrom-Json
$runtimeFile = (Resolve-Path -LiteralPath $RuntimePath).Path

if ($CheckOnly) {
    [pscustomobject]@{
        Fork = $forkRoot
        Version = $package.version
        Editor = $editorPath
        Runtime = $runtimeFile
        Profile = $profilePath
        Project = $Project
        LaunchesEditor = $false
    } | ConvertTo-Json
    return
}

New-Item -Path $profilePath -ItemType Directory -Force | Out-Null
$editorArguments = @('"' + $editorPath + '"', '"--user-data-dir=' + $profilePath + '"')
$previousProject = $env:IRONMOON_EDITOR_PROJECT
$previousGameRoot = $env:IRONMOON_DEFOLD_ROOT
$previousEditorRoot = $env:IRONMOON_EDITOR_ROOT
try {
    $env:IRONMOON_EDITOR_PROJECT = $Project
    $env:IRONMOON_DEFOLD_ROOT = (Resolve-Path -LiteralPath $GameRoot).Path
    $env:IRONMOON_EDITOR_ROOT = $forkRoot
    $runStamp = Get-Date -Format 'yyyyMMdd-HHmmss-fff'
    # This is the interactive editor, not a background build or diagnostic helper.
    $editorProcess = Start-Process -FilePath $runtimeFile -ArgumentList $editorArguments `
        -WorkingDirectory $editorPath -WindowStyle Normal -PassThru `
        -RedirectStandardOutput (Join-Path $forkRoot ".ironmoon-local\editor-$runStamp-stdout.log") `
        -RedirectStandardError (Join-Path $forkRoot ".ironmoon-local\editor-$runStamp-stderr.log")
} finally {
    $env:IRONMOON_EDITOR_PROJECT = $previousProject
    $env:IRONMOON_DEFOLD_ROOT = $previousGameRoot
    $env:IRONMOON_EDITOR_ROOT = $previousEditorRoot
}
Write-Output "Started RPG Rebuilder (pid $($editorProcess.Id))."
