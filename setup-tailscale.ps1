[CmdletBinding()]
param(
    [ValidateRange(1, 65535)][int]$Port = 8787,
    [ValidateRange(1, 65535)][int]$HttpsPort = 8443,
    [string]$TimeZone = 'Asia/Tokyo',
    [string]$Origin = 'https://shedarshian.github.io',
    [string]$Python,
    [switch]$InitializeOnly,
    [switch]$Share = $true,
    [switch]$Stop
)

$ErrorActionPreference = 'Stop'
$localDir = Join-Path $PSScriptRoot '.planner-local'
$configPath = Join-Path $localDir 'server.json'
$serverPath = Join-Path $PSScriptRoot 'server.py'
$processPath = Join-Path $localDir 'server.pid'

function Get-ServerProcess {
    if (!(Test-Path -LiteralPath $processPath)) { return }
    $processId = [int](Get-Content -LiteralPath $processPath -Raw)
    if ($processId -le 0) { return }
    $process = Get-CimInstance Win32_Process -Filter "ProcessId = $processId"
    if (!$process.CommandLine -or !$process.CommandLine.Contains($serverPath) -or $process.CommandLine -notlike '*--database*') { return }
    $child = Get-CimInstance Win32_Process -Filter "ParentProcessId = $processId" | Where-Object {
        $_.CommandLine -and $_.CommandLine.Contains($serverPath) -and $_.CommandLine -like '*--database*'
    } | Select-Object -First 1
    if ($child) { return $child }
    $process
}

function Get-AccessKey([string]$Name) {
    $path = Join-Path $localDir $Name
    if (!(Test-Path -LiteralPath $path)) {
        $random = [Security.Cryptography.RandomNumberGenerator]::Create()
        try {
            $bytes = New-Object byte[] 32
            $random.GetBytes($bytes)
            [IO.File]::WriteAllText($path, [Convert]::ToBase64String($bytes))
        } finally { $random.Dispose() }
    }
    $value = (Get-Content -LiteralPath $path -Raw).Trim()
    if ($value.Length -lt 24) { throw "$Name must contain an access key of at least 24 characters." }
    return $value
}

function Get-ServeStatus([string]$Cli) {
    $output = & $Cli serve status --json
    if ($LASTEXITCODE -ne 0) { throw 'Could not read Tailscale Serve status. Run from an Administrator PowerShell.' }
    return (($output -join "`n") | ConvertFrom-Json)
}

function Start-TailnetShare([string]$LocalAddress) {
    $cli = (Get-Command tailscale -CommandType Application).Source
    $existing = Get-ServeStatus $cli
    $sites = @($existing.Web.PSObject.Properties | Where-Object { $_.Name -like "*:$HttpsPort" })
    $funnels = @($existing.AllowFunnel.PSObject.Properties | Where-Object { $_.Name -like "*:$HttpsPort" -and $_.Value })
    if ($funnels.Count) { throw "TCP $HttpsPort has a Funnel entry. Choose an unused HTTPS port." }

    if ($sites.Count -or "$HttpsPort" -in $existing.TCP.PSObject.Properties.Name) {
        if ($sites.Count -ne 1 -or $sites[0].Value.Handlers.'/'.Proxy -ne $LocalAddress) {
            throw "TCP $HttpsPort already has a Tailscale mapping. Choose another -HttpsPort."
        }
    } else {
        & $cli serve --bg "--https=$HttpsPort" $LocalAddress
        if ($LASTEXITCODE -ne 0) { throw 'Tailscale Serve could not be enabled. Check HTTPS Certificates and your tailnet permissions.' }
        $current = Get-ServeStatus $cli
        $sites = @($current.Web.PSObject.Properties | Where-Object { $_.Name -like "*:$HttpsPort" -and $_.Value.Handlers.'/'.Proxy -eq $LocalAddress })
        if (!$sites.Count) { throw 'Serve has not been enabled. Complete the Tailscale HTTPS activation, then run again.' }
    }

    $address = 'https://' + $sites[0].Name + '/'
    [IO.File]::WriteAllText((Join-Path $localDir 'tailnet-url.txt'), $address)
    Write-Host "Tailnet address: $address"
}

