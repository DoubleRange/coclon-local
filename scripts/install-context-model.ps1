#requires -Version 7.4
# Optional offline sentence embeddings for authorized queries. Windows x64.
# https://huggingface.co/sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2
# Apache-2.0. This script downloads model files and binaries, never library data.
[CmdletBinding()]
param([string]$Python='python.exe',
      [string]$Base=(Join-Path $env:LOCALAPPDATA 'COCLON Local\ContextModel'))
$ErrorActionPreference='Stop'
$pythonPath=(Get-Command -Name $Python -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
& $pythonPath -I -B -c "import sys,platform; sys.exit(0 if sys.version_info[:2] in ((3,11),(3,12)) and platform.machine().lower()=='amd64' else 1)"
if($LASTEXITCODE){throw 'Use Python 3.11 or 3.12 on Windows x64. Specify the executable with -Python.'}
$Base=[IO.Path]::GetFullPath($Base,$PWD.Path)
New-Item -ItemType Directory -Path $Base -Force | Out-Null
$origin='https://huggingface.co/sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2/resolve/e8f8c211226b894fcb81acc59f3b34ba3efd5f42'
$assets=[ordered]@{
  'tokenizer.json'='2c3387be76557bd40970cec13153b3bbf80407865484b209e655e5e4729076b8'
  'onnx/model_quint8_avx2.onnx'='98a01d88b7de996cdea58c32ca71208c09968d143798814b2ea09d3439dc334f'
}
foreach($path in $assets.Keys){
    $target=Join-Path $Base ([IO.Path]::GetFileName($path))
    if(Test-Path -LiteralPath $target){
        if((Get-FileHash -LiteralPath $target).Hash -eq $assets[$path]){continue}
        throw "Existing file has unexpected digest. Check $target before reinstalling."
    }
    $temp=Join-Path $Base ([Guid]::NewGuid().ToString('N')+'.partial')
    try {
        Write-Output "Downloading $path"
        $ProgressPreference='SilentlyContinue'
        Invoke-WebRequest -Uri "$origin/$path" -OutFile $temp -MaximumRetryCount 2
        if((Get-FileHash -LiteralPath $temp).Hash -ne $assets[$path]){throw "Unexpected SHA-256 for $path"}
        Move-Item -LiteralPath $temp -Destination $target
    } finally {
        if(Test-Path -LiteralPath $temp){Remove-Item -LiteralPath $temp}
    }
}
$venv=Join-Path $Base 'venv'
$exe=Join-Path $venv 'Scripts\python.exe'
if(!(Test-Path -LiteralPath $exe)){
    & $pythonPath -I -B -m venv $venv
    if($LASTEXITCODE){throw 'Could not create the context model environment.'}
}
# Inference-only packages. Do not install training, hub or download clients.
$wheels=@'
numpy==1.26.4 --hash=sha256:cd25bcecc4974d09257ffcd1f098ee778f7834c3ad767fe5db785be9a4aa9cb2 --hash=sha256:08beddf13648eb95f8d867350f6a018a4be2e5ad54c8d8caed89ebca558b2818
onnxruntime==1.20.1 --hash=sha256:8508887eb1c5f9537a4071768723ec7c30c28eb2518a00d0adcd32c89dea3221 --hash=sha256:19c2d843eb074f385e8bbb753a40df780511061a63f9def1b216bf53860223fb
tokenizers==0.21.4 --hash=sha256:475d807a5c3eb72c59ad9b5fcdb254f6e17f53dfcbb9903233b0dfa9c943b597
packaging==24.2 --hash=sha256:09abb1bccd265c01f4a3aa3f7a7db064b36514d2cba19a2f694fe6150451a759
flatbuffers==25.2.10 --hash=sha256:ebba5f4d5ea615af3f7fd70fc310636fbb2bbd1f566ac0a23d98dd412de50051
protobuf==5.29.6 --hash=sha256:7e6ad413275be172f67fdee0f43484b6de5a904cc1c3ea9804cb6fe2ff366eda
'@
$requirements=Join-Path $Base ([Guid]::NewGuid().ToString('N')+'.txt')
try {
    [IO.File]::WriteAllText($requirements,$wheels,[Text.Encoding]::ASCII)
    & $exe -I -B -m pip --isolated install --disable-pip-version-check --no-cache-dir --only-binary=:all: --no-deps --require-hashes -r $requirements
    if($LASTEXITCODE){throw 'Context model dependencies were not installed.'}
} finally {
    if(Test-Path -LiteralPath $requirements){Remove-Item -LiteralPath $requirements}
}
& $exe -I -B -c "import sys,onnxruntime as ort; from tokenizers import Tokenizer; Tokenizer.from_file(sys.argv[1]); ort.InferenceSession(sys.argv[2], providers=['CPUExecutionProvider'])" (Join-Path $Base 'tokenizer.json') (Join-Path $Base 'model_quint8_avx2.onnx')
if($LASTEXITCODE){throw 'The offline model could not be loaded.'}
Write-Output 'Context model installed. Restart your Agent to load it.'
