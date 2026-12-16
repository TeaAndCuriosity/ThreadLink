param(
  [switch]$IncludeLegacy,
  [switch]$Force
)

$ErrorActionPreference = "Stop"
$ManagerRoot = Split-Path -Parent $PSScriptRoot
$ResourcesDir = Join-Path $ManagerRoot "src-tauri\resources"
$LegacyDepsDir = Join-Path $ManagerRoot "src-tauri\legacy-deps"

if (-not (Test-Path $ResourcesDir)) {
  New-Item -ItemType Directory -Path $ResourcesDir -Force | Out-Null
}

# 1. Fetch yt-dlp.exe
$YtdlpDest = Join-Path $ResourcesDir "yt-dlp.exe"
if ($Force -or -not (Test-Path $YtdlpDest)) {
  Write-Host "Downloading yt-dlp.exe..."
  $ProgressPreference = "SilentlyContinue"
  Invoke-WebRequest -Uri "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe" -OutFile $YtdlpDest -UseBasicParsing
}

# 2. Fetch ffmpeg.exe (gyan.dev essentials zip)
$FfmpegDest = Join-Path $ResourcesDir "ffmpeg.exe"
if ($Force -or -not (Test-Path $FfmpegDest)) {
  Write-Host "Downloading ffmpeg essentials archive..."
  $ProgressPreference = "SilentlyContinue"
  $TmpZip = Join-Path $env:TEMP "threadlink-ffmpeg-essentials.zip"
  $TmpDir = Join-Path $env:TEMP "threadlink-ffmpeg-extract"
  Remove-Item $TmpDir -Recurse -Force -ErrorAction SilentlyContinue
  Invoke-WebRequest -Uri "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip" -OutFile $TmpZip -UseBasicParsing
  Expand-Archive -LiteralPath $TmpZip -DestinationPath $TmpDir -Force
  $FoundFfmpeg = Get-ChildItem -Path $TmpDir -Recurse -Filter "ffmpeg.exe" | Select-Object -First 1
  if (-not $FoundFfmpeg) {
    throw "Could not locate ffmpeg.exe inside downloaded archive."
  }
  Copy-Item $FoundFfmpeg.FullName -Destination $FfmpegDest -Force
  Remove-Item $TmpZip, $TmpDir -Recurse -Force -ErrorAction SilentlyContinue
}

# 3. Optional Legacy Windows (< Windows 10: Windows 7 / 8 / 8.1) Full Offline Dependencies
if ($IncludeLegacy) {
  if (-not (Test-Path $LegacyDepsDir)) {
    New-Item -ItemType Directory -Path $LegacyDepsDir -Force | Out-Null
  }
  $ProgressPreference = "SilentlyContinue"

  $LegacyWvExe = Join-Path $LegacyDepsDir "MicrosoftEdgeWebView2_109_x64.exe"
  if ($Force -or -not (Test-Path $LegacyWvExe)) {
    Write-Host "Fetching Microsoft Edge WebView2 v109.0.1518.140 (Win7/8/8.1 offline installer)..."
    $CdpApi = "https://msedge.api.cdp.microsoft.com/api/v1.1/internal/contents/Browser/namespaces/Default/names/msedgewebview-stable-win7and8-x64/versions/109.0.1518.140/files?action=GenerateDownloadInfo&foregroundPriority=true"
    $Files = Invoke-RestMethod -Method Post -Uri $CdpApi -UseBasicParsing
    $FullPkg = $Files | Where-Object { $_.FileId -eq "MicrosoftEdge_X64_109.0.1518.140.exe" } | Select-Object -First 1
    if (-not $FullPkg -or -not $FullPkg.Url) {
      throw "Could not resolve MicrosoftEdge_X64_109.0.1518.140.exe from Microsoft CDP API."
    }
    Invoke-WebRequest -Uri $FullPkg.Url -OutFile $LegacyWvExe -UseBasicParsing
    Write-Host "Saved Legacy WebView2 installer: $LegacyWvExe"
  }

  $VcRedistExe = Join-Path $LegacyDepsDir "vc_redist.x64.exe"
  if ($Force -or -not (Test-Path $VcRedistExe)) {
    Write-Host "Fetching Microsoft Visual C++ Redistributable (x64)..."
    Invoke-WebRequest -Uri "https://aka.ms/vs/17/release/vc_redist.x64.exe" -OutFile $VcRedistExe -UseBasicParsing
    Write-Host "Saved VC++ Redistributable: $VcRedistExe"
  }
}

Write-Host "Dependencies ready under $ResourcesDir"
