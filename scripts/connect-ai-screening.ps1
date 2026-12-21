param(
 [Parameter(Mandatory=$true)][string]$Server,
 [ValidateRange(1,65535)][int]$Port=22,
 [Parameter(Mandatory=$true)][string]$ModelRoot
)
$ErrorActionPreference='Stop'
if ($Server -notmatch '^[a-zA-Z0-9._-]+@[a-zA-Z0-9_.:-]+$' -or $Server.StartsWith('-')) {throw 'Use user@vps-host'}
$exe=(Resolve-Path -LiteralPath (Join-Path $ModelRoot 'bin\llama-server.exe')).Path
$model=(Resolve-Path -LiteralPath (Join-Path $ModelRoot 'gemma4\gemma-4-E4B-it-Q4_0.gguf')).Path
$projector=(Resolve-Path -LiteralPath (Join-Path $ModelRoot 'gemma4\mmproj-gemma-4-E4B-it-Q8_0.gguf')).Path
$log=Join-Path $ModelRoot 'screening-server.log'
function Test-LocalScreeningModel {
 try {
    $result=Invoke-RestMethod -Uri 'http://127.0.0.1:18644/v1/models' -TimeoutSec 4
    return 'gemma-4-E4B-it' -in @($result.data.id)
 } catch {return $false}
}
if (!(Test-LocalScreeningModel)) {
 if (Get-NetTCPConnection -LocalPort 18644 -State Listen -ErrorAction SilentlyContinue) {throw 'Local 18644 already in use. Check the model and its alias.'}
 $argsList=@('--host','127.0.0.1','--port','18644','-m',('"'+$model+'"'),'--mmproj',('"'+$projector+'"'),'-a','gemma-4-E4B-it','-c','4096','-np','1','-ngl','99')
 $proc=Start-Process -FilePath $exe -ArgumentList $argsList -WorkingDirectory (Split-Path $exe) -PassThru -WindowStyle Hidden -RedirectStandardError $log
 Write-Output "Loading local Gemma, PID $($proc.Id). To stop after use: Stop-Process -Id $($proc.Id)"
 for ($i=0; $i -lt 120; $i++) {
    if ($proc.HasExited) {throw "Model stopped. See $log"}
    if (Test-LocalScreeningModel) {break}
    Start-Sleep -Seconds 2
 }
 if (!(Test-LocalScreeningModel)) {throw "Model did not start. See $log"}
}
$base='/opt/shotVideo/backups/ai-screening-link'
$name='s-'+[guid]::NewGuid().ToString('N').Substring(0,16)+'.sock'
$remote="cd $base && test -S $name && ln -sfn $name active.sock && bash verify.sh && exec sleep infinity"
Write-Output 'Gemma is ready. Keep this session open for the duration of your predictions. Press Ctrl+C to disconnect.'
& ssh.exe -T -p $Port -o ExitOnForwardFailure=yes -o ServerAliveInterval=25 -o ServerAliveCountMax=3 -R "$base/${name}:127.0.0.1:18644" $Server $remote
if ($LASTEXITCODE -ne 0) {throw 'SSH session ended. Check the VPS account, SSH forwarding and socket directory, then reconnect.'}