if (($InitializeOnly -and $Stop) -or ($PSBoundParameters['Share'] -and ($InitializeOnly -or $Stop))) {
    throw 'Use one of -InitializeOnly, -Share or -Stop.'
}
if ($Stop -and !(Test-Path -LiteralPath $localDir)) { return }
[void][IO.Directory]::CreateDirectory($localDir)
$lock = [IO.File]::Open((Join-Path $localDir 'setup.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
try {
    $running = Get-ServerProcess
    if ($Stop) {
        if ($running) { Stop-Process -Id $running.ProcessId -ErrorAction Stop }
        if (Test-Path -LiteralPath $processPath) { Remove-Item -LiteralPath $processPath }
        return
    }

    if (Test-Path -LiteralPath $configPath) {
        $config = Get-Content -LiteralPath $configPath -Raw | ConvertFrom-Json
        if (!$PSBoundParameters.ContainsKey('Port')) { $Port = [int]$config.port }
        if (!$PSBoundParameters.ContainsKey('HttpsPort')) { $HttpsPort = [int]$config.httpsPort }
        if (!$PSBoundParameters.ContainsKey('Origin')) { $Origin = [string]$config.origin }
        if (!$PSBoundParameters.ContainsKey('TimeZone')) { $TimeZone = [string]$config.timeZone }
    }
    $site = [uri]$Origin
    if (!$site.IsAbsoluteUri -or $site.Scheme -notin 'http','https' -or $site.UserInfo -or
        $site.AbsolutePath -ne '/' -or $site.Query -or $site.Fragment) { throw 'Origin must be an HTTP or HTTPS origin without a path.' }
    $Origin = $site.GetLeftPart('Authority')
    if ($running -and ($Port -ne $config.port -or $TimeZone -ne $config.timeZone -or $Origin -ne $config.origin)) {
        throw 'Stop the running planner with -Stop before changing its port, origin or time zone.'
    }

    $accessKey = Get-AccessKey 'access.key'
    $remindersKey = Get-AccessKey 'reminders.key'
    @{port=$Port; httpsPort=$HttpsPort; timeZone=$TimeZone; origin=$Origin} | ConvertTo-Json | Set-Content -LiteralPath $configPath -Encoding UTF8
    Write-Host "Access key file: $(Join-Path $localDir 'access.key')"
    if ($InitializeOnly) { return }

    $address = "http://127.0.0.1:$Port"
    $headers = @{Authorization = "Bearer $accessKey"}
    if (!$running) {
        $localPython = Join-Path $localDir 'venv\Scripts\python.exe'
        if (!(Test-Path -LiteralPath $localPython)) {
            if (!$Python) {
                $launcher = Get-Command py -CommandType Application -ErrorAction SilentlyContinue
                if ($launcher) { $Python = & $launcher.Source -3 -c 'import sys; print(sys.executable)' }
                else { $Python = (Get-Command python -CommandType Application).Source }
            }
            & $Python -m venv (Join-Path $localDir 'venv')
            if ($LASTEXITCODE -ne 0) { throw 'Could not create the local Python environment.' }
        }
        Push-Location $PSScriptRoot
        try {
            & $localPython -c 'import sys; from zoneinfo import available_timezones; sys.exit(sys.argv[1] not in available_timezones())' $TimeZone
            if ($LASTEXITCODE -ne 0) {
                & $localPython -m pip --disable-pip-version-check install tzdata
                if ($LASTEXITCODE -ne 0) { throw 'Could not install Python time-zone data in the local environment.' }
            }
        } finally { Pop-Location }

        $database = Join-Path $localDir 'planner.sqlite3'
        $legacy = Join-Path $PSScriptRoot 'personal-planner.sqlite3'
        if (!(Test-Path -LiteralPath $database) -and (Test-Path -LiteralPath $legacy)) { $database = $legacy }
        $oldAccess = $env:PLANNER_ACCESS_TOKEN
        $oldReminder = $env:PLANNER_REMINDERS_TOKEN
        try {
            $env:PLANNER_ACCESS_TOKEN = $accessKey
            $env:PLANNER_REMINDERS_TOKEN = $remindersKey
            $server = Start-Process -FilePath $localPython -WorkingDirectory $PSScriptRoot -WindowStyle Hidden -PassThru `
                -ArgumentList @('-u', ('"{0}"' -f $serverPath), '--port', $Port, '--database', ('"{0}"' -f $database), '--timezone', ('"{0}"' -f $TimeZone), '--origin', $Origin) `
                -RedirectStandardOutput (Join-Path $localDir 'server.log') -RedirectStandardError (Join-Path $localDir 'errors.log')
            [IO.File]::WriteAllText($processPath, [string]$server.Id)
        } finally {
            $env:PLANNER_ACCESS_TOKEN = $oldAccess
            $env:PLANNER_REMINDERS_TOKEN = $oldReminder
        }
    }

    $ready = $false
    for ($attempt = 0; $attempt -lt 25 -and !$ready; $attempt++) {
        try {
            $result = Invoke-RestMethod "$address/api/archives" -Headers $headers -TimeoutSec 2
            $ready = $null -ne $result.archives
        } catch {
            if ($server -and $server.HasExited) { break }
            Start-Sleep -Milliseconds 200
        }
    }
    if (!$ready) { throw "Planner did not start at $address. Check .planner-local\errors.log and whether the port is in use." }
    $listenerProcess = Get-ServerProcess
    if ($listenerProcess) { [IO.File]::WriteAllText($processPath, [string]$listenerProcess.ProcessId) }
    Write-Host "Local address: $address/"
    if ($Share) { Start-TailnetShare $address }
} finally { $lock.Dispose() }
