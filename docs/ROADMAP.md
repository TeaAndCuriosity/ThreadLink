# ThreadLink — Progress & Milestones

```
+-----------------------------------------------------------------------------+
|  THREADLINK DEVELOPMENT MAP                                                 |
|  Windows Desktop Download Manager  |  Tauri 2 + Rust Tokio + React 19       |
+-----------------------------------------------------------------------------+
```

## Milestone Overview

```
  [M1] Core Engine       [##########] 100%   Multi-threaded HTTP Range + Pause
  [M2] Native Shell UI   [##########] 100%   Fluent Chrome, Menus, Subwindows
  [M3] Browser Bridges   [#########-]  90%   MV3 Extensions + Live Toggle
  [M4] Telemetry View    [##########] 100%   60s Graph, Connections Table, Icons
  [M5] Extensibility     [#######---]  70%   Plugins Host, Fonts, Icon Packs
  [M6] Store & Auto-Sync [#######---]  75%   GitHub Auto-Update, Offline/Portable 0.1.0 Beta
```

---

## Completed Milestones

### [M1] Multi-Threaded Download Engine & Storage
- `[DONE]` Parallel HTTP Range segment engine in Rust (`tokio` + `reqwest`) with configurable 4x–16x connections.
- `[DONE]` Pause / resume / redownload / refresh expired download address.
- `[DONE]` Automatic user download path resolution (`Downloads\ThreadLink\...`).
- `[DONE]` Auto-categorized folders (`Programs`, `Archive`, `Documents`, `Videos`, `Pictures`, `Rhythm`).

### [M2] Windows 11 Desktop Interface
- `[DONE]` Borderless desktop shell with Windows 11 caption buttons, history navigation, and system titlebar menu.
- `[DONE]` Customizable Command Ribbon (Large / Small icons, show/hide labels, per-button toggles in separate window).
- `[DONE]` Resizable columns, Check-All header, per-row checkboxes, drag-marquee selection, and native right-click context menus (`Open`, `Open with...`, `Open folder`, `Move/Rename`, `Queue`, `Double-click action`).
- `[DONE]` Persistent window size and screen position memory (`window-state.json`) across main window and subwindows.
- `[DONE]` Native Win32 clipboard read/write (`OpenClipboard`) replacing WebView2 browser clipboard prompts.

### [M3] Media Resolution & Telemetry
- `[DONE]` Three-tier fast media resolver (`oEmbed` -> OpenGraph/HTML5 scan -> `yt-dlp` + `ffmpeg` fallback).
- `[DONE]` Inline `Trend` sparklines and multi-segment parallel bars inside the main download table.
- `[DONE]` Windows Shell registered file-type icons (`SHGetFileInfoW`) displayed next to downloading filenames.
- `[DONE]` Split **Live Transfer** screen with `Smooth`/`Step` 60-second telemetry graph, start-position segmented bar, and live per-connection table (`N. | Downloaded | Progress | Rate | Info`).

### [M5] Customization & Foundation (Current)
- `[DONE]` Custom UI font switcher (`Manrope`, `Segoe UI Variable`, `Inter`, `Cascadia Mono`, `Georgia`, plus any installed Windows font).
- `[DONE]` Icon pack switcher and custom `.zip` / `.json` icon pack importer foundation (`icon_packs.rs`).
- `[DONE]` Local Plugin Host (`plugins.rs`) and `Plugins` view supporting `.json` / `.tlplugin` manifests, domain tags, and per-plugin Enable/Disable toggles.
- `[DONE]` Speed unit toggle (`MB/s` | `Mbps`) in Options.

---

## Upcoming Milestones

```
+------------------------+----------------------------------------------------+
| Stage                  | Scope                                              |
+------------------------+----------------------------------------------------+
| [NEXT] M5.1            | Sandbox execution runner for third-party plugin    |
| Plugin Runtime Hook    | scripts (`resolver.js` / CLI hook IPC bridge).     |
+------------------------+----------------------------------------------------+
| [NEXT] M5.2            | Replace individual icon slots dynamically from     |
| Live Custom SVG Mapping| imported `.zip` / `pack.json` manifests at render. |
+------------------------+----------------------------------------------------+
| [PLANNED] M3.1         | Publish Chrome Web Store, Edge Add-ons, and AMO    |
| Store Distribution     | signed `.xpi`, then wire NSIS registry hooks.      |
+------------------------+----------------------------------------------------+
| [PLANNED] M6.1         | Code-signed Windows NSIS installer, GitHub Pages   |
| Releases & Companion   | release feed, Microsoft Store MSIX, and Android.   |
+------------------------+----------------------------------------------------+
```
