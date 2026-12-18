import { useEffect, useState } from "react";
import { emit, listen } from "@tauri-apps/api/event";
import {
  AddRegular,
  ArrowDownloadRegular,
  ArrowSyncRegular,
  ColorRegular,
  FolderRegular,
  InfoRegular,
  KeyboardRegular,
  OpenRegular,
  SettingsRegular,
} from "@fluentui/react-icons";
import { APP_CONFIG } from "../config/appConfig";
import BrandLogo from "./BrandLogo";
import UpdateCheckView from "./UpdateCheckView";
import { downloadClient } from "../services/downloadClient";
import {
  getSpeedUnit,
  setStoredSpeedUnit,
  type SpeedUnit,
} from "../utils/formatters";
import type {
  AccentColor,
  AppRuntimeInfo,
  AppSettings,
  CornerStyle,
  DownloadEngineConfig,
  IconPackManifest,
  ThemePreference,
  UpdateCheckResult,
} from "../types";

const ACCENT_SWATCHES: { id: AccentColor; label: string; color: string }[] = [
  { id: "blue", label: "Windows Blue", color: "#0078d4" },
  { id: "orange", label: "Tangerine", color: "#ea6512" },
  { id: "red", label: "Crimson", color: "#e11d38" },
  { id: "emerald", label: "Emerald", color: "#00a37a" },
  { id: "slate", label: "Graphite Slate", color: "#6c767f" },
  { id: "violet", label: "Violet", color: "#7c3aed" },
];
import CustomSelect from "./CustomSelect";
import { HIDE_COMPLETE_DLG_KEY } from "./DownloadCompleteView";
import { FolderIcon } from "./WinIcons";

type SettingsTabId =
  | "engine"
  | "storage"
  | "appearance"
  | "downloads"
  | "shortcuts"
  | "about";

interface SettingsViewProps {
  settings: AppSettings;
  engineConfig: DownloadEngineConfig;
  onUpdateSettings: (next: AppSettings) => Promise<void>;
  onUpdateEngineConfig: (next: DownloadEngineConfig) => void;
  onBrowseDownloadDir: () => void;
}

const SECTION_TABS: {
  id: SettingsTabId;
  label: string;
  icon: React.ReactNode;
}[] = [
  { id: "engine", label: "Engine", icon: <SettingsRegular /> },
  { id: "storage", label: "Storage", icon: <FolderRegular /> },
  { id: "appearance", label: "Appearance", icon: <ColorRegular /> },
  { id: "downloads", label: "Downloads", icon: <ArrowDownloadRegular /> },
  { id: "shortcuts", label: "Shortcuts", icon: <KeyboardRegular /> },
  { id: "about", label: "About", icon: <InfoRegular /> },
];

const KEYBOARD_SHORTCUTS: {
  action: string;
  desc: string;
  combos: string[][];
}[] = [
  {
    action: "Add new download",
    desc: "Open the Add New Download dialog",
    combos: [["Ctrl", "N"]],
  },
  {
    action: "Move or rename entry",
    desc: "Rename or move the selected download item",
    combos: [["Ctrl", "M"]],
  },
  {
    action: "Select all entries",
    desc: "Select every visible item in the downloads table",
    combos: [["Ctrl", "A"]],
  },
  {
    action: "Remove selected",
    desc: "Delete selected entries from the list",
    combos: [["Del"]],
  },
  {
    action: "Navigate history",
    desc: "Step back or forward through views",
    combos: [["Alt", "←"], ["Alt", "→"]],
  },
  {
    action: "Toggle sidebar",
    desc: "Collapse or expand the category navigation rail",
    combos: [["Ctrl", "B"]],
  },
  {
    action: "Open options",
    desc: "Open the Thread Link Options window",
    combos: [["Ctrl", ","]],
  },
  {
    action: "Show all downloads",
    desc: "Jump back to the All Downloads view",
    combos: [["Ctrl", "1"]],
  },
  {
    action: "Dismiss dialog or menu",
    desc: "Close active context menus or popups",
    combos: [["Esc"]],
  },
];

