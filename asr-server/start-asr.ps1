# Start the GigaAM recognition server by hand.
# The DSH plugin starts it automatically; use this when the plugin is disabled
# or when you want to see the log.
$ErrorActionPreference = 'Stop'
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$python = Join-Path $dir '.venv\Scripts\python.exe'
if (-not (Test-Path $python)) {
    throw "Python environment missing: $python. Recreate it with: python -m venv .venv"
}
$env:PYTHONIOENCODING = 'utf-8'
Write-Host "Starting GigaAM ASR server from $dir ..."
& $python (Join-Path $dir 'server.py')
