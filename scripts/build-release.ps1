param(
  [string]$Version = "0.1.0-beta.5",
  [switch]$IncludeStore,
  [switch]$SkipInstaller
)

$ErrorActionPreference = "Stop"
$ManagerRoot = Split-Path -Parent $PSScriptRoot
$OutDir = Join-Path $ManagerRoot "release"
$TargetReleaseDir = Join-Path $ManagerRoot "src-tauri\target\release"
$BundleNsisDir = Join-Path $TargetReleaseDir "bundle\nsis"

if (-not (Test-Path $OutDir)) {
  New-Item -ItemType Directory -Path $OutDir -Force | Out-Null
}

Push-Location $ManagerRoot
try {
  Write-Host "==> Ensuring frontend dependencies..."
  if (-not (Test-Path (Join-Path $ManagerRoot "node_modules"))) {
    npm.cmd ci
    if ($LASTEXITCODE -ne 0) { throw "npm ci failed" }
  }

  # 1. Build Universal Windows Setup (Windows 7 / 8 / 8.1 / 10 / 11)
  if ($SkipInstaller) {
    Write-Host "==> Building release binary (--no-bundle)..."
    cargo tauri build --no-bundle --ci
    if ($LASTEXITCODE -ne 0) { throw "cargo tauri build --no-bundle failed" }
  } else {
    $LegacyWvExe = Join-Path $ManagerRoot "src-tauri\legacy-deps\MicrosoftEdgeWebView2_109_x64.exe"
    $VcRedistExe = Join-Path $ManagerRoot "src-tauri\legacy-deps\vc_redist.x64.exe"
    if (-not (Test-Path $LegacyWvExe) -or -not (Test-Path $VcRedistExe)) {
      throw "Missing offline runtime dependencies in src-tauri\legacy-deps\. Run scripts\fetch-deps.ps1 -IncludeLegacy first."
    }

    Write-Host "==> Building Universal Windows Setup (ThreadLink-Setup.exe)..."
    cargo tauri build --bundles nsis --ci
    if ($LASTEXITCODE -ne 0) { throw "Universal NSIS build failed" }

    $SetupExe = Get-ChildItem -Path $BundleNsisDir -Filter "*-setup.exe" | Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if ($SetupExe) {
      $DestSetup = Join-Path $OutDir "ThreadLink-Setup.exe"
      Copy-Item $SetupExe.FullName -Destination $DestSetup -Force
      Write-Host "Created: $DestSetup"
    }
  }

  # 2. Standalone Browser Extensions Package (ThreadLink-Browser-Extensions.zip)
  $ExtSrcDir = Join-Path $ManagerRoot "extension"
  if (Test-Path $ExtSrcDir) {
    Write-Host "==> Packaging Browser Extensions ZIP..."
    $ExtStage = Join-Path $env:TEMP "threadlink-ext-$Version"
    Remove-Item $ExtStage -Recurse -Force -ErrorAction SilentlyContinue
    New-Item -ItemType Directory -Path $ExtStage -Force | Out-Null
    Copy-Item "$ExtSrcDir\chrome-extension" -Destination (Join-Path $ExtStage "chrome-extension") -Recurse -Force
    Copy-Item "$ExtSrcDir\firefox-extension" -Destination (Join-Path $ExtStage "firefox-extension") -Recurse -Force
    @"
Thread Link — Browser Extensions
================================

Chrome / Edge:
  1. Open chrome://extensions (or edge://extensions)
  2. Enable "Developer mode"
  3. Click "Load unpacked" and select the chrome-extension\ folder

Mozilla Firefox:
  1. Open about:debugging#/runtime/this-firefox
  2. Click "Load Temporary Add-on..." and select firefox-extension\manifest.json

Make sure the Thread Link desktop app is running (including in System Tray).
Project & Updates: https://github.com/TeaAndCuriosity/ThreadLink
"@ | Set-Content -Path (Join-Path $ExtStage "README.txt") -Encoding UTF8

    $ExtZip = Join-Path $OutDir "ThreadLink-Browser-Extensions.zip"
    if (Test-Path $ExtZip) { Remove-Item $ExtZip -Force }
    Compress-Archive -Path "$ExtStage\*" -DestinationPath $ExtZip -CompressionLevel Optimal
    Remove-Item $ExtStage -Recurse -Force -ErrorAction SilentlyContinue
    Write-Host "Created: $ExtZip"
  }

  # 3. Optional Local-Only Microsoft Store MSIX Package (for Partner Center upload, not GitHub Releases)
  if ($IncludeStore) {
    Write-Host "==> Packaging Microsoft Store MSIX (local Partner Center package)..."
    $MsixScript = Join-Path $PSScriptRoot "build-msix.ps1"
    & $MsixScript -Version $Version -SkipBuild
    if ($LASTEXITCODE -ne 0) { throw "MSIX packaging failed" }
  }

  # 4. Generate SHA256 checksums for GitHub release assets
  $SumLines = @()
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try {
    Get-ChildItem -Path $OutDir -File | Where-Object {
      $_.Name -in @("ThreadLink-Setup.exe", "ThreadLink-Browser-Extensions.zip")
    } | Sort-Object Name | ForEach-Object {
      $stream = [System.IO.File]::OpenRead($_.FullName)
      try {
        $bytes = $sha.ComputeHash($stream)
        $hash = ([System.BitConverter]::ToString($bytes) -replace "-", "").ToLowerInvariant()
        $SumLines += "$hash  $($_.Name)"
      } finally {
        $stream.Dispose()
      }
    }
  } finally {
    $sha.Dispose()
  }
  if ($SumLines.Count -gt 0) {
    Set-Content -Path (Join-Path $OutDir "SHA256SUMS.txt") -Value $SumLines -Encoding ASCII
  }

  Write-Host "==> Release artifacts ready in $OutDir"
  Get-ChildItem -Path $OutDir | Select-Object Name, Length
}
finally {
  Pop-Location
}
