#requires -Version 5.1
# Dot-source this file from a trusted bootstrap. The cache must be outside the game directory.
function Initialize-CocosEnvironment {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory=$true)][string]$HomeDir,
        [switch]$Offline,
        [switch]$Isolated
    )
    $ErrorActionPreference = 'Stop'
    $ProgressPreference = 'SilentlyContinue'
    if ([Environment]::OSVersion.Platform -ne 'Win32NT' -or ![Environment]::Is64BitOperatingSystem) {
        throw 'Cocos environment setup requires Windows x64.'
    }
    if ($HomeDir -notmatch '^[a-zA-Z]:[\\/]' -or $HomeDir.Contains(';')) {
        throw 'Use an absolute, local cache directory without semicolons.'
    }
    $tools = Join-Path ([IO.Path]::GetFullPath($HomeDir)) 'tools'
    [void][IO.Directory]::CreateDirectory($tools)
    if (([IO.File]::GetAttributes($tools) -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
        throw 'The Cocos tools cache may not be a link.'
    }
    $env:PYTHONUTF8 = '1'
    $env:PYTHONDONTWRITEBYTECODE = '1'
    $env:PYTHONNOUSERSITE = '1'
    $env:PYTHONPATH = $null
    $env:PYTHONHOME = $null
    $env:PLAYWRIGHT_NODEJS_PATH = $null
    $env:NODE_PATH = $null
    $env:NODE_OPTIONS = $null
    $env:npm_config_cache = Join-Path $tools 'npm-cache'
    $env:npm_config_update_notifier = 'false'
    $env:npm_config_userconfig = Join-Path $tools 'npmrc'
    if (!(Test-Path -LiteralPath $env:npm_config_userconfig)) {
        [IO.File]::WriteAllText($env:npm_config_userconfig, '')
    }
    if ($Offline) { $env:npm_config_offline = 'true' } else { $env:npm_config_offline = $null }
    $curl = Join-Path $env:SystemRoot 'System32\curl.exe'
    $utf8 = New-Object System.Text.UTF8Encoding($false)
    $downloads = New-Object 'System.Collections.Generic.List[string]'
    Add-Type -AssemblyName System.IO.Compression.FileSystem

    function Get-CocosFileDigest([string]$File) {
        if ([IO.File]::Exists($File)) {
            if (([IO.File]::GetAttributes($File) -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw "Unexpected file link: $File" }
            return (Get-FileHash -Algorithm SHA256 -LiteralPath $File).Hash.ToLowerInvariant()
        }
        return ''
    }

    function Get-CocosArchive([string]$Label, [string]$Uri, [string]$Digest) {
        $path = Join-Path $tools ($Digest + '.zip')
        if ((Get-CocosFileDigest $path) -eq $Digest) { return $path }
        if ($Offline) { throw "Offline: missing or damaged $Label. Retry once with Internet access." }
        Write-Verbose "Downloading $Label"
        $download = Join-Path $tools ([guid]::NewGuid().ToString('N') + '.part')
        try {
            if ([IO.File]::Exists($curl)) {
                & $curl -q --fail --silent --show-error --location --proto '=https' --proto-redir '=https' --connect-timeout 30 --max-time 480 --retry 2 --output $download $Uri
                if ($LASTEXITCODE -ne 0) { throw "Download failed for $Label (curl $LASTEXITCODE)." }
            } else {
                [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
                Invoke-WebRequest -UseBasicParsing -Uri $Uri -OutFile $download -TimeoutSec 480
            }
            if ((Get-CocosFileDigest $download) -ne $Digest) { throw "SHA256 mismatch for $Label." }
            if ([IO.File]::Exists($path)) {
                [IO.File]::Replace($download, $path, ($path + ".bad-" + [guid]::NewGuid().ToString("N")))
            } else {
                [IO.File]::Move($download, $path)
            }
            $downloads.Add($Label)
            return $path
        } finally {
            if ([IO.File]::Exists($download)) { [IO.File]::Delete($download) }
        }
    }

    function Install-CocosTools([string]$Name, [array]$Archives, [string[]]$Files) {
        $destination = Join-Path $tools $Name
        if ([IO.Directory]::Exists($destination) -and (([IO.File]::GetAttributes($destination) -band [IO.FileAttributes]::ReparsePoint) -ne 0)) {
            throw "Installation folder is a link: $destination"
        }
        $record = Join-Path $destination 'installation.sha256'
        if ([IO.File]::Exists($record)) {
            $current = @($Files | ForEach-Object { Get-CocosFileDigest (Join-Path $destination $_) })
            if (($current -notcontains '') -and (($current -join ' ') -ceq [IO.File]::ReadAllText($record))) {
                return $destination
            }
        }
        $archivesReady = @($Archives | ForEach-Object { Get-CocosArchive $_.Label $_.Uri $_.Digest })
        $staging = Join-Path $tools ('new-' + [guid]::NewGuid().ToString('N'))
        [void][IO.Directory]::CreateDirectory($staging)
        foreach ($zip in $archivesReady) { [IO.Compression.ZipFile]::ExtractToDirectory($zip, $staging) }
        $checks = @($Files | ForEach-Object { Get-CocosFileDigest (Join-Path $staging $_) })
        if ($checks -contains '') { throw "Incomplete installation of $Name." }
        [IO.File]::WriteAllText((Join-Path $staging 'installation.sha256'), ($checks -join ' '), $utf8)
        if ([IO.Directory]::Exists($destination)) {
            [IO.Directory]::Move($destination, (Join-Path $tools ('damaged-' + [guid]::NewGuid().ToString('N'))))
        }
        [IO.Directory]::Move($staging, $destination)
        return $destination
    }

    function Test-CocosPython([string]$Path) {
        try {
            if (![IO.File]::Exists($Path) -or $Path -like '*\WindowsApps\*') { return $false }
            & $Path -B -X utf8 -I -c "import sys,playwright.sync_api,importlib.metadata as m; assert sys.version_info >= (3,11) and (1,50) <= tuple(map(int,m.version('playwright').split('.')[:2])) < (2,0)" 2>$null
            return ($LASTEXITCODE -eq 0)
        } catch { return $false }
    }

    function Test-CocosNode([string]$Path) {
        try {
            if (![IO.File]::Exists($Path)) { return $false }
            $npm = Join-Path (Split-Path $Path -Parent) 'npm.cmd'
            if (![IO.File]::Exists($npm)) { return $false }
            $nodeVersion = & $Path --version 2>$null
            if ($LASTEXITCODE -ne 0 -or $nodeVersion -ne 'v24.15.0') { return $false }
            $npmVersion = & $npm --version 2>$null
            return ($LASTEXITCODE -eq 0 -and $npmVersion -eq '11.12.1')
        } catch { return $false }
    }

    function Test-CocosBrowser([string]$PythonPath,[string]$BrowserPath) {
        try {
            if (![IO.File]::Exists($BrowserPath)) { return $false }
            $probe = @'
from playwright.sync_api import sync_playwright
import sys
with sync_playwright() as api:
    b = api.chromium.launch(headless=True, executable_path=sys.argv[1], args=['--enable-unsafe-swiftshader','--disable-background-networking'], timeout=18000)
    try:
        page = b.new_page()
        assert page.evaluate('Boolean(document.createElement(\x22canvas\x22).getContext(\x22webgl2\x22))')
    finally:
        b.close()
'@
            & $PythonPath -B -X utf8 -I -c $probe $BrowserPath 2>$null
            return ($LASTEXITCODE -eq 0)
        } catch { return $false }
    }

    $pythonPath = $null
    $nodePath = $null
    $browserPath = $null
    $lock = $null
    $lockFile = Join-Path $tools 'setup.lock'
    $timeout = [DateTime]::UtcNow.AddMinutes(20)
    Push-Location -LiteralPath $env:SystemRoot
    try {
        while (!$lock) {
            try { $lock = [IO.File]::Open($lockFile, 'OpenOrCreate', 'ReadWrite', 'None') }
            catch [IO.IOException] {
                if ([DateTime]::UtcNow -ge $timeout) { throw 'Timed out waiting for environment setup.' }
                Start-Sleep -Milliseconds 500
            }
        }
        if (!$Isolated) {
            foreach ($exe in @(Get-Command python.exe -CommandType Application -All -ErrorAction SilentlyContinue)) {
                if (Test-CocosPython $exe.Source) { $pythonPath = $exe.Source; break }
            }
            foreach ($exe in @(Get-Command node.exe -CommandType Application -All -ErrorAction SilentlyContinue)) {
                if (Test-CocosNode $exe.Source) { $nodePath = $exe.Source; break }
            }
        }
        if (!$pythonPath) {
            $release = Install-CocosTools 'python-3.13.13-pw-1.66.1' @(
                @{ Label='Python 3.13.13'; Uri='https://www.python.org/ftp/python/3.13.13/python-3.13.13-embed-amd64.zip'; Digest='8766a8775746235e23cf5aee5027ab1060bb981d93110577adcf3508aa0cbd55' }
                @{ Label='Playwright 1.66.1'; Uri='https://files.pythonhosted.org/packages/87/ce/8e0ad92509795caa7114e1111afeb4b50ed78d3fbf7481b83c38044663a3/playwright-1.66.1-py3-none-win_amd64.whl'; Digest='da81808829484d9986f571d8cf85781d12e9d747e44a77c2bc2abd5ae13e31db' }
                @{ Label='greenlet 3.5.6'; Uri='https://files.pythonhosted.org/packages/86/da/b7669b09586365654083a62bd0724cf06cb74bd5085a15cdd161271f992f/greenlet-3.5.6-cp313-cp313-win_amd64.whl'; Digest='5b602b4201b965a8354d74e232364a66ff243dd142e350d035f46169bb36e13d' }
            ) @('python.exe','python313.dll','python313.zip','python313._pth','playwright/driver/node.exe','playwright/driver/package/cli.js','greenlet/_greenlet.cp313-win_amd64.pyd')
            $pythonPath = Join-Path $release 'python.exe'
            if (!(Test-CocosPython $pythonPath)) { throw 'Private Python + Playwright failed to start.' }
        }
        if (!$nodePath) {
            $folder = 'node-v24.15.0-win-x64'
            $release = Install-CocosTools 'node-24.15.0' @(
                @{ Label='Node 24.15.0 + npm 11.12.1'; Uri='https://nodejs.org/dist/v24.15.0/node-v24.15.0-win-x64.zip'; Digest='cc5149eabd53779ce1e7bdc5401643622d0c7e6800ade18928a767e940bb0e62' }
            ) @("$folder/node.exe","$folder/npm.cmd","$folder/node_modules/npm/bin/npm-cli.js")
            $nodePath = Join-Path $release "$folder/node.exe"
            if (!(Test-CocosNode $nodePath)) { throw 'Private Node + npm failed to start.' }
        }
        if (!$Isolated) {
            $browsers = foreach ($path in @($env:ProgramFiles, ${env:ProgramFiles(x86)}, $env:LOCALAPPDATA)) {
                if ($path) {
                    Join-Path $path 'Google/Chrome/Application/chrome.exe'
                    Join-Path $path 'Microsoft/Edge/Application/msedge.exe'
                }
            }
            foreach ($candidate in $browsers) {
                if (Test-CocosBrowser $pythonPath $candidate) { $browserPath = $candidate; break }
            }
        }
        if (!$browserPath) {
            $folder = 'chrome-headless-shell-win64'
            $release = Install-CocosTools 'chrome-159.0.8154.112' @(
                @{ Label='Chrome for Testing 159.0.8154.112'; Uri='https://storage.googleapis.com/chrome-for-testing-public/159.0.8154.112/win64/chrome-headless-shell-win64.zip'; Digest='7ad3b156ffc0c19e6cb6ecb2767c00b4d97496425d1792688e1a98bed58e8ccd' }
            ) @("$folder/chrome-headless-shell.exe","$folder/libGLESv2.dll","$folder/icudtl.dat")
            $browserPath = Join-Path $release "$folder/chrome-headless-shell.exe"
            if (!(Test-CocosBrowser $pythonPath $browserPath)) { throw 'Private Chromium failed the WebGL 2 startup check.' }
        }
        $env:V2_CHROMIUM = $browserPath
        $paths = @((Split-Path $nodePath -Parent), (Split-Path $pythonPath -Parent))
        $env:Path = ($paths + @($env:Path.Split(';') | Where-Object { $_ -and $paths -notcontains $_ })) -join ';'
        return [pscustomobject]@{
            Python=$pythonPath; Node=$nodePath; Npm=(Join-Path $paths[0] 'npm.cmd')
            Browser=$browserPath; Downloads=$downloads.ToArray(); Isolated=[bool]$Isolated
        }
    } finally {
        if ($lock) { $lock.Dispose() }
        Pop-Location
    }
}
