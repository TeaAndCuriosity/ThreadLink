param(
  [string]$Version = "0.1.0-beta.5",
  [string]$MsixVersion = "",
  [switch]$SkipBuild
)

$ErrorActionPreference = "Stop"
$ManagerRoot = Split-Path -Parent $PSScriptRoot
$OutDir = Join-Path $ManagerRoot "release"
$TargetReleaseDir = Join-Path $ManagerRoot "src-tauri\target\release"
$TemplatePath = Join-Path $ManagerRoot "src-tauri\msix\AppxManifest.xml.template"
$SourceIcon = Join-Path $ManagerRoot "src-tauri\icons\icon.png"

if (-not (Test-Path $OutDir)) {
  New-Item -ItemType Directory -Path $OutDir -Force | Out-Null
}

function ConvertTo-MsixVersion([string]$SemVer) {
  $clean = $SemVer.Trim().TrimStart("v", "V")
  if ($clean -match "^(\d+)\.(\d+)\.(\d+)-beta\.(\d+)$") {
    $maj = [int]$Matches[1]
    $min = [int]$Matches[2]
    $betaNum = [int]$Matches[4]
    return "$maj.$min.$betaNum.0"
  }
  if ($clean -match "^(\d+)\.(\d+)\.(\d+)$") {
    $maj = [int]$Matches[1]
    $min = [int]$Matches[2]
    $pat = [int]$Matches[3]
    if ($maj -eq 0 -and $min -eq 1 -and $pat -eq 0) {
      # Keep 0.1.0 stable higher than 0.1.x.0 beta packages while keeping revision = 0
      return "0.1.100.0"
    }
    return "$maj.$min.$pat.0"
  }
  return "0.1.0.0"
}

function Resize-IconPng([string]$SrcPath, [string]$DestPath, [int]$CanvasW, [int]$CanvasH, [int]$LogoSize) {
  Add-Type -AssemblyName System.Drawing
  $srcImg = [System.Drawing.Image]::FromFile($SrcPath)
  try {
    $bmp = New-Object System.Drawing.Bitmap($CanvasW, $CanvasH, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    try {
      $g = [System.Drawing.Graphics]::FromImage($bmp)
      try {
        $g.Clear([System.Drawing.Color]::Transparent)
        $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
        $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
        $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
        $x = [int][Math]::Floor(($CanvasW - $LogoSize) / 2)
        $y = [int][Math]::Floor(($CanvasH - $LogoSize) / 2)
        $g.DrawImage($srcImg, $x, $y, $LogoSize, $LogoSize)
      } finally {
        $g.Dispose()
      }
      $bmp.Save($DestPath, [System.Drawing.Imaging.ImageFormat]::Png)
    } finally {
      $bmp.Dispose()
    }
  } finally {
    $srcImg.Dispose()
  }
}

function Find-MakeAppx {
  $cmd = Get-Command makeappx.exe -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  $kitsRoot = "C:\Program Files (x86)\Windows Kits\10\bin"
  if (Test-Path $kitsRoot) {
    $found = Get-ChildItem -Path $kitsRoot -Recurse -Filter "makeappx.exe" -ErrorAction SilentlyContinue |
      Where-Object { $_.FullName -match "\\x64\\makeappx\.exe$" } |
      Sort-Object FullName -Descending |
      Select-Object -First 1
    if ($found) { return $found.FullName }
  }
  throw "Could not find Windows SDK makeappx.exe (x64). Install Windows 10/11 SDK."
}

Push-Location $ManagerRoot
try {
  if (-not $SkipBuild) {
    Write-Host "==> Building release binary for MSIX..."
    cargo tauri build --no-bundle --ci
    if ($LASTEXITCODE -ne 0) { throw "cargo tauri build --no-bundle failed" }
  }

  $ExePath = Join-Path $TargetReleaseDir "ThreadLink.exe"
  if (-not (Test-Path $ExePath)) {
    throw "Release binary not found at $ExePath"
  }
  if (-not (Test-Path $TemplatePath)) {
    throw "MSIX manifest template not found at $TemplatePath"
  }
  if (-not (Test-Path $SourceIcon)) {
    throw "Source icon not found at $SourceIcon"
  }

  $ResolvedMsixVer = if ($MsixVersion) { $MsixVersion } else { ConvertTo-MsixVersion $Version }
  $MakeAppx = Find-MakeAppx

  $StageDir = Join-Path $env:TEMP "threadlink-msix-$Version"
  $AssetsDir = Join-Path $StageDir "Assets"
  $ResDestDir = Join-Path $StageDir "resources"
  Remove-Item $StageDir -Recurse -Force -ErrorAction SilentlyContinue
  New-Item -ItemType Directory -Path $AssetsDir -Force | Out-Null
  New-Item -ItemType Directory -Path $ResDestDir -Force | Out-Null

  # Copy executable and runtime resources
  Copy-Item $ExePath -Destination (Join-Path $StageDir "ThreadLink.exe") -Force
  Get-ChildItem -Path $TargetReleaseDir -Filter "*.dll" -ErrorAction SilentlyContinue | ForEach-Object {
    Copy-Item $_.FullName -Destination (Join-Path $StageDir $_.Name) -Force
  }

  $ResSrc = Join-Path $ManagerRoot "src-tauri\resources"
  if (Test-Path $ResSrc) {
    Copy-Item "$ResSrc\*" -Destination $ResDestDir -Recurse -Force
  }

  $ExtSrc = Join-Path $ManagerRoot "extension"
  if (Test-Path $ExtSrc) {
    Copy-Item $ExtSrc -Destination (Join-Path $StageDir "extension") -Recurse -Force
  }

  # Generate Store-required PNG icon assets
  Resize-IconPng $SourceIcon (Join-Path $AssetsDir "StoreLogo.png") 50 50 50
  Resize-IconPng $SourceIcon (Join-Path $AssetsDir "Square44x44Logo.png") 44 44 44
  Resize-IconPng $SourceIcon (Join-Path $AssetsDir "Square150x150Logo.png") 150 150 120
  Resize-IconPng $SourceIcon (Join-Path $AssetsDir "Wide310x150Logo.png") 310 150 120
  Resize-IconPng $SourceIcon (Join-Path $AssetsDir "Square310x310Logo.png") 310 310 220

  # Write manifest with computed Store version
  $ManifestRaw = Get-Content -Path $TemplatePath -Raw -Encoding UTF8
  $ManifestFinal = $ManifestRaw.Replace("__MSIX_VERSION__", $ResolvedMsixVer)
  Set-Content -Path (Join-Path $StageDir "AppxManifest.xml") -Value $ManifestFinal -Encoding UTF8

  $MsixOut = Join-Path $OutDir "ThreadLink-$Version-store-x64.msix"
  if (Test-Path $MsixOut) { Remove-Item $MsixOut -Force }

  Write-Host "==> Packing Microsoft Store MSIX ($ResolvedMsixVer) via $MakeAppx..."
  & $MakeAppx pack /o /d $StageDir /p $MsixOut
  if ($LASTEXITCODE -ne 0) { throw "makeappx pack failed with exit code $LASTEXITCODE" }

  Remove-Item $StageDir -Recurse -Force -ErrorAction SilentlyContinue
  Write-Host "Created: $MsixOut"
} finally {
  Pop-Location
}
