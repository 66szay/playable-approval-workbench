#requires -Version 5.1
param(
    [Parameter(Mandatory=$true)][string]$Project,
    [Parameter(Mandatory=$true)][string]$ProjectId,
    [Parameter(Mandatory=$true)][string]$CacheRoot,
    [ValidateSet('prepare','build','status','import','verify','qa','web-mobile')][string]$Action='prepare',
    [string]$Parent, [string]$Title, [switch]$Offline, [switch]$Isolated
)
$ErrorActionPreference='Stop'
$root=$PSScriptRoot
$env:V2_COCOS_CACHE=Join-Path $CacheRoot 'engine'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$OutputEncoding=[Console]::OutputEncoding
. (Join-Path $root 'env-setup.ps1')
Write-Host '[Cocos] Checking Python, Node.js, npm, Playwright and WebGL 2...'
$runtime=Initialize-CocosEnvironment -HomeDir $CacheRoot -Isolated:$Isolated -Offline:$Offline
Write-Host ('[Cocos] Environment ready. Installed: '+ ($runtime.Downloads -join ', '))
function Invoke-ProjectTool([string]$FileName, [string[]]$Options) {
    $output = & $runtime.Python -I -B -X utf8 (Join-Path $root $FileName) @Options
    if ($LASTEXITCODE -ne 0) { throw ('Cocos command failed: ' + ($output -join ' ')) }
    return ($output -join [Environment]::NewLine)
}
$flags = @()
if ($Offline) { $flags += '--offline' }
if ($Action -in 'prepare','build') {
    Write-Host '[Cocos] Checking pinned Cocos 3.8.8 and TypeScript. The first download can take several minutes...'
    $binding=Invoke-ProjectTool 'workbench.py' (@($Project, $ProjectId) + $flags)
    if ($Action -eq 'prepare') { Write-Output $binding; return }
    if (!$Parent -or !$Title -or $Parent -ne ($binding|ConvertFrom-Json).parent) {
        throw 'Pass the parent version from status and a title describing the current changes.'
    }
    Write-Host '[Cocos] Importing assets and building Web Mobile and index.html...'
    $null=Invoke-ProjectTool 'run.py' @('creator-import',$Project)
    $built=Invoke-ProjectTool 'run.py' (@('build',$Project,'--entry','index.html','--parent',$Parent,'--title',$Title) + $flags)
    $null=Invoke-ProjectTool 'run.py' @('verify',$Project,'--entry','index.html')
    $null=Invoke-ProjectTool 'run.py' @('cocos-qa',$Project)
    Write-Output $built
} else {
    $operation = switch($Action){ 'qa' {'cocos-qa'} 'import' {'creator-import'} default {$Action} }
    Invoke-ProjectTool 'run.py' @($operation,$Project)
}
