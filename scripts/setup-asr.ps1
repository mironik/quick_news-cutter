param(
    [ValidateSet("tiny", "base", "small", "medium", "large-v3", "large-v3-q5_0", "large-v3-turbo", "large-v3-turbo-q5_0")]
    [string]$Model = "small"
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$ToolsDir = Join-Path $Root "tools\whisper"
$ModelsDir = Join-Path $Root "models"
$TempDir = Join-Path ([System.IO.Path]::GetTempPath()) ("qnc-whisper-" + [guid]::NewGuid().ToString("N"))
$ZipPath = Join-Path $TempDir "whisper.zip"
$ExtractDir = Join-Path $TempDir "extract"

function Get-Sha256([string]$Path) {
    $stream = [System.IO.File]::OpenRead($Path)
    try {
        $sha = [System.Security.Cryptography.SHA256]::Create()
        try {
            return ([System.BitConverter]::ToString($sha.ComputeHash($stream))).Replace("-", "").ToLowerInvariant()
        } finally {
            $sha.Dispose()
        }
    } finally {
        $stream.Dispose()
    }
}

New-Item -ItemType Directory -Force -Path $ToolsDir, $ModelsDir, $ExtractDir | Out-Null

try {
    Write-Host "Dohvaćam zadnje službeno whisper.cpp izdanje..."
    $headers = @{ "User-Agent" = "Quick-News-Cutter-ASR-Setup" }
    $release = Invoke-RestMethod `
        -Uri "https://api.github.com/repos/ggml-org/whisper.cpp/releases/latest" `
        -Headers $headers
    $asset = $release.assets | Where-Object { $_.name -eq "whisper-blas-bin-x64.zip" } | Select-Object -First 1
    if (-not $asset) {
        $asset = $release.assets | Where-Object { $_.name -eq "whisper-bin-x64.zip" } | Select-Object -First 1
    }
    if (-not $asset) {
        throw "Windows x64 whisper.cpp paket nije pronađen u izdanju $($release.tag_name)."
    }

    Write-Host "Preuzimam $($asset.name) ($($release.tag_name))..."
    Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $ZipPath -Headers $headers
    if ($asset.digest -and $asset.digest.StartsWith("sha256:")) {
        $expected = $asset.digest.Substring(7).ToLowerInvariant()
        $actual = Get-Sha256 $ZipPath
        if ($actual -ne $expected) {
            throw "SHA-256 provjera whisper.cpp paketa nije uspjela."
        }
    }
    Expand-Archive -LiteralPath $ZipPath -DestinationPath $ExtractDir -Force
    $cli = Get-ChildItem -Path $ExtractDir -Filter "whisper-cli.exe" -Recurse | Select-Object -First 1
    if (-not $cli) {
        throw "whisper-cli.exe nije pronađen u preuzetom paketu."
    }
    Copy-Item -Path (Join-Path $cli.Directory.FullName "*") -Destination $ToolsDir -Recurse -Force

    $modelPath = Join-Path $ModelsDir ("ggml-" + $Model + ".bin")
    if (-not (Test-Path $modelPath)) {
        $modelUrl = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-$Model.bin"
        Write-Host "Preuzimam multilingual model '$Model'..."
        if (Get-Command Start-BitsTransfer -ErrorAction SilentlyContinue) {
            Start-BitsTransfer -Source $modelUrl -Destination $modelPath
        } else {
            Invoke-WebRequest -Uri $modelUrl -OutFile $modelPath
        }
    } else {
        Write-Host "Model već postoji: $modelPath"
    }

    $vadPath = Join-Path $ModelsDir "ggml-silero-v6.2.0.bin"
    if (-not (Test-Path $vadPath)) {
        $vadUrl = "https://huggingface.co/ggml-org/whisper-vad/resolve/main/ggml-silero-v6.2.0.bin"
        Write-Host "Preuzimam Silero VAD model..."
        if (Get-Command Start-BitsTransfer -ErrorAction SilentlyContinue) {
            Start-BitsTransfer -Source $vadUrl -Destination $vadPath
        } else {
            Invoke-WebRequest -Uri $vadUrl -OutFile $vadPath
        }
    } else {
        Write-Host "VAD model već postoji: $vadPath"
    }

    $installedCli = Join-Path $ToolsDir "whisper-cli.exe"
    if (-not (Test-Path $installedCli)) {
        throw "Instalacija whisper-cli nije dovršena."
    }
    $checkOut = Join-Path $TempDir "whisper-check.out"
    $checkErr = Join-Path $TempDir "whisper-check.err"
    $check = Start-Process -FilePath $installedCli -ArgumentList "--help" -Wait -PassThru `
        -WindowStyle Hidden -RedirectStandardOutput $checkOut -RedirectStandardError $checkErr
    if ($check.ExitCode -ne 0) {
        throw "whisper-cli provjera nije uspjela (exit $($check.ExitCode))."
    }

    Write-Host ""
    Write-Host "QNC ASR runtime je instaliran."
    Write-Host "CLI:   $installedCli"
    Write-Host "Model: $modelPath"
    Write-Host "VAD:   $vadPath"
    Write-Host "Ponovno pokreni QNC host; dodatne env varijable nisu potrebne."
} finally {
    Remove-Item -LiteralPath $TempDir -Recurse -Force -ErrorAction SilentlyContinue
}
