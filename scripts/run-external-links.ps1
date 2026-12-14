[CmdletBinding()]
param(
    [string]$RepoRoot = (Join-Path $PSScriptRoot ".."),
    [string]$EvidencePath = ".cache/external-links/evidence.json"
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path -LiteralPath $RepoRoot).Path
if (-not [IO.Path]::IsPathRooted($EvidencePath)) {
    $EvidencePath = Join-Path $RepoRoot $EvidencePath
}
$startedAt = [DateTime]::UtcNow.ToString('o')
$results = [System.Collections.Generic.List[object]]::new()
$checks = [System.Collections.Generic.List[object]]::new()
$sourceSha = (& git -C $RepoRoot rev-parse HEAD).Trim()
if ($LASTEXITCODE -ne 0 -or $sourceSha -notmatch '^[0-9a-f]{40}$') {
    throw 'Cannot identify the external-links source SHA'
}

foreach ($script in @('check-stackkits-external-links.ps1', 'check-product-docs-external-links.ps1')) {
    $result = 'PASS'
    try {
        & (Join-Path $PSScriptRoot $script) -RepoRoot $RepoRoot -Results $results
    }
    catch {
        # Run the other check too, but never retry a failed destination or expose
        # exception text (which may contain query credentials or redirect URLs).
        $result = 'FAIL'
        Write-Host "external_links_check_failed: $script"
    }
    $checks.Add([pscustomobject]@{ script = $script; result = $result })
}

$failed = @($results | Where-Object { $_.result -eq 'FAIL' }).Count
$overall = if ($results.Count -eq 0 -or $failed -or @($checks | Where-Object { $_.result -ne 'PASS' }).Count) { 'FAIL' } else { 'PASS' }
$evidence = [ordered]@{
    schema = 'kombify.docs.external-links.v1'
    source_sha = $sourceSha
    started_at = $startedAt
    finished_at = [DateTime]::UtcNow.ToString('o')
    checks = @($checks.ToArray())
    destinations = @($results.ToArray())
    eligible = $results.Count
    failed = $failed
    result = $overall
}
$null = New-Item -ItemType Directory -Force -Path (Split-Path -Parent $EvidencePath)
$evidence | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $EvidencePath -Encoding utf8
Write-Host "external_links_evidence: $EvidencePath"
Write-Host "external_links_result: $overall; eligible=$($results.Count); failed=$failed"
if ($overall -ne 'PASS') { exit 1 }
