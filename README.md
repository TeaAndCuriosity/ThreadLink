<p align="left">
  <img src="src-tauri/icons/128x128.png" alt="ThreadLink Icon" width="76" height="76" />
</p>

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
+-- extension/
|   +-- chrome-extension/       Chromium / Edge MV3 extension package
|   +-- firefox-extension/      Firefox MV3 extension package
+-- docs/
|   +-- ROADMAP.md              Milestone tracker and planned releases
|   +-- PROGRESS.md             Implemented modules and next build focus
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

Every desktop installer (`Offline Setup`, `Legacy Setup`, `Portable ZIP`, and `Store MSIX`) bundles the browser extensions in its `extension\` folder (`Devices -> Open Folder` inside Thread Link). You can also download the standalone extension pack directly:

- **Direct Download (Chrome, Edge & Firefox):** [Download ThreadLink-Browser-Extensions.zip](https://github.com/TeaAndCuriosity/ThreadLink/releases/latest/download/ThreadLink-Browser-Extensions.zip)
- **Google Chrome / Microsoft Edge:** Extract or open `extension\chrome-extension\`, go to `chrome://extensions` or `edge://extensions`, turn on **Developer mode**, click **Load unpacked**, and select the `chrome-extension` folder.
- **Mozilla Firefox:** Go to `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on...**, and select `extension\firefox-extension\manifest.json`.
- **Background Operation & Bridge:** Closing Thread Link minimizes it to the Windows System Tray (**Show hidden icons**) so browser capture and downloads continue running via `http://127.0.0.1:47321`.

---

## Plugins & Appearance Customization

- **Plugins (`Plugins` sidebar tab):** Scans the local plugins directory for `.json` and `.tlplugin` manifests, exposes domain tags and metadata, and provides per-plugin Enable/Disable toggles.
- **Fonts (`Options -> Appearance`):** Switch between bundled fonts (`Manrope`, `Segoe UI Variable`, `Inter`, `Cascadia Mono`, `Georgia`) or any font installed on Windows.
- **Icon Packs (`Options -> Appearance`):** Import `.zip` or `.json` icon pack archives into the local `icon-packs/` store.

---

## Release Editions & Build

Download all packages from **[GitHub Releases](https://github.com/TeaAndCuriosity/ThreadLink/releases/latest)** or **[Microsoft Store](https://apps.microsoft.com/detail/9PFF8G3PQ4C0)**:

- **Portable Edition (`ThreadLink-0.1.0-beta.4-portable-x64.zip`)**: Extract anywhere and run `ThreadLink.exe`. Settings, download history, plugins, icon packs, and WebView2 state stay self-contained inside `./data/` beside the executable.
- **Slim Auto-Update Package (`ThreadLink-0.1.0-beta.4-app-x64.zip`)**: Compact in-place update archive containing only `ThreadLink.exe` and updated `extension\` files for fast silent upgrades from existing installs.
- **Standard Offline Setup (`ThreadLink-0.1.0-beta.4-offline-setup-x64.exe`)**: Bundles Evergreen WebView2 Offline Installer, VC++ CRT, `ffmpeg.exe`, `yt-dlp.exe`, and `extension\`.
- **Legacy Windows (< Windows 10) Setup (`ThreadLink-0.1.0-beta.4-legacy-win7-win8-setup-x64.exe`)**: Bundles Fixed Version WebView2 v109, VC++ CRT, `ffmpeg.exe`, `yt-dlp.exe`, and `extension\` for Windows 7 / 8 / 8.1 with zero internet required.
- **Microsoft Store MSIX (`ThreadLink-0.1.0-beta.4-store-x64.msix`)**: Store-packaged MSIX (`nishantkumrmishra.ThreadLink`, Store ID `9PFF8G3PQ4C0`).
- **Browser Extensions ZIP (`ThreadLink-Browser-Extensions.zip`)**: Standalone Chromium / Edge / Firefox extensions archive.
- **GitHub Auto-Updater (`Options -> About`)**: Checks GitHub Releases (`TeaAndCuriosity/ThreadLink`) and downloads + installs the matching slim `-app-x64.zip` (or Setup `.exe` for major dependency updates) automatically.

Prerequisites to build from source: Node.js, Rust toolchain (`cargo`), and Microsoft Edge WebView2 Runtime on Windows (plus Windows SDK for MSIX packaging).

```powershell
# Install frontend dependencies
npm.cmd install

# Fetch bundled ffmpeg.exe & yt-dlp.exe (and WebView2 Fixed v109 for Legacy setup)
powershell -ExecutionPolicy Bypass -File scripts\fetch-deps.ps1 -IncludeLegacy

# Run frontend + Tauri desktop shell in development
npm.cmd run tauri dev

# Type-check and build frontend bundle
npm.cmd run build

# Build App Update ZIP, Portable ZIP, Offline Setup, Legacy Setup, Store MSIX & Browser Extensions ZIP into release\
powershell -ExecutionPolicy Bypass -File scripts\build-release.ps1 -Version "0.1.0-beta.4" -IncludeLegacy -IncludeStore
```

---

## Documentation, Policies &amp; Compliance Index

- Progress &amp; Milestones: [`docs/ROADMAP.md`](docs/ROADMAP.md)
- Implementation Log: [`docs/PROGRESS.md`](docs/PROGRESS.md)
- GitHub Pages Overview: [`docs/index.html`](docs/index.html) (`docs/roadmap.html`, `docs/plugins.html`)
- Privacy Policy (Store &amp; Extensions): [`docs/privacy.html`](docs/privacy.html) · `https://teaandcuriosity.github.io/ThreadLink/privacy.html`
- Support &amp; Terms of Use: [`docs/support.html`](docs/support.html) · `https://teaandcuriosity.github.io/ThreadLink/support.html`
