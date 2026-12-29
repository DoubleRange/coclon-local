[CmdletBinding()]
param([switch]$Dev, [switch]$Check)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$framework = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319'
$csc = Join-Path $framework 'csc.exe'
$build = Join-Path $project '.local\build'
New-Item -ItemType Directory -Path $build -Force | Out-Null
Push-Location $project
try {
  $node = (Get-Command node.exe).Source
  if ((& $node -p 'process.version') -ne 'v22.13.0') { throw 'This build uses the included Node.js 22.13.0 license. Update the license and runtime together.' }
  if (-not $Dev -and (Get-FileHash -LiteralPath $node).Hash -ne '364DBC8442F8D5C04FD4226BCFCF8E60D3268627EB1D7BE214A91BB7D74CDBB9') { throw 'Unexpected runtime binary.' }
  $ico = Join-Path $build 'coclon.ico'
  $maker = Join-Path $build 'MakeIcon.exe'
  & $csc /nologo /utf8output /codepage:65001 /target:exe /r:System.Drawing.dll "/out:$maker" 'scripts\MakeIcon.cs'
  if ($LASTEXITCODE -ne 0) {throw 'Icon tool failed to compile'}
  & $maker $ico
  if ($LASTEXITCODE -ne 0) {throw 'Icon tool failed'}
  $options = @('/nologo','/utf8output','/codepage:65001','/target:winexe','/platform:x64','/optimize+',
    "/win32icon:$ico",'/win32manifest:desktop\app.manifest',
    "/resource:$ico,logo",'/resource:desktop\Theme.xaml,theme','/resource:vendor\lucide\desktop.json,icons')
  foreach ($assembly in 'System','System.Core','System.Xml','System.Net.Http','System.Xaml','System.Drawing','System.Windows.Forms','System.Web.Extensions','System.IO.Compression','System.IO.Compression.FileSystem','System.Security') {
    $options += "/reference:$assembly.dll"
  }
  foreach ($assembly in 'PresentationCore','PresentationFramework','WindowsBase') {
    $options += "/reference:$framework\WPF\$assembly.dll"
  }
  if ($Dev) {
    $options += '/define:DEV'
  } else {
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $bundle = Join-Path $build 'payload.zip'
    $manifest = Join-Path $build 'files.txt'
    $files = [ordered]@{'node.exe'=$node}
    foreach ($path in @('bin/desktop.mjs','bin/adapter.mjs','lib/library.mjs','lib/classify.mjs','lib/store.mjs','lib/skill-discovery.mjs',
        'lib/mcp.mjs','lib/stdio.mjs','lib/connection-config.mjs','lib/recognition.mjs','lib/semantic.mjs','lib/decisions.mjs','lib/documents.mjs','lib/recent.mjs','vendor/node/LICENSE','vendor/lucide/LICENSE',
        'lib/client-setup.mjs','lib/clients.mjs','lib/detect.mjs','lib/routing.mjs','lib/json-setup.mjs','lib/dsh.mjs','lib/hermes.mjs',
        'integrations/hermes/__init__.py','integrations/dsh/observer.mjs',
        'vendor/yaml/index.cjs','vendor/yaml/LICENSE','vendor/jsonc-parser/index.cjs','vendor/jsonc-parser/LICENSE',
        'lib/backup.mjs','lib/ranking.mjs','lib/rank.py','vendor/smol-toml/index.cjs','vendor/smol-toml/LICENSE',
        'lib/task-context.mjs','lib/context-resolver.mjs','lib/context-model.mjs','lib/context_model.py',
        'vendor/diff/LICENSE','vendor/diff/index.mjs','ui/compare.mjs')) {
      $files[$path] = Join-Path $project $path
    }
    $hashes = foreach ($name in $files.Keys) {
      (Get-FileHash -LiteralPath $files[$name]).Hash.ToLowerInvariant() + ' ' + $name
    }
    $content = ($hashes -join [char]10)
    if (!(Test-Path -LiteralPath $bundle) -or !(Test-Path -LiteralPath $manifest) -or
        [IO.File]::ReadAllText($manifest) -cne $content) {
      $stream = [IO.File]::Open($bundle,[IO.FileMode]::Create)
      try {
        $archive = [IO.Compression.ZipArchive]::new($stream,[IO.Compression.ZipArchiveMode]::Create)
        try {
          foreach ($name in $files.Keys) {
            [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive,$files[$name],$name,[IO.Compression.CompressionLevel]::Optimal) | Out-Null
          }
        } finally { $archive.Dispose() }
      } finally { $stream.Dispose() }
      [IO.File]::WriteAllText($manifest,$content,[Text.UTF8Encoding]::new($false))
    }
    $options += @("/resource:$bundle,payload","/resource:$manifest,manifest")
  }
  $sources = @((Get-ChildItem -LiteralPath 'desktop' -File -Filter '*.cs').FullName)
  if ($Check) {
    $options += '/define:CHECK'
    $sources += @((Get-ChildItem -LiteralPath 'test\desktop' -File -Filter '*.cs').FullName)
    $out = Join-Path $build 'Check.exe'
  } elseif ($Dev) {
    $out = Join-Path $build 'Dev.exe'
  } else {
    New-Item -ItemType Directory -Path 'release' -Force | Out-Null
    $out = Join-Path $project 'release\可可龙.exe'
  }
  $options += "/out:$out"
  & $csc @options @sources
  if ($LASTEXITCODE -ne 0) { throw 'Desktop build failed' }
  Get-Item -LiteralPath $out | Select-Object FullName,Length
} finally {
  Pop-Location
}
