# One-time preparation of the GigaAM recognition environment.
# Creates .venv, installs the CPU wheels and downloads the model (~464 MB).
$ErrorActionPreference = 'Stop'
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$venv = Join-Path $dir '.venv'
$python = Join-Path $venv 'Scripts\python.exe'

if (-not (Test-Path $python)) {
    Write-Host "Creating virtual environment in $venv ..."
    $launcher = Get-Command py -ErrorAction SilentlyContinue
    if ($launcher) {
        & py -3 -m venv $venv
    } else {
        & python -m venv $venv
    }
}

Write-Host "Installing dependencies ..."
& $python -m pip install --upgrade pip --quiet
& $python -m pip install --quiet torch==2.15.0+cpu torchaudio==2.11.1+cpu `
    --index-url https://download.pytorch.org/whl/cpu
& $python -m pip install --quiet -r (Join-Path $dir 'requirements.txt') `
    --extra-index-url https://download.pytorch.org/whl/cpu

Write-Host "Downloading the GigaAM-v4 model (about 464 MB, cached in ~/.cache/gigaam) ..."
& $python -c "import gigaam; gigaam.load_model('v4_rnnt', streaming=True, future_context_ms=320); print('model ready')"

Write-Host ""
Write-Host "Done. Start the server with start-asr.ps1, or restart DeepSeek Harness:"
Write-Host "the plugin starts it automatically."
