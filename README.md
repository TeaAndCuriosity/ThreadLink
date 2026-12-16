# ThreadLink (0.1.0 Public Beta)

Multi-threaded desktop download manager for Windows built with Tauri 2, Rust (`tokio` + `reqwest`), React 19, and TypeScript.

```
+------------------------------------------------------------------------------+
|  THREADLINK  |  DESKTOP SHELL  |  WINDOWS 11  |  MULTI-SEGMENT ENGINE       |
+------------------------------------------------------------------------------+
| [Thread Link]  Tasks  File  Downloads  View  Devices  Help        [_][o][X]  |
+------------------------------------------------------------------------------+
| [Add URL] [Batch] | [Resume] [Stop] [Delete] | [Options] [Queue] [Bridge]   |
+-------------+----------------------------------------------------------------+
| All         | [ ] File Name        Size     Status   Trend   Speed    ETA    |
|  Programs   |----------------------------------------------------------------|
|  Archive    | [ ] ubuntu-24.04.iso 4.7 GB   [|||| ]  _/\_    14 MB/s  3m     |
|  Documents  | [x] archive.zip      420 MB   [|||  ]  _/\__    8 MB/s  28s    |
|  Videos     |----------------------------------------------------------------|
|  Pictures   | Double-click entry -> Live Transfer graph + connections table  |
|  Rhythm     |                                                                |
|  Plugins    | Drag-select rows | Ctrl+M rename | Right-click native menu     |
+-------------+----------------------------------------------------------------+
```

---

## Key Capabilities

```
+-----------------------+------------------------------------------------------+
| Area                  | Implementation                                       |
+-----------------------+------------------------------------------------------+
| Segment Engine        | Parallel HTTP Range requests across 4x to 16x        |
|                       | connections in Rust with pause, resume, and refresh. |
+-----------------------+------------------------------------------------------+
| Live Telemetry        | Split Live Transfer window with 60-second Smooth or  |
|                       | Step speed graph, segment bar, and connections grid. |
+-----------------------+------------------------------------------------------+
| Native Windows Shell  | Borderless desktop frame, SHGetFileInfoW file icons, |
|                       | Win32 OpenClipboard, Explorer highlight, Open With.  |
+-----------------------+------------------------------------------------------+
| Auto-Categorization   | Resolves user Downloads\ThreadLink\ subdirectories:  |
|                       | Programs, Archive, Documents, Videos, Pictures,      |
|                       | and Rhythm.                                          |
+-----------------------+------------------------------------------------------+
| Browser Extensions    | MV3 extensions for Chrome, Edge, and Firefox with    |
|                       | direct 1-click HTML5 video/audio download prompts.   |
+-----------------------+------------------------------------------------------+
| Extensibility         | Local plugin host (.json / .tlplugin manifests),     |
|                       | Windows UI font switcher, and .zip/.json icon packs. |
+-----------------------+------------------------------------------------------+
| Editions & Updates    | Standalone Portable ZIP, All-in-One Offline Setup,   |
|                       | Legacy Windows (<10) Setup, and GitHub Auto-Updater. |
+-----------------------+------------------------------------------------------+
```

---

## Repository Structure

```
ThreadLink/
+-- src/                        React 19 + TypeScript UI views and components
+-- src-tauri/                  Tauri 2 + Rust core (HTTP range engine, Win32, plugins)
+-- Extension/
|   +-- chrome-extension/       Chromium / Edge MV3 extension package
|   +-- firefox-extension/      Firefox MV3 extension package
+-- Documents/
|   +-- ROADMAP.md              Milestone tracker and planned releases
|   +-- PROGRESS.md             Implemented modules and next build focus
+-- docs/
|   +-- index.html              Static GitHub Pages overview
|   +-- roadmap.html            Static roadmap view
|   +-- plugins.html            Static plugin & icon pack specification
|   +-- styles.css              Manrope + Geist Mono layout styles
|   +-- app.js                  Client navigation helper
|   +-- fonts/                  Local Manrope font asset
+-- package.json                Frontend scripts and dependencies
```

---

## Browser Extensions & Local Bridge

- **Chrome / Edge:** Load unpacked from `Extension/chrome-extension/` at `chrome://extensions` or `edge://extensions` (with Developer Mode enabled).
- **Firefox:** Load temporary add-on from `Extension/firefox-extension/manifest.json` at `about:debugging#/runtime/this-firefox`.
- **Standalone Behavior:** Clicking the extension icon toggles capture directly on or off without extra popups. When a site plays an HTML5 video or audio stream, a single-click download prompt appears directly on the player and hands off to the desktop app via `http://127.0.0.1:47321`.

---

## Plugins & Appearance Customization

- **Plugins (`Plugins` sidebar tab):** Scans the local plugins directory for `.json` and `.tlplugin` manifests, exposes domain tags and metadata, and provides per-plugin Enable/Disable toggles.
- **Fonts (`Options -> Appearance`):** Switch between bundled fonts (`Manrope`, `Segoe UI Variable`, `Inter`, `Cascadia Mono`, `Georgia`) or any font installed on Windows.
- **Icon Packs (`Options -> Appearance`):** Import `.zip` or `.json` icon pack archives into the local `icon-packs/` store.

---

## Release Editions & Build

Prerequisites: Node.js, Rust toolchain (`cargo`), and Microsoft Edge WebView2 Runtime on Windows (or build the Offline / Legacy setups which bundle it automatically).

- **Portable Edition (`ThreadLink-0.1.0-beta.1-portable-x64.zip`)**: Extract anywhere and run `ThreadLink.exe`. Settings, download history, plugins, icon packs, and WebView2 state stay self-contained inside `./data/` beside the executable.
- **Standard Offline Setup (`ThreadLink-0.1.0-beta.1-offline-setup-x64.exe`)**: Bundles Evergreen WebView2 Offline Installer, VC++ CRT, `ffmpeg.exe`, and `yt-dlp.exe` inside the setup.
- **Legacy Windows (< Windows 10) Setup (`ThreadLink-0.1.0-beta.1-legacy-win7-win8-setup-x64.exe`)**: Bundles Fixed Version WebView2 v109, VC++ CRT, `ffmpeg.exe`, and `yt-dlp.exe` for Windows 7 / 8 / 8.1 with zero internet required.
- **GitHub Auto-Updater (`Options -> About`)**: Checks GitHub Releases (`TeaAndCuriosity/ThreadLink`) and downloads + installs the matching Portable ZIP or Setup `.exe` automatically.

```powershell
# Install frontend dependencies
npm.cmd install

# Fetch bundled ffmpeg.exe & yt-dlp.exe (and WebView2 Fixed v109 for Legacy setup)
powershell -ExecutionPolicy Bypass -File scripts\fetch-deps.ps1 -IncludeLegacy

# Run frontend + Tauri desktop shell in development
npm.cmd run tauri dev

# Type-check and build frontend bundle
npm.cmd run build

# Build release Portable ZIP + Offline & Legacy Windows installers into release\
powershell -ExecutionPolicy Bypass -File scripts\build-release.ps1 -Version "0.1.0-beta.1" -IncludeLegacy
```

---

## Documentation Index

- Progress & Milestones: `Documents/ROADMAP.md`
- Implementation Log: `Documents/PROGRESS.md`
- GitHub Pages Site: `docs/index.html` (`docs/roadmap.html`, `docs/plugins.html`)
