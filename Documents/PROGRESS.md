# ThreadLink — Project Progress Log

```
+-----------------------------------------------------------------------------+
|  STATUS SUMMARY                                                             |
|  Desktop Core   : Ready (HTTP Range Engine + Native Win32 Integration)      |
|  Extensions     : Extension/chrome-extension & Extension/firefox-extension  |
|  Extensibility  : Plugins Host (plugins.rs) & Icon Packs (icon_packs.rs)    |
|  Documentation  : Documents/ROADMAP.md, Documents/PROGRESS.md, docs/        |
+-----------------------------------------------------------------------------+
```

## Implemented Components

### 1. Desktop Application (`src/` + `src-tauri/`)
- `[DONE]` Parallel multi-segment downloader (`src-tauri/src/downloader.rs`) with configurable 4x-16x connections and pause/resume.
- `[DONE]` Native Windows Shell integration:
  - Associated file-type icons via `SHGetFileInfoW` (`src-tauri/src/file_icons.rs`)
  - Native Win32 clipboard (`src-tauri/src/clipboard.rs`)
  - Explorer highlight, Windows default open, Open With dialog, and file rename/move (`src-tauri/src/lib.rs`)
  - Window placement & size memory across restarts (`src-tauri/src/window_state.rs`)
- `[DONE]` Table telemetry (`src/components/DownloadsView.tsx`):
  - Check-all header box, per-row checkboxes, drag marquee, `Ctrl+M` rename, full context menu
  - Inline `Trend` sparklines and multi-segment parallel status bars
- `[DONE]` Live Transfer split view (`src/components/DownloadDetailsModal.tsx`):
  - Stream selector rail, 60-second `Smooth` / `Step` chart, overview strip, start-position bar, and live connections table
- `[DONE]` Appearance & Customization (`src/components/SettingsView.tsx`, `src/components/CustomizeToolbarView.tsx`):
  - Custom Windows font picker, `[ MB/s | Mbps ]` speed unit toggle, toolbar icon/label configurator, and `.zip`/`.json` icon pack foundation (`src-tauri/src/icon_packs.rs`)
- `[DONE]` Plugins Host (`src-tauri/src/plugins.rs`, `src/components/PluginsView.tsx`)

### 2. Browser Extensions (`Extension/`)
- `[DONE]` Moved packages cleanly into `Extension/chrome-extension/` and `Extension/firefox-extension/`.
- `[DONE]` Direct 1-click floating Download prompt on HTML5 video and music players with no nested in-page dropdown menus.
- `[DONE]` Desktop enable/disable controls synced over `http://127.0.0.1:47321/api/health`.

### 3. Release Packaging & Auto-Update (0.1.0 Public Beta)
- `[DONE]` **Portable Mode (`src-tauri/src/paths.rs`)**: Automatically stores settings, plugins, icon packs, window bounds, and WebView2 `localStorage` inside `./data/` beside `ThreadLink.exe`.
- `[DONE]` **GitHub Releases Auto-Updater (`src-tauri/src/updater.rs`)**: Queries GitHub Releases (`TeaAndCuriosity/ThreadLink`), supports Beta/Stable channel selection, downloads the matching Portable ZIP or Setup `.exe` with live progress, and performs in-place updates.
- `[DONE]` **All-in-One Offline & Legacy Setups (`tauri.conf.json`, `tauri.legacy.conf.json`)**: Configures WebView2 Offline Installer, Fixed Version v109 runtime for Windows < 10, VC++ CRT bundling, `ffmpeg.exe`, and `yt-dlp.exe` inside standalone installers.
- `[NEXT]` Execute sandboxed external resolver scripts declared by installed `PluginManifest` files.
- `[NEXT]` Dynamically bind custom SVG/PNG entries from imported `icon-packs/` archives onto toolbar and category slots.
