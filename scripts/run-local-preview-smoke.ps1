[CmdletBinding()]
param(
    [string]$RepoRoot,
    [string]$PolicyPath,
    [ValidateRange(30, 900)][int]$StartupTimeoutSeconds = 600,
    [ValidateRange(8, 600)][int]$RequestTimeoutSeconds = 180
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Net.Http

if ([string]::IsNullOrWhiteSpace($RepoRoot)) {
    $RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
}
$RepoRoot = (Resolve-Path -LiteralPath $RepoRoot).Path
$runningOnWindows = $PSVersionTable.PSEdition -eq "Desktop" -or $env:OS -eq "Windows_NT"
if ([string]::IsNullOrWhiteSpace($PolicyPath)) {
    $PolicyPath = Join-Path $RepoRoot "public-safety-policy.json"
}
$policy = Get-Content -LiteralPath $PolicyPath -Raw | ConvertFrom-Json

function Get-FreeTcpPort {
    $listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, 0)
    try {
        $listener.Start()
        return ([System.Net.IPEndPoint]$listener.LocalEndpoint).Port
    }
    finally {
        $listener.Stop()
    }
}

function Stop-PreviewProcessTree {
    param([Parameter(Mandatory = $true)][int]$RootProcessId)

    if ($runningOnWindows) {
        $processes = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue)
        $pending = [System.Collections.Generic.Queue[int]]::new()
        $descendants = [System.Collections.Generic.List[int]]::new()
        $pending.Enqueue($RootProcessId)
        while ($pending.Count -gt 0) {
            $parentId = $pending.Dequeue()
            foreach ($child in @($processes | Where-Object { [int]$_.ParentProcessId -eq $parentId })) {
                $childId = [int]$child.ProcessId
                $descendants.Add($childId) | Out-Null
                $pending.Enqueue($childId)
            }
        }
        foreach ($processId in @($descendants)) {
            Stop-Process -Id $processId -Force -ErrorAction SilentlyContinue
        }
    }
    Stop-Process -Id $RootProcessId -Force -ErrorAction SilentlyContinue
}

function Get-HttpResponse {
    param(
        [Parameter(Mandatory = $true)][uri]$Uri
    )

    # Windows PowerShell's Invoke-WebRequest can lose the preview's HTTP 404
    # response. HttpClient preserves it without treating transport failure as
    # evidence that a forbidden route is absent.
    $handler = [System.Net.Http.HttpClientHandler]::new()
    $handler.AllowAutoRedirect = $false
    $client = [System.Net.Http.HttpClient]::new($handler)
    # Cold Mint SSR includes the complete navigation; allow the first render.
    $client.Timeout = [TimeSpan]::FromSeconds($RequestTimeoutSeconds)
    $response = $null
    try {
        $response = $client.GetAsync($Uri).GetAwaiter().GetResult()
        return [pscustomobject]@{
            StatusCode = [int]$response.StatusCode
            Content = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult()
        }
    }
    finally {
        if ($null -ne $response) { $response.Dispose() }
        $client.Dispose()
    }
}

$port = Get-FreeTcpPort
$baseUrl = "http://127.0.0.1:$port"
$node = (Get-Command "node" -ErrorAction Stop).Source
$mintCli = Join-Path $RepoRoot "scripts/mint-local.mjs"
if (-not (Test-Path -LiteralPath $mintCli -PathType Leaf)) {
    throw "Locked Mint CLI is missing; run mise run ci:bootstrap"
}
$stdoutLog = Join-Path ([System.IO.Path]::GetTempPath()) ("mint-preview-stdout-" + [guid]::NewGuid().ToString("N") + ".log")
$stderrLog = Join-Path ([System.IO.Path]::GetTempPath()) ("mint-preview-stderr-" + [guid]::NewGuid().ToString("N") + ".log")
$process = $null

try {
    $startParameters = @{
        FilePath = $node
        ArgumentList = @("`"$mintCli`"", "dev", "--port", [string]$port)
        WorkingDirectory = $RepoRoot
        RedirectStandardOutput = $stdoutLog
        RedirectStandardError = $stderrLog
        PassThru = $true
    }
    if ($runningOnWindows) {
        $startParameters.WindowStyle = "Hidden"
    }
    $process = Start-Process @startParameters
    Write-Host "mint_preview_pid: $($process.Id)"
    Write-Host "mint_preview_url: $baseUrl"

    $deadline = (Get-Date).AddSeconds($StartupTimeoutSeconds)
    $ready = $false
    do {
        if ($process.HasExited) {
            break
        }
        try {
            $response = Get-HttpResponse -Uri ([uri]($baseUrl + "/"))
            if ([int]$response.StatusCode -eq 200) {
                $ready = $true
                break
            }
        }
        catch {
            # The preview is still starting.
        }
        Start-Sleep -Seconds 2
        $process.Refresh()
    } while ((Get-Date) -lt $deadline)

    if (-not $ready) {
        $stdout = if (Test-Path -LiteralPath $stdoutLog) { (Get-Content -LiteralPath $stdoutLog -Tail 60) -join "`n" } else { "" }
        $stderr = if (Test-Path -LiteralPath $stderrLog) { (Get-Content -LiteralPath $stderrLog -Tail 60) -join "`n" } else { "" }
        throw "Mint preview did not become ready within $StartupTimeoutSeconds seconds.`nstdout:`n$stdout`nstderr:`n$stderr"
    }

    foreach ($path in @($policy.localSmokePaths)) {
        $uri = [uri]($baseUrl + [string]$path)
        $response = Get-HttpResponse -Uri $uri
        if ([int]$response.StatusCode -ne 200 -or [string]$response.Content -notmatch "<html") {
            throw "Local preview smoke failed for $uri`: status=$($response.StatusCode), html=$([string]$response.Content -match '<html')"
        }
        Write-Host "local_public_route_ok: $uri"
    }

    foreach ($path in @($policy.remoteForbiddenPaths)) {
        $uri = [uri]($baseUrl + [string]$path)
        $response = Get-HttpResponse -Uri $uri
        if ([int]$response.StatusCode -notin @(404, 410)) {
            throw "Local preview exposes forbidden route $uri with status $($response.StatusCode)"
        }
        Write-Host "local_forbidden_route_absent: $uri ($($response.StatusCode))"
    }

    Write-Host "local_http_smoke: PASS"
}
finally {
    if ($null -ne $process) {
        Stop-PreviewProcessTree -RootProcessId $process.Id
        Wait-Process -Id $process.Id -Timeout 5 -ErrorAction SilentlyContinue
    }
    foreach ($log in @($stdoutLog, $stderrLog)) {
        for ($attempt = 1; $attempt -le 10 -and (Test-Path -LiteralPath $log); $attempt++) {
            try {
                Remove-Item -LiteralPath $log -Force -ErrorAction Stop
            }
            catch [System.IO.IOException] {
                if ($attempt -eq 10) {
                    Write-Warning "Could not remove temporary Mint preview log after 10 attempts: $log"
                    break
                }
                Start-Sleep -Milliseconds 200
            }
        }
    }
}
