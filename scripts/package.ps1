#requires -Version 7.4
# Explicit allow-list only. Never include the source tree, user data or test profiles.
[CmdletBinding()]
param()
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
$base=Split-Path -Parent $PSScriptRoot
$release=Join-Path $base 'release'
$exe=Join-Path $release '可可龙.exe'
$target=Join-Path $release 'coclon-local-1.13.0-windows-x64.zip'
$evidence=Join-Path $base '.local\check\verified.json'
if(!(Test-Path -LiteralPath $evidence)) {throw 'Please verify this build before packaging.'}
$score=Get-Content -Raw -LiteralPath $evidence | ConvertFrom-Json
if(!$score.pass -or $score.releaseSha256 -ne (Get-FileHash -LiteralPath $exe).Hash){throw 'Please verify this build before packaging.'}
$utf=[Text.UTF8Encoding]::new($true)
$license='COCLON Local 1.13.0   /   Third-party notices' + [Environment]::NewLine
foreach($dep in 'node','diff','lucide','smol-toml','yaml','jsonc-parser'){
    $notice=[IO.File]::ReadAllText((Join-Path $base "vendor\$dep\LICENSE"))
    $license += ([Environment]::NewLine+'== '+$dep+' =='+[Environment]::NewLine+[Environment]::NewLine+$notice+[Environment]::NewLine)
}
[IO.File]::WriteAllText((Join-Path $release '第三方许可.txt'),$license,$utf)
$guide=[IO.File]::ReadAllText((Join-Path $base 'docs\使用说明.txt'))
[IO.File]::WriteAllText((Join-Path $release '使用说明.txt'),($guide -replace '\r?\n',([Environment]::NewLine)),$utf)
Copy-Item -LiteralPath (Join-Path $base 'LICENSE') -Destination (Join-Path $release 'LICENSE')
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'install-ranker.ps1') -Destination $release
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'install-context-model.ps1') -Destination $release
$files=@('可可龙.exe','使用说明.txt','第三方许可.txt','LICENSE','install-ranker.ps1','install-context-model.ps1')
$hashes=foreach($name in $files){
    (Get-FileHash -LiteralPath (Join-Path $release $name)).Hash.ToLowerInvariant()+'  '+$name
}
[IO.File]::WriteAllLines((Join-Path $release 'SHA256SUMS.txt'),[string[]]$hashes,[Text.UTF8Encoding]::new($false))
$contents=$files+@('SHA256SUMS.txt')
$stage=Join-Path $base ('.local\build\pack-'+[Guid]::NewGuid().ToString('N')+'.zip')
$zip=[IO.Compression.ZipFile]::Open($stage,[IO.Compression.ZipArchiveMode]::Create,[Text.Encoding]::UTF8)
try{
    foreach($name in $contents){
        [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip,(Join-Path $release $name),$name,[IO.Compression.CompressionLevel]::Optimal) | Out-Null
    }
}finally{$zip.Dispose()}
$archive=[IO.Compression.ZipFile]::OpenRead($stage)
try {
    if($archive.Entries.Count -ne $contents.Count){throw 'Unexpected file count'}
    foreach($part in $archive.Entries){
        if($part.FullName -notin $contents){throw 'Unexpected ZIP member'}
        $stream=$part.Open()
        try{$hash=(Get-FileHash -InputStream $stream -Algorithm SHA256).Hash}finally{$stream.Dispose()}
        if($hash -ne (Get-FileHash -LiteralPath (Join-Path $release $part.FullName)).Hash){throw 'ZIP member mismatch'}
        Write-Output "OK $($part.FullName) $($part.Length)"
    }
}finally{$archive.Dispose()}
Move-Item -LiteralPath $stage -Destination $target -Force
[IO.File]::WriteAllText(($target+'.sha256'),(Get-FileHash -LiteralPath $target).Hash.ToLowerInvariant()+'  '+[IO.Path]::GetFileName($target)+[Environment]::NewLine,[Text.UTF8Encoding]::new($false))
Get-Item -LiteralPath $target | Select-Object FullName,Length
