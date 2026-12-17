param(
  [string]$Version = "0.1.0-beta.4",
  [switch]$IncludeLegacy,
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
  Write-Host "==> Ensuring frontend dependencies & dependencies check..."
  if (-not (Test-Path (Join-Path $ManagerRoot "node_modules"))) {
    npm.cmd ci
    if ($LASTEXITCODE -ne 0) { throw "npm ci failed" }
  }

  # 1. Build Standard All-in-One Offline Installer + release binary
  if ($SkipInstaller) {
    Write-Host "==> Building release binary (--no-bundle)..."
    cargo tauri build --no-bundle --ci
    if ($LASTEXITCODE -ne 0) { throw "cargo tauri build --no-bundle failed" }
  } else {
    Write-Host "==> Building Standard Offline All-in-One Installer (WebView2 + VCRuntime + ffmpeg + yt-dlp)..."
    cargo tauri build --bundles nsis --ci
    if ($LASTEXITCODE -ne 0) { throw "Standard offline NSIS build failed" }

    $SetupExe = Get-ChildItem -Path $BundleNsisDir -Filter "*-setup.exe" | Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if ($SetupExe) {
      $DestOffline = Join-Path $OutDir "ThreadLink-$Version-offline-setup-x64.exe"
      Copy-Item $SetupExe.FullName -Destination $DestOffline -Force
      Write-Host "Created: $DestOffline"
    }
  }

  # 2. Package Standalone Portable Edition (.zip)
  Write-Host "==> Packaging Standalone Portable Edition..."
  $ExePath = Join-Path $TargetReleaseDir "ThreadLink.exe"
  if (-not (Test-Path $ExePath)) {
    throw "Release binary not found at $ExePath"
  }

  $PortableStage = Join-Path $env:TEMP "threadlink-portable-$Version"
  $PortableRoot = Join-Path $PortableStage "ThreadLink-Portable"
  Remove-Item $PortableStage -Recurse -Force -ErrorAction SilentlyContinue
  New-Item -ItemType Directory -Path (Join-Path $PortableRoot "resources") -Force | Out-Null
  New-Item -ItemType Directory -Path (Join-Path $PortableRoot "data\webview2") -Force | Out-Null

  Copy-Item $ExePath -Destination (Join-Path $PortableRoot "ThreadLink.exe") -Force
  Set-Content -Path (Join-Path $PortableRoot "portable.flag") -Value "Thread Link Portable Mode v$Version" -Encoding ASCII

  # Copy bundled resources (ffmpeg.exe, yt-dlp.exe)
  $ResSrc = Join-Path $ManagerRoot "src-tauri\resources"
  if (Test-Path $ResSrc) {
    Copy-Item "$ResSrc\*" -Destination (Join-Path $PortableRoot "resources") -Recurse -Force
  }

  # Copy CRT DLLs if placed alongside release binary by bundleVCRuntime
  Get-ChildItem -Path $TargetReleaseDir -Filter "*.dll" -ErrorAction SilentlyContinue | ForEach-Object {
    Copy-Item $_.FullName -Destination (Join-Path $PortableRoot $_.Name) -Force
  }

  # Copy browser extensions
  $ExtSrc = Join-Path $ManagerRoot "extension"
  if (Test-Path $ExtSrc) {
    Copy-Item $ExtSrc -Destination (Join-Path $PortableRoot "extension") -Recurse -Force
  }

  @"
Thread Link $Version — Portable Edition
======================================

Run ThreadLink.exe directly with zero installation required.
All settings, download history, plugins, icon packs, and WebView2 data
are stored inside the ./data directory next to ThreadLink.exe.

Browser Extensions:
  - Chrome / Edge: Load unpacked from extension\chrome-extension\
  - Firefox: Load manifest from extension\firefox-extension\manifest.json

Project & Updates:
  https://github.com/TeaAndCuriosity/ThreadLink
"@ | Set-Content -Path (Join-Path $PortableRoot "README.txt") -Encoding UTF8

  $PortableZip = Join-Path $OutDir "ThreadLink-$Version-portable-x64.zip"
  if (Test-Path $PortableZip) { Remove-Item $PortableZip -Force }
  Compress-Archive -Path "$PortableRoot\*" -DestinationPath $PortableZip -CompressionLevel Optimal
  Remove-Item $PortableStage -Recurse -Force -ErrorAction SilentlyContinue
  Write-Host "Created: $PortableZip"

  # 2b. Package Slim In-Place Auto-Update ZIP (ThreadLink.exe + extension/ + CRT DLLs, ~6-10 MB)
  Write-Host "==> Packaging Slim Auto-Update Archive..."
  $AppStage = Join-Path $env:TEMP "threadlink-app-update-$Version"
  Remove-Item $AppStage -Recurse -Force -ErrorAction SilentlyContinue
  New-Item -ItemType Directory -Path $AppStage -Force | Out-Null
  Copy-Item $ExePath -Destination (Join-Path $AppStage "ThreadLink.exe") -Force
  Get-ChildItem -Path $TargetReleaseDir -Filter "*.dll" -ErrorAction SilentlyContinue | ForEach-Object {
    Copy-Item $_.FullName -Destination (Join-Path $AppStage $_.Name) -Force
  }
  if (Test-Path $ExtSrc) {
    Copy-Item $ExtSrc -Destination (Join-Path $AppStage "extension") -Recurse -Force
  }
  $AppZip = Join-Path $OutDir "ThreadLink-$Version-app-x64.zip"
  if (Test-Path $AppZip) { Remove-Item $AppZip -Force }
  Compress-Archive -Path "$AppStage\*" -DestinationPath $AppZip -CompressionLevel Optimal
  Remove-Item $AppStage -Recurse -Force -ErrorAction SilentlyContinue
  Write-Host "Created: $AppZip"

  # 3. Optional Legacy Windows (< Windows 10) All-in-One Setup using WebView2 v109 + VC++ Redist
  $LegacyWvExe = Join-Path $ManagerRoot "src-tauri\legacy-deps\MicrosoftEdgeWebView2_109_x64.exe"
  if ($IncludeLegacy -and -not $SkipInstaller) {
    if (-not (Test-Path $LegacyWvExe)) {
      Write-Warning "Skipping Legacy Setup: $LegacyWvExe not present. Run scripts\fetch-deps.ps1 -IncludeLegacy first."
    } else {
      Write-Host "==> Building Legacy Windows (< Win10) All-in-One Setup..."
      cargo tauri build --bundles nsis -c src-tauri/tauri.legacy.conf.json --ci
      if ($LASTEXITCODE -ne 0) { throw "Legacy NSIS build failed" }

      $LegacyExe = Get-ChildItem -Path $BundleNsisDir -Filter "*-setup.exe" | Sort-Object LastWriteTime -Descending | Select-Object -First 1
      if ($LegacyExe) {
        $DestLegacy = Join-Path $OutDir "ThreadLink-$Version-legacy-win7-win8-setup-x64.exe"
        Copy-Item $LegacyExe.FullName -Destination $DestLegacy -Force
        Write-Host "Created: $DestLegacy"
      }
    }
  }

  # 3b. Optional Microsoft Store MSIX Package
  if ($IncludeStore) {
    Write-Host "==> Packaging Microsoft Store MSIX..."
    $MsixScript = Join-Path $PSScriptRoot "build-msix.ps1"
    & $MsixScript -Version $Version -SkipBuild
    if ($LASTEXITCODE -ne 0) { throw "MSIX packaging failed" }
  }

  # 3c. Standalone Browser Extensions Package (ThreadLink-Browser-Extensions.zip)
  $ExtSrcDir = Join-Path $ManagerRoot "extension"
  if (Test-Path $ExtSrcDir) {
    Write-Host "==> Packaging Standalone Browser Extensions ZIP..."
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

  # 4. Generate SHA256 checksums (.NET SHA256 works on all PowerShell versions)
  $SumLines = @()
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try {
    Get-ChildItem -Path $OutDir -File | Where-Object { $_.Name -ne "SHA256SUMS.txt" } | ForEach-Object {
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
