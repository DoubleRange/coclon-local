#requires -Version 7.4
# Optional, per-user offline ranking. Run while COCLON is closed.
[CmdletBinding()]
param([string]$Python='python.exe')
$ErrorActionPreference='Stop'
$pythonPath=(Get-Command -Name $Python -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
& $pythonPath -I -B -c "import sys,struct; sys.exit(0 if sys.version_info[:2] in ((3,11),(3,12)) and struct.calcsize('P')==8 else 1)"
if($LASTEXITCODE){throw 'Install Python 3.11 or 3.12 x64 and use -Python with its absolute path.'}
$base=Join-Path $env:LOCALAPPDATA 'COCLON Local\Ranker'
New-Item -ItemType Directory -Force -Path $base | Out-Null
$origin='https://huggingface.co/onnx-community/gte-multilingual-reranker-base/resolve/ee64367e35a2db0da46bb6497e13a18f8bd585cb'
$assets=[ordered]@{
    'tokenizer.json'='3ffb37461c391f096759f4a9bbbc329da0f36952f88bab061fcf84940c022e98'
    'onnx/model_int8.onnx'='ccf51dba7f8aa9205753761cfaa68c55f741792501463a3bf25d7e5bcdac7c35'
}
foreach($name in $assets.Keys){
    $target=Join-Path $base ([IO.Path]::GetFileName($name))
    if(Test-Path -LiteralPath $target){
        if((Get-FileHash -LiteralPath $target).Hash -eq $assets[$name]){continue}
        throw "Existing file has unexpected digest. Check $target before reinstalling."
    }
    $tmp=Join-Path $base ([Guid]::NewGuid().ToString('N')+'.partial')
    try{
        Write-Output "Downloading $name"
        $ProgressPreference='SilentlyContinue'
        Invoke-WebRequest -Uri "$origin/$name" -OutFile $tmp -MaximumRetryCount 2
        if((Get-FileHash -LiteralPath $tmp).Hash -ne $assets[$name]){throw "SHA-256 mismatch for $name"}
        Move-Item -LiteralPath $tmp -Destination $target
    }finally{
        if(Test-Path -LiteralPath $tmp){Remove-Item -LiteralPath $tmp}
    }
}
$venv=Join-Path $base 'venv'
$exe=Join-Path $venv 'Scripts\python.exe'
if(!(Test-Path -LiteralPath $exe)){
    & $pythonPath -I -B -m venv $venv
    if($LASTEXITCODE){throw 'Could not create the ranker environment.'}
}
$packages=@('numpy==1.26.4','onnxruntime==1.20.1','tokenizers==0.21.4','packaging==24.2','flatbuffers==25.2.10','protobuf==5.29.6')
& $exe -I -B -c "from importlib.metadata import version; import sys; sys.exit(0 if all(version(x.split('==')[0])==x.split('==')[1] for x in sys.argv[1:]) else 1)" @packages 2>$null
if($LASTEXITCODE){
    & $exe -I -B -m ensurepip
    if($LASTEXITCODE){throw 'pip setup failed.'}
    & $exe -I -B -m pip install --disable-pip-version-check --only-binary=:all: --no-deps @packages
    if($LASTEXITCODE){throw 'Ranker dependency installation failed.'}
}
& $exe -I -B -c "import onnxruntime,tokenizers,numpy"
if($LASTEXITCODE){throw 'Could not load local inference libraries.'}
Write-Output 'Local ranker installed. Restart COCLON to use it.'
