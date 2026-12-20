[CmdletBinding()]
param([switch]$Packed,[int]$Timeout=70)
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
Push-Location $root
try{
  & "$PSScriptRoot\build.ps1" -Check -Dev:(!$Packed)
  $path=Join-Path $root '.local\check'
  New-Item -ItemType Directory -Path $path -Force | Out-Null
  $log=Join-Path $path 'ui.log'
  [IO.File]::WriteAllText($log,'')
  $proc=Start-Process -FilePath (Resolve-Path '.local\build\Check.exe').Path -WindowStyle Hidden -PassThru
  $timedOut=!$proc.WaitForExit(1000*$Timeout)
  if ($timedOut) {$proc.Kill()}
  Get-Content -LiteralPath $log
  if ($timedOut -or $proc.ExitCode -ne 0 -or !(Select-String -LiteralPath $log -Pattern 'UI OK' -Quiet)) {throw "QA failed. Exit code $($proc.ExitCode)"}
}finally {Pop-Location}
