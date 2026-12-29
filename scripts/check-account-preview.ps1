# Called by the local integration test with a loopback server and synthetic inputs.
param([Parameter(Mandatory=$true)][string]$Origin,[string]$PreviewExe=(Join-Path $PSScriptRoot '..\.local\build\Dev.exe'))
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
[Console]::InputEncoding=[Text.UTF8Encoding]::new($false)
$env:COCLON_ACCOUNT_PREVIEW=$Origin
$exe=(Resolve-Path -LiteralPath $PreviewExe).Path
$assembly=[Reflection.Assembly]::LoadFrom($exe)
$bundle=$assembly.GetType('Coclon.Bundle',$true)
$type=$assembly.GetType('Coclon.AccountDecision',$true)
if ($type.GetMethod('Preview').Invoke($null,$null)) {throw 'Preview in live mode'}
$bundle.GetField('Isolated').SetValue($null,$true)
$account=$type.GetMethod('Preview').Invoke($null,$null)
if(!$account){throw 'Local fixture address required'}
$ct=[Threading.CancellationToken]::None
function Send-Result($Value){[Console]::WriteLine((ConvertTo-Json -InputObject $Value -Compress -Depth 9))}
function Connect-Preview {
  if($account.Connected){throw 'Account still connected'}
  $url=$account.Begin().GetAwaiter().GetResult()
  if ($account.Claim($ct).GetAwaiter().GetResult()){throw 'Connected before approval'}
  Send-Result @{url=$url}
  if([Console]::ReadLine() -ne 'approved'){throw 'Login not completed'}
  if(!$account.Claim($ct).GetAwaiter().GetResult()){throw 'Grant not approved'}
  Send-Result @{remaining=$account.Remaining}
}
try{
  Connect-Preview
  while($line=[Console]::ReadLine()){
    if($line -eq 'disconnect'){break}
    if($line -eq 'status'){
      $ok=$true
      try{$null=$account.Status($ct).GetAwaiter().GetResult()}catch{$ok=$false}
      Send-Result @{ok=$ok;connected=$account.Connected;remaining=$account.Remaining;summary=$account.Summary}
      continue
    }
    if($line -eq 'reconnect'){
      Connect-Preview
      continue
    }
    $job=ConvertFrom-Json -InputObject $line
    try{
      $decision=$account.Decide($job.body,$job.id,$ct).GetAwaiter().GetResult()
      Send-Result @{decision=$decision;remaining=$account.Remaining}
    }catch{
      Send-Result @{unavailable=$true;remaining=$account.Remaining}
    }
  }
} finally {
  $account.Disconnect().GetAwaiter().GetResult()|Out-Null
}
Send-Result @{disconnected=$true}
