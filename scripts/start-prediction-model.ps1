param(
  [Parameter(Mandatory=$true)][string]$ModelRoot
)
$ErrorActionPreference = 'Stop'
$server = (Resolve-Path -LiteralPath (Join-Path $ModelRoot 'bin/llama-server.exe')).Path
$model = (Resolve-Path -LiteralPath (Join-Path $ModelRoot 'gemma4/gemma-4-E4B-it-Q4_0.gguf')).Path
$projector = (Resolve-Path -LiteralPath (Join-Path $ModelRoot 'gemma4/mmproj-gemma-4-E4B-it-Q8_0.gguf')).Path
& $server --host 127.0.0.1 --port 18644 -m $model --mmproj $projector -a gemma-4-E4B-it -c 4096 -np 1 -ngl 99
exit $LASTEXITCODE