export default function SettingsView({
  settings,
  engineConfig,
  onUpdateSettings,
  onUpdateEngineConfig,
  onBrowseDownloadDir,
}: SettingsViewProps) {
  const [activeTab, setActiveTab] = useState<SettingsTabId>(() => {
    try {
      const requested = window.localStorage.getItem("threadlink_options_tab");
      if (requested) {
        window.localStorage.removeItem("threadlink_options_tab");
        if (
          requested === "engine" ||
          requested === "storage" ||
          requested === "appearance" ||
          requested === "downloads" ||
          requested === "shortcuts" ||
          requested === "about"
        ) {
          return requested;
        }
      }
    } catch {
      // Ignore
    }
    return "engine";
  });
  const [speedUnit, setSpeedUnit] = useState<SpeedUnit>(getSpeedUnit);
  const [showCompleteDlg, setShowCompleteDlg] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(HIDE_COMPLETE_DLG_KEY) !== "true";
    } catch {
      return true;
    }
  });
  const [customPacks, setCustomPacks] = useState<IconPackManifest[]>([]);
  const [packsDir, setPacksDir] = useState("");
  const [packError, setPackError] = useState<string | null>(null);
  const [runtimeInfo, setRuntimeInfo] = useState<AppRuntimeInfo | null>(null);
  const [logInfo, setLogInfo] = useState<{ logsDir: string; currentLogFile: string } | null>(null);
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckResult | null>(null);
  const [updateModalOpen, setUpdateModalOpen] = useState(false);

  const presetFonts = ["Manrope", "Segoe UI", "Inter", "Cascadia Mono", "Georgia"];
  const isCustomFont = !presetFonts.includes(settings.fontFamily || "Manrope");

  const loadIconPacks = async () => {
    try {
      const res = await downloadClient.listIconPacks();
      setPacksDir(res.packsDir);
      setCustomPacks(res.packs);
    } catch {
      // Ignore in browser preview
    }
  };

  useEffect(() => {
    if (activeTab === "appearance") {
      void loadIconPacks();
    }
    if (activeTab === "about" && !runtimeInfo) {
      void downloadClient.getRuntimeInfo().then(setRuntimeInfo).catch(() => {});
    }
    if (activeTab === "about" && !logInfo) {
      void downloadClient.getLogInfo().then(setLogInfo).catch(() => {});
    }
  }, [activeTab, runtimeInfo, logInfo]);

  useEffect(() => {
    if (!("__TAURI_INTERNALS__" in window)) return;
    let unsubChecked: (() => void) | undefined;
    let unsubTab: (() => void) | undefined;
    void listen<UpdateCheckResult>("updater://checked", (e) => {
      setUpdateInfo(e.payload);
    }).then((fn) => {
      unsubChecked = fn;
    });
    void listen<SettingsTabId>("options://select-tab", (e) => {
      setActiveTab(e.payload);
    }).then((fn) => {
      unsubTab = fn;
    });
    return () => {
      unsubChecked?.();
      unsubTab?.();
    };
  }, []);

  const handleOpenUpdateWindow = async () => {
    if ("__TAURI_INTERNALS__" in window) {
      await downloadClient.openSubwindow({
        label: "update-check",
        title: "Software Update",
        width: 440,
        height: 196,
        minWidth: 420,
        minHeight: 185,
        resizable: false,
      });
    } else {
      setUpdateModalOpen(true);
    }
  };

  const handleImportPack = async () => {
    setPackError(null);
    try {
      const imported = await downloadClient.importIconPack();
      if (imported) {
        await loadIconPacks();
        await onUpdateSettings({
          ...settings,
          iconPack: `custom:${imported.id}`,
        });
      }
    } catch (err) {
      setPackError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSpeedUnit = (unit: SpeedUnit) => {
    setSpeedUnit(unit);
    setStoredSpeedUnit(unit);
    if ("__TAURI_INTERNALS__" in window) {
      void emit("speedunit://updated", unit);
    }
  };

  return (
    <div className="settings-shell">
      <nav className="settings-top-nav" role="tablist" aria-orientation="horizontal">
        {SECTION_TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={activeTab === tab.id}
            className={`settings-top-tab ${
              activeTab === tab.id ? "is-active" : ""
            }`}
            onClick={() => setActiveTab(tab.id)}
          >
            <span className="settings-top-tab-icon" aria-hidden="true">
              {tab.icon}
            </span>
            <span>{tab.label}</span>
          </button>
        ))}
      </nav>

      <div className="settings-top-body">
        {activeTab === "engine" && (
          <div className="fluent-card settings-list-card">
            <div className="settings-row">
              <div className="settings-row-copy">
                <span className="settings-row-title">Media Download Engine</span>
                <span className="settings-row-desc">
                  ThreadLink Native resolves YouTube videos &amp; playlists in ~350ms
                  in pure Rust with zero Python startup lag (auto-falls back to yt-dlp
                  for other sites).
                </span>
              </div>
              <div className="settings-row-control">
                <CustomSelect
                  className="settings-row-select"
                  ariaLabel="Media download engine"
                  value={engineConfig.mediaEngineMode || "native"}
                  options={[
                    {
                      value: "native",
                      label: "ThreadLink Native",
                      hint: "Recommended · Fast",
                    },
                    {
                      value: "ytdlp",
                      label: "yt-dlp Engine",
                      hint: "Compatibility",
                    },
                  ]}
                  onChange={(v) =>
                    onUpdateEngineConfig({
                      ...engineConfig,
                      mediaEngineMode: v === "ytdlp" ? "ytdlp" : "native",
                    })
                  }
                />
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-copy">
                <span className="settings-row-title">
                  Max Connections Per Download
                </span>
                <span className="settings-row-desc">
                  Number of parallel connections per file (automatically adapts
                  to what each server allows).
                </span>
              </div>
              <div className="settings-row-control">
                <CustomSelect
                  className="settings-row-select"
                  ariaLabel="Max connections per download"
                  value={String(engineConfig.threadsPerFile)}
                  options={[
                    { value: "4", label: "4 Connections", hint: "Up to 30 Mbps" },
                    { value: "6", label: "6 Connections", hint: "100 Mbps" },
                    { value: "8", label: "8 Connections", hint: "200 Mbps · Rec." },
                    { value: "12", label: "12 Connections", hint: "500 Mbps Fiber" },
                    { value: "16", label: "16 Connections", hint: "1 Gbps Fiber" },
                    { value: "24", label: "24 Connections", hint: "1 Gbps+ Max" },
                  ]}
                  onChange={(v) =>
                    onUpdateEngineConfig({
                      ...engineConfig,
                      threadsPerFile: Number(v),
                    })
                  }
                />
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-copy">
                <span className="settings-row-title">Max Concurrent Downloads</span>
                <span className="settings-row-desc">
                  How many queued files can download at the same time.
                </span>
              </div>
              <div className="settings-row-control">
                <CustomSelect
                  className="settings-row-select"
                  ariaLabel="Max concurrent downloads"
                  value={String(Math.max(1, Math.min(3, engineConfig.maxConcurrentDownloads || 3)))}
                  options={[
                    { value: "1", label: "1 File", hint: "Sequential" },
                    { value: "2", label: "2 Files", hint: "Balanced" },
                    { value: "3", label: "3 Files", hint: "Max recommended" },
                  ]}
                  onChange={(v) =>
                    onUpdateEngineConfig({
                      ...engineConfig,
                      maxConcurrentDownloads: Math.max(1, Math.min(3, Number(v) || 3)),
                    })
                  }
                />
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-copy">
                <span className="settings-row-title">Global Speed Limit</span>
                <span className="settings-row-desc">
                  Cap total download bandwidth so browsing, calls, or gaming stay
                  smooth.
                </span>
              </div>
              <div className="settings-row-control">
                <CustomSelect
                  className="settings-row-select"
                  ariaLabel="Global speed limit"
                  value={String(engineConfig.speedLimitKbps)}
                  options={[
                    { value: "0", label: "Unlimited", hint: "Full speed" },
                    { value: "2048", label: "2 MB/s", hint: "Light" },
                    { value: "5120", label: "5 MB/s", hint: "Balanced" },
                    { value: "10240", label: "10 MB/s", hint: "Fast" },
                    { value: "25600", label: "25 MB/s", hint: "High" },
                  ]}
                  onChange={(v) =>
                    onUpdateEngineConfig({
                      ...engineConfig,
                      speedLimitKbps: Number(v),
                    })
                  }
                />
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-copy">
                <span className="settings-row-title">Speed Unit</span>
                <span className="settings-row-desc">
                  Choose whether transfer speeds display in bytes (MB/s) or
                  bits (Mbps).
                </span>
              </div>
              <div className="settings-row-control">
                <div className="settings-segmented">
                  <button
                    type="button"
                    className={`settings-seg-btn ${speedUnit === "MB/s" ? "is-active" : ""}`}
                    onClick={() => handleSpeedUnit("MB/s")}
                  >
                    MB/s
                  </button>
                  <button
                    type="button"
                    className={`settings-seg-btn ${speedUnit === "Mbps" ? "is-active" : ""}`}
                    onClick={() => handleSpeedUnit("Mbps")}
                  >
                    Mbps
                  </button>
                </div>
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-copy">
                <span className="settings-row-title">Auto-Verify Checksums</span>
                <span className="settings-row-desc">
                  Automatically validate file integrity when a server provides a
                  checksum header.
                </span>
              </div>
              <div className="settings-row-control">
                <label className="fluent-switch">
                  <span className="fluent-switch-state">
                    {engineConfig.autoVerifyChecksum ? "On" : "Off"}
                  </span>
                  <input
                    type="checkbox"
                    checked={engineConfig.autoVerifyChecksum}
                    onChange={(e) =>
                      onUpdateEngineConfig({
                        ...engineConfig,
                        autoVerifyChecksum: e.target.checked,
                      })
                    }
                  />
                  <span className="fluent-switch-track" />
                </label>
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-copy">
                <span className="settings-row-title">Local Bridge Port</span>
                <span className="settings-row-desc">
                  Port used by the Chrome/Firefox Extension to send links to{" "}
                  {APP_CONFIG.brandName}. Default is 47321 (restart required after changing).
                </span>
              </div>
              <div className="settings-row-control">
                <input
                  type="number"
                  min={1024}
                  max={65535}
                  autoComplete="off"
                  className="fluent-input"
                  style={{ width: 110 }}
                  value={engineConfig.bridgePort}
                  onChange={(e) => {
                    const parsed = Number(e.target.value);
                    const safe =
                      Number.isFinite(parsed) && parsed >= 1024 && parsed <= 65535
                        ? Math.round(parsed)
                        : 47321;
                    onUpdateEngineConfig({
                      ...engineConfig,
                      bridgePort: safe,
                    });
                  }}
                />
              </div>
            </div>
          </div>
        )}

        {activeTab === "storage" && (
          <div className="fluent-card settings-list-card">
            <div className="settings-row">
              <div className="settings-row-copy">
                <span className="settings-row-title">Download Directory</span>
                <span className="settings-row-desc">
                  Default destination folder where completed files are saved.
                </span>
              </div>
              <div className="settings-row-control settings-path-control">
                <input
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  className="fluent-input"
                  value={engineConfig.downloadDir}
                  onChange={(e) =>
                    onUpdateEngineConfig({
                      ...engineConfig,
                      downloadDir: e.target.value,
                    })
                  }
                />
                <button
                  type="button"
                  className="fluent-btn fluent-btn-subtle"
                  onClick={onBrowseDownloadDir}
                >
                  <FolderIcon />
                  <span>Browse</span>
                </button>
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-copy">
                <span className="settings-row-title">Auto-Categorize Subfolders</span>
                <span className="settings-row-desc">
                  Sort finished files into Programs, Archive, Documents, Videos,
                  Pictures, Rhythm, and Other subfolders automatically.
                </span>
              </div>
              <div className="settings-row-control">
                <label className="fluent-switch">
                  <span className="fluent-switch-state">
                    {engineConfig.organizeByCategory ? "On" : "Off"}
                  </span>
                  <input
                    type="checkbox"
                    checked={engineConfig.organizeByCategory}
                    onChange={(e) =>
                      onUpdateEngineConfig({
                        ...engineConfig,
                        organizeByCategory: e.target.checked,
                      })
                    }
                  />
                  <span className="fluent-switch-track" />
                </label>
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-copy">
                <span className="settings-row-title">Skip Existing Files</span>
                <span className="settings-row-desc">
                  Do not overwrite or duplicate files that already exist in the
                  destination folder.
                </span>
              </div>
              <div className="settings-row-control">
                <label className="fluent-switch">
                  <span className="fluent-switch-state">
                    {engineConfig.skipExistingFiles ? "On" : "Off"}
                  </span>
                  <input
                    type="checkbox"
                    checked={engineConfig.skipExistingFiles}
                    onChange={(e) =>
                      onUpdateEngineConfig({
                        ...engineConfig,
                        skipExistingFiles: e.target.checked,
                      })
                    }
                  />
                  <span className="fluent-switch-track" />
                </label>
              </div>
            </div>
          </div>
        )}

        {activeTab === "appearance" && (
          <div className="fluent-card settings-list-card">
            <div className="settings-row">
              <div className="settings-row-copy">
                <span className="settings-row-title">App Theme</span>
                <span className="settings-row-desc">
                  Choose Light, Dark, or follow your Windows system theme.
                </span>
              </div>
              <div className="settings-row-control">
                <CustomSelect
                  className="settings-row-select"
                  ariaLabel="App Theme"
                  value={settings.theme}
                  options={[
                    { value: "light", label: "Light" },
                    { value: "dark", label: "Dark" },
                    { value: "system", label: "System" },
                  ]}
                  onChange={(v) =>
                    void onUpdateSettings({
                      ...settings,
                      theme: v as ThemePreference,
                    })
                  }
                />
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-copy">
                <span className="settings-row-title">Accent Color</span>
                <span className="settings-row-desc">
                  Choose an accent color for buttons, toggles, active tabs,
                  selection bars, and live transfer graphs.
                </span>
              </div>
              <div className="settings-row-control">
                <div
                  className="accent-swatch-row"
                  role="radiogroup"
                  aria-label="Accent Color"
                >
                  {ACCENT_SWATCHES.map((swatch) => {
                    const active =
                      (settings.accentColor || "blue") === swatch.id;
                    return (
                      <button
                        key={swatch.id}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        aria-label={swatch.label}
                        title={swatch.label}
                        className={`accent-swatch-btn ${active ? "is-active" : ""}`}
                        onClick={() =>
                          void onUpdateSettings({
                            ...settings,
                            accentColor: swatch.id,
                          })
                        }
                      >
                        <span
                          className="accent-swatch-dot"
                          style={{ backgroundColor: swatch.color }}
                        />
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-copy">
                <span className="settings-row-title">Corner Style</span>
                <span className="settings-row-desc">
                  Switch between Windows 11 rounded corners or sharp classic
                  edges.
                </span>
              </div>
              <div className="settings-row-control">
                <CustomSelect
                  className="settings-row-select"
                  ariaLabel="Corner Style"
                  value={settings.cornerStyle}
                  options={[
                    { value: "rounded", label: "Rounded" },
                    { value: "sharp", label: "Sharp" },
                  ]}
                  onChange={(v) =>
                    void onUpdateSettings({
                      ...settings,
                      cornerStyle: v as CornerStyle,
                    })
                  }
                />
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-copy">
                <span className="settings-row-title">Application Font</span>
                <span className="settings-row-desc">
                  Choose a built-in typeface or enter any installed Windows font name.
                </span>
              </div>
              <div
                className="settings-row-control"
                style={{ flexDirection: "column", alignItems: "flex-end", gap: 6 }}
              >
                <CustomSelect
                  className="settings-row-select"
                  ariaLabel="Application Font"
                  value={isCustomFont ? "__custom__" : (settings.fontFamily || "Manrope")}
                  options={[
                    { value: "Manrope", label: "Manrope (Default)" },
                    { value: "Segoe UI", label: "Segoe UI Variable" },
                    { value: "Inter", label: "Inter" },
                    { value: "Cascadia Mono", label: "Cascadia Mono" },
                    { value: "Georgia", label: "Georgia Serif" },
                    { value: "__custom__", label: "Custom System Font..." },
                  ]}
                  onChange={(v) => {
                    if (v === "__custom__") {
                      void onUpdateSettings({
                        ...settings,
                        fontFamily: isCustomFont ? settings.fontFamily : "Calibri",
                      });
                    } else {
                      void onUpdateSettings({ ...settings, fontFamily: v });
                    }
                  }}
                />
                {isCustomFont && (
                  <input
                    type="text"
                    autoComplete="off"
                    spellCheck={false}
                    className="fluent-input"
                    style={{ width: 210 }}
                    placeholder="Enter Windows font name..."
                    value={settings.fontFamily}
                    onChange={(e) =>
                      void onUpdateSettings({
                        ...settings,
                        fontFamily: e.target.value,
                      })
                    }
                  />
                )}
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-copy">
                <span className="settings-row-title">Icon Pack</span>
                <span className="settings-row-desc">
                  Choose the active icon style across toolbar buttons and categories.
                </span>
              </div>
              <div className="settings-row-control">
                <CustomSelect
                  className="settings-row-select"
                  ariaLabel="Icon Pack"
                  value={settings.iconPack || "fluent"}
                  options={[
                    { value: "fluent", label: "Windows Fluent (Default)" },
                    { value: "minimal", label: "Minimal Hairline" },
                    { value: "bold", label: "High Contrast Bold" },
                    ...customPacks.map((p) => ({
                      value: `custom:${p.id}`,
                      label: `${p.name} (v${p.version})`,
                    })),
                  ]}
                  onChange={(v) =>
                    void onUpdateSettings({ ...settings, iconPack: v })
                  }
                />
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-copy">
                <span className="settings-row-title">Always on Top</span>
                <span className="settings-row-desc">
                  Keep the {APP_CONFIG.brandName} window floating above other
                  windows.
                </span>
              </div>
              <div className="settings-row-control">
                <label className="fluent-switch">
                  <span className="fluent-switch-state">
                    {settings.alwaysOnTop ? "On" : "Off"}
                  </span>
                  <input
                    type="checkbox"
                    checked={settings.alwaysOnTop}
                    onChange={(e) =>
                      void onUpdateSettings({
                        ...settings,
                        alwaysOnTop: e.target.checked,
                      })
                    }
                  />
                  <span className="fluent-switch-track" />
                </label>
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-copy">
                <span className="settings-row-title">Custom Icon Packs</span>
                <span className="settings-row-desc">
                  Import custom .zip or .json icon packs into{" "}
                  {packsDir || "the local icon-packs folder"}.
                </span>
                {packError && (
                  <span style={{ fontSize: 11.5, color: "var(--error)" }}>
                    {packError}
                  </span>
                )}
              </div>
              <div className="settings-row-control">
                {packsDir && (
                  <button
                    type="button"
                    className="shell-pill-secondary kv-btn-xs"
                    onClick={() => void downloadClient.openFolderPath(packsDir)}
                  >
                    <FolderRegular style={{ width: 13, height: 13 }} />
                    <span>Open Folder</span>
                  </button>
                )}
                <button
                  type="button"
                  className="shell-pill-secondary kv-btn-xs"
                  onClick={() => void handleImportPack()}
                >
                  <AddRegular style={{ width: 13, height: 13 }} />
                  <span>Import Pack (.zip / .json)</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {activeTab === "downloads" && (
          <div className="fluent-card settings-list-card">
            <div className="settings-row">
              <div className="settings-row-copy">
                <span className="settings-row-title">
                  Show Download Complete Dialog
                </span>
                <span className="settings-row-desc">
                  Display a summary dialog with Open, Open folder, and Move File
                  actions when a download finishes.
                </span>
              </div>
              <div className="settings-row-control">
                <label className="fluent-switch">
                  <span className="fluent-switch-state">
                    {showCompleteDlg ? "On" : "Off"}
                  </span>
                  <input
                    type="checkbox"
                    checked={showCompleteDlg}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setShowCompleteDlg(next);
                      try {
                        window.localStorage.setItem(
                          HIDE_COMPLETE_DLG_KEY,
                          next ? "false" : "true",
                        );
                      } catch {
                        // Ignore
                      }
                    }}
                  />
                  <span className="fluent-switch-track" />
                </label>
              </div>
            </div>
            <div className="settings-row">
              <div className="settings-row-copy">
                <span className="settings-row-title">
                  Auto-Detect Copied Playlist Links
                </span>
                <span className="settings-row-desc">
                  Automatically open the Download Video / Playlist picker when
                  you copy a YouTube, SoundCloud, or media playlist link.
                </span>
              </div>
              <div className="settings-row-control">
                <label className="fluent-switch">
                  <span className="fluent-switch-state">
                    {settings.clipboardPlaylistMonitor !== false ? "On" : "Off"}
                  </span>
                  <input
                    type="checkbox"
                    checked={settings.clipboardPlaylistMonitor !== false}
                    onChange={(e) =>
                      void onUpdateSettings({
                        ...settings,
                        clipboardPlaylistMonitor: e.target.checked,
                      })
                    }
                  />
                  <span className="fluent-switch-track" />
                </label>
              </div>
            </div>
            <div className="settings-row">
              <div className="settings-row-copy">
                <span className="settings-row-title">Auto-Extract Archives</span>
                <span className="settings-row-desc">
                  Automatically extract ZIP/7z archives into a subfolder after
                  completion.
                </span>
              </div>
              <div className="settings-row-control">
                <label className="fluent-switch">
                  <span className="fluent-switch-state">
                    {engineConfig.autoExtractArchives ? "On" : "Off"}
                  </span>
                  <input
                    type="checkbox"
                    checked={engineConfig.autoExtractArchives}
                    onChange={(e) =>
                      onUpdateEngineConfig({
                        ...engineConfig,
                        autoExtractArchives: e.target.checked,
                      })
                    }
                  />
                  <span className="fluent-switch-track" />
                </label>
              </div>
            </div>
            <div className="settings-row">
              <div className="settings-row-copy">
                <span className="settings-row-title">Custom Categories</span>
                <span className="settings-row-desc">
                  Right-click any category in the main sidebar to rename it,
                  change its icon, edit file extensions, or add new categories.
                </span>
              </div>
            </div>
          </div>
        )}

        {activeTab === "shortcuts" && (
          <div className="fluent-card settings-list-card">
            {KEYBOARD_SHORTCUTS.map((sc) => (
              <div key={sc.action} className="settings-row">
                <div className="settings-row-copy">
                  <span className="settings-row-title">{sc.action}</span>
                  <span className="settings-row-desc">{sc.desc}</span>
                </div>
                <div className="settings-row-control tl-shortcut-group">
                  {sc.combos.map((combo, cIdx) => (
                    <span key={cIdx} className="tl-combo">
                      {cIdx > 0 && <span className="tl-combo-or">/</span>}
                      {combo.map((k, kIdx) => (
                        <span key={kIdx} className="tl-combo-part">
                          {kIdx > 0 && <span className="tl-combo-plus">+</span>}
                          <kbd className="tl-keycap">{k}</kbd>
                        </span>
                      ))}
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}

        {activeTab === "about" && (
          <div className="tl-about-stack">
            <div className="fluent-card settings-list-card">
              <div className="settings-row">
                <div
                  className="settings-row-copy"
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 12,
                  }}
                >
                  <BrandLogo size={36} />
                  <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                    <span className="settings-row-title">
                      {APP_CONFIG.brandName}
                    </span>
                    <span className="settings-row-desc">
                      Version {APP_CONFIG.versionLabel} — {APP_CONFIG.tagline}
                    </span>
                  </div>
                </div>
                <div className="settings-row-control">
                  <button
                    type="button"
                    className="shell-pill-secondary kv-rect-btn"
                    onClick={() =>
                      void downloadClient.openExternalUrl(APP_CONFIG.githubRepoUrl)
                    }
                  >
                    <OpenRegular />
                    <span>GitHub</span>
                  </button>
                </div>
              </div>

              <div className="settings-row">
                <div className="settings-row-copy">
                  <span className="settings-row-title">GitHub Auto-Update</span>
                  <span className="settings-row-desc">
                    {updateInfo
                      ? updateInfo.updateAvailable
                        ? `Update available: ${updateInfo.tagName}`
                        : `You are up to date (Version ${APP_CONFIG.versionLabel}).`
                      : "Check GitHub Releases for available updates."}
                  </span>
                </div>
                <div className="settings-row-control">
                  <button
                    type="button"
                    className="shell-pill-secondary kv-rect-btn"
                    onClick={() => void handleOpenUpdateWindow()}
                  >
                    <ArrowSyncRegular />
                    <span>Check for Updates</span>
                  </button>
                </div>
              </div>

              <div className="settings-row">
                <div className="settings-row-copy">
                  <span className="settings-row-title">Beta Release Channel</span>
                  <span className="settings-row-desc">
                    Receive public beta updates automatically, or turn off to update only on stable releases.
                  </span>
                </div>
                <div className="settings-row-control">
                  <label className="fluent-switch">
                    <span className="fluent-switch-state">
                      {settings.betaUpdates !== false ? "On" : "Off"}
                    </span>
                    <input
                      type="checkbox"
                      checked={settings.betaUpdates !== false}
                      onChange={(e) =>
                        void onUpdateSettings({
                          ...settings,
                          betaUpdates: e.target.checked,
                        })
                      }
                    />
                    <span className="fluent-switch-track" />
                  </label>
                </div>
              </div>

              <div className="settings-row">
                <div className="settings-row-copy">
                  <span className="settings-row-title">Check Automatically on Startup</span>
                  <span className="settings-row-desc">
                    Silently check GitHub Releases when Thread Link starts.
                  </span>
                </div>
                <div className="settings-row-control">
                  <label className="fluent-switch">
                    <span className="fluent-switch-state">
                      {settings.autoCheckUpdates !== false ? "On" : "Off"}
                    </span>
                    <input
                      type="checkbox"
                      checked={settings.autoCheckUpdates !== false}
                      onChange={(e) =>
                        void onUpdateSettings({
                          ...settings,
                          autoCheckUpdates: e.target.checked,
                        })
                      }
                    />
                    <span className="fluent-switch-track" />
                  </label>
                </div>
              </div>
            </div>

            <div className="fluent-card settings-list-card">
              <div className="settings-row">
                <div className="settings-row-copy">
                  <span className="settings-row-title">Architecture &amp; Environment</span>
                  <span className="settings-row-desc">
                    Tauri 2 + Rust Tokio multi-threaded HTTP Range engine · Bundled FFmpeg + yt-dlp ·{" "}
                    {runtimeInfo?.osLabel || "Windows x64"}
                  </span>
                </div>
              </div>
              {runtimeInfo && (
                <div className="settings-row">
                  <div className="settings-row-copy">
                    <span className="settings-row-title">Data Storage Directory</span>
                    <span className="settings-row-desc" style={{ wordBreak: "break-all" }}>
                      {runtimeInfo.isPortable
                        ? `Portable folder active — ${runtimeInfo.dataDir}`
                        : runtimeInfo.dataDir}
                    </span>
                  </div>
                </div>
              )}
              <div className="settings-row">
                <div className="settings-row-copy">
                  <span className="settings-row-title">Diagnostic Logs</span>
                  <span className="settings-row-desc" style={{ wordBreak: "break-all" }}>
                    {logInfo?.currentLogFile || "Saves daily download, playlist, and stall logs automatically."}
                  </span>
                </div>
                <div className="settings-row-control">
                  <button
                    type="button"
                    className="shell-pill-secondary kv-rect-btn"
                    onClick={() => void downloadClient.openLogsFolder()}
                  >
                    <FolderRegular />
                    <span>Open Logs Folder</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {updateModalOpen && (
        <div
          className="tl-modal-backdrop"
          onMouseDown={() => setUpdateModalOpen(false)}
        >
          <div
            className="tl-idmdlg fluent-card"
            style={{ width: 440, maxWidth: "92vw", padding: 16 }}
            onMouseDown={(e) => e.stopPropagation()}
          >
            <UpdateCheckView
              betaEnabled={settings.betaUpdates !== false}
              onClose={() => setUpdateModalOpen(false)}
            />
          </div>
        </div>
      )}
    </div>
  );
}
