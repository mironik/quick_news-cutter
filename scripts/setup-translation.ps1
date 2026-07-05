param(
    [string]$Model = "translategemma:4b"
)

$ErrorActionPreference = "Stop"

function Resolve-Ollama {
    $command = Get-Command ollama -ErrorAction SilentlyContinue
    if ($command) {
        return $command.Source
    }
    $candidates = @(
        (Join-Path $env:LOCALAPPDATA "Programs\Ollama\ollama.exe"),
        (Join-Path $env:ProgramFiles "Ollama\ollama.exe")
    )
    return $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
}

$ollama = Resolve-Ollama
if (-not $ollama) {
    $winget = Get-Command winget -ErrorAction SilentlyContinue
    if (-not $winget) {
        throw "Ollama nije pronađen, a winget nije dostupan za automatsku instalaciju."
    }
    Write-Host "Instaliram Ollama..."
    & $winget.Source install --id Ollama.Ollama --exact --silent `
        --accept-package-agreements --accept-source-agreements
    if ($LASTEXITCODE -ne 0) {
        throw "Instalacija Ollama nije uspjela (exit $LASTEXITCODE)."
    }
    $ollama = Resolve-Ollama
}
if (-not $ollama) {
    throw "ollama.exe nije pronađen nakon instalacije."
}

$api = "http://127.0.0.1:11434/api/tags"
try {
    Invoke-RestMethod -Uri $api -TimeoutSec 2 | Out-Null
} catch {
    $outLog = Join-Path $env:TEMP "qnc-ollama-serve.out.log"
    $errLog = Join-Path $env:TEMP "qnc-ollama-serve.err.log"
    Write-Host "Pokrećem lokalni Ollama servis..."
    Start-Process -FilePath $ollama -ArgumentList "serve" -WindowStyle Hidden `
        -RedirectStandardOutput $outLog -RedirectStandardError $errLog | Out-Null
    $ready = $false
    for ($attempt = 0; $attempt -lt 30; $attempt++) {
        Start-Sleep -Seconds 1
        try {
            Invoke-RestMethod -Uri $api -TimeoutSec 2 | Out-Null
            $ready = $true
            break
        } catch {
        }
    }
    if (-not $ready) {
        throw "Ollama servis se nije pokrenuo. Provjeri $errLog."
    }
}

Write-Host "Preuzimam lokalni prevoditeljski model '$Model'..."
& $ollama pull $Model
if ($LASTEXITCODE -ne 0) {
    throw "Preuzimanje modela '$Model' nije uspjelo (exit $LASTEXITCODE)."
}

$models = (& $ollama list) -join "`n"
if ($models -notmatch [regex]::Escape(($Model -split ":")[0])) {
    throw "Model '$Model' nije pronađen nakon preuzimanja."
}

Write-Host ""
Write-Host "QNC lokalni prijevod je spreman."
Write-Host "CLI:   $ollama"
Write-Host "Model: $Model"
Write-Host "Ponovno pokreni QNC host."
