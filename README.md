<p align="left">
  <img src="src-tauri/icons/128x128.png" alt="ThreadLink Icon" width="76" height="76" />
</p>

# ThreadLink

Multi-threaded desktop download manager for Windows built with Tauri 2, Rust (`tokio` + `reqwest`), React 19, and TypeScript.

<p align="left">
  <a href="https://github.com/TeaAndCuriosity/ThreadLink/releases/latest/download/ThreadLink-Setup.exe">
    <img src="https://img.shields.io/badge/Download_for_Windows-Universal_Setup-0078D6?style=for-the-badge&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCIgZmlsbD0id2hpdGUiPjxwYXRoIGQ9Ik0wIDBoMTEuNHYxMS40SDB6bTEyLjYgMEgyNHYxMS40SDEyLjZ6TTAgMTIuNmgxMS40VjI0SDB6bTEyLjYgMEgyNFYyNEgxMi42eiIvPjwvc3ZnPg%3D%3D" alt="Download for Windows (Universal Setup)" />
  </a>
  <a href="https://github.com/TeaAndCuriosity/ThreadLink/releases/latest/download/ThreadLink-Browser-Extensions.zip">
    <img src="https://img.shields.io/badge/Browser_Extensions-Chrome_%7C_Edge_%7C_Firefox-1E293B?style=for-the-badge&logo=googlechrome&logoColor=white" alt="Download Browser Extensions" />
  </a>
  <a href="https://github.com/TeaAndCuriosity/ThreadLink/releases/latest">
    <img src="https://img.shields.io/github/v/release/TeaAndCuriosity/ThreadLink?style=for-the-badge&logo=github&label=Release&color=2563EB" alt="Latest GitHub Release" />
  </a>
</p>

> One universal installer (`ThreadLink-Setup.exe`) works on **Windows 7, 8, 8.1, 10, and 11 (64-bit)** with all dependencies bundled. Browse all versions on [GitHub Releases](https://github.com/TeaAndCuriosity/ThreadLink/releases) or visit the [Official Website](https://teaandcuriosity.github.io/ThreadLink/). Microsoft Store listing coming soon.

<p align="center">
  <img src="docs/assets/ui-dark-manager.png" alt="ThreadLink Dark Mode Interface" width="100%" />
</p>

## Interface &amp; Experience

<table>
  <tr>
    <td width="50%">
      <img src="docs/assets/ui-live-transfer.png" alt="Live Transfer Telemetry Graph" width="100%" />
      <p align="center"><strong>Live Transfer Telemetry</strong><br/>Smooth/Step speed graph, multi-segment bar &amp; per-connection status</p>
    </td>
    <td width="50%">
      <img src="docs/assets/ui-youtube-extension.png" alt="Browser Extension 4K Quality Picker" width="100%" />
      <p align="center"><strong>1-Click Browser Extension</strong><br/>Direct 4K, 1440p, 1080p, MP3 &amp; M4A downloads with exact file sizes</p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="docs/assets/ui-appearance-options.png" alt="Appearance & Theme Customization" width="100%" />
      <p align="center"><strong>Themes, Fonts &amp; Icon Packs</strong><br/>Light/Dark/System themes, accent colors, Manrope font &amp; custom icons</p>
    </td>
    <td width="50%">
      <img src="docs/assets/ui-light-manager.png" alt="ThreadLink Light Mode Interface" width="100%" />
      <p align="center"><strong>Native Windows Light Mode</strong><br/>Clean Fluent workspace with inline trend sparklines &amp; auto-categories</p>
    </td>
  </tr>
</table>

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
| Setup & Updates       | Single universal Windows setup (Win 7 through Win 11)|
|                       | with bundled runtimes and GitHub Auto-Updater.       |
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

The desktop installer (`ThreadLink-Setup.exe`) automatically includes the browser extensions in its `extension\` folder (`Devices -> Open Folder` inside Thread Link). You can also download the standalone extension pack directly:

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

## Download & Build from Source

Download the latest release directly from **[GitHub Releases](https://github.com/TeaAndCuriosity/ThreadLink/releases/latest)**:

- **Windows Setup (`ThreadLink-Setup.exe`)**: Universal 64-bit installer for Windows 7, 8, 8.1, 10, and 11. Automatically uses the system WebView2 on Windows 10/11 or installs all required runtimes offline on older Windows versions — includes `ffmpeg`, `yt-dlp`, and browser extensions.
- **Browser Extensions (`ThreadLink-Browser-Extensions.zip`)**: Standalone Chrome, Edge, and Firefox extensions archive (v0.2.2).
- **Auto-Updater (`Options -> About`)**: Checks GitHub Releases (`TeaAndCuriosity/ThreadLink`) and downloads + installs updates automatically.

Prerequisites to build from source: Node.js, Rust toolchain (`cargo`), and Microsoft Edge WebView2 Runtime on Windows.

```powershell
# Install frontend dependencies
npm.cmd install

# Fetch bundled ffmpeg.exe, yt-dlp.exe, and offline Windows runtime dependencies
powershell -ExecutionPolicy Bypass -File scripts\fetch-deps.ps1 -IncludeLegacy

# Run frontend + Tauri desktop shell in development
npm.cmd run tauri dev

# Type-check and build frontend bundle
npm.cmd run build

# Build universal ThreadLink-Setup.exe & ThreadLink-Browser-Extensions.zip into release\
powershell -ExecutionPolicy Bypass -File scripts\build-release.ps1 -Version "0.1.0-beta.5"
```

---

## Documentation, Policies &amp; Compliance Index

- Progress &amp; Milestones: [`docs/ROADMAP.md`](docs/ROADMAP.md)
- Implementation Log: [`docs/PROGRESS.md`](docs/PROGRESS.md)
- GitHub Pages Overview: [`docs/index.html`](docs/index.html) (`docs/roadmap.html`, `docs/plugins.html`)
- Privacy Policy (Store &amp; Extensions): [`docs/privacy.html`](docs/privacy.html) · `https://teaandcuriosity.github.io/ThreadLink/privacy.html`
- Support &amp; Terms of Use: [`docs/support.html`](docs/support.html) · `https://teaandcuriosity.github.io/ThreadLink/support.html`
