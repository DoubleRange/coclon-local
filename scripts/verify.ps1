#requires -Version 7.4
# No user profile or real Agent connection is needed.
[CmdletBinding()]
param()
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
$project=Split-Path -Parent $PSScriptRoot
$check=Join-Path $project '.local\check'
$priorUtf8=$env:PYTHONUTF8
Push-Location $project
try {
    if(!(Test-Path -LiteralPath 'release\可可龙.exe')){throw 'Build the application with scripts/build.ps1 first.'}
    $codexPath=(Get-Command -Name codex.exe -CommandType Application | Select-Object -First 1).Source
    $env:PYTHONUTF8='1'
    New-Item -ItemType Directory -Path $check -Force | Out-Null
    $receipt=Join-Path $check 'verified.json'
    if(Test-Path -LiteralPath $receipt){Remove-Item -LiteralPath $receipt}
    $priorHash=(Get-FileHash -LiteralPath 'release\可可龙.exe').Hash
    & node --disable-warning=ExperimentalWarning --test 'test/*.test.mjs' 2>&1 | Out-File (Join-Path $check 'node-tests.txt') -Encoding utf8
    if($LASTEXITCODE -ne 0){throw 'Node suite failed. See .local/check/node-tests.txt.'}
    Get-Content (Join-Path $check 'node-tests.txt') -Tail 8
    & node --disable-warning=ExperimentalWarning scripts/check-everyday.mjs | Out-File (Join-Path $check 'everyday.json') -Encoding utf8
    if($LASTEXITCODE -ne 0){throw 'Daily workflow failed. See .local/check/everyday.json.'}
    & node scripts/measure.mjs
    if($LASTEXITCODE -ne 0){throw 'Classification check failed'}
    & node --disable-warning=ExperimentalWarning scripts/score.mjs
    if($LASTEXITCODE -ne 0){throw 'Conversation evaluation failed. See .local/check/experience.json.'}
    & python -B scripts/check-agents.py 2>&1 | Tee-Object (Join-Path $check 'agents.log')
    if($LASTEXITCODE -ne 0){throw 'Desktop SDK failed'}
    & node --disable-warning=ExperimentalWarning scripts/check-codex.mjs $codexPath 2>&1 | Tee-Object (Join-Path $check 'codex.log')
    if($LASTEXITCODE -ne 0){throw 'Discovery failed'}
    & node --disable-warning=ExperimentalWarning scripts/check-codex-local.mjs $codexPath 2>&1 | Tee-Object (Join-Path $check 'codex-local.log')
    if($LASTEXITCODE -ne 0){throw 'Codex local reminder failed'}
    & node --disable-warning=ExperimentalWarning scripts/benchmark.mjs
    if($LASTEXITCODE -ne 0){throw 'Benchmark failed'}
    & ./scripts/check-ui.ps1 -Packed -Timeout 105 | Select-Object -Last 8
    & ./scripts/check-release.ps1 -Handoff -Runs 3 | Tee-Object (Join-Path $check 'release.log')
    & ./scripts/check-release.ps1 -Skills | Tee-Object (Join-Path $check 'release-skills.log')
    & ./scripts/check-release.ps1 -NameReminder | Tee-Object (Join-Path $check 'release-short.log')
    $report=Get-Content -Raw -LiteralPath (Join-Path $check 'release.json') | ConvertFrom-Json
    if($report.sha256 -ne $priorHash -or $priorHash -ne (Get-FileHash -LiteralPath 'release\可可龙.exe').Hash){throw 'The executable changed during verification.'}
    foreach($mode in 'handoff','quick','personal'){
        if(!($report.measurements | Where-Object { $_.mode -eq $mode -and $_.result -eq 'pass' -and $_.stopReturnToReviewMs -gt 0 })){throw "Unverified release scenario: $mode"}
    }
    [ordered]@{pass=$true;releaseSha256=$report.sha256} | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $check 'verified.json') -Encoding utf8
    Write-Output 'Tests passed. Review the isolated captures and logs under .local/check.'
} finally {
    $env:PYTHONUTF8=$priorUtf8
    Pop-Location
}
