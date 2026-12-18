import { useEffect, useState } from "react";
import {
  AddRegular,
  CodeRegular,
  DeleteRegular,
  FolderRegular,
  GlobeRegular,
  PuzzlePieceRegular,
  SearchRegular,
} from "@fluentui/react-icons";
import { downloadClient } from "../services/downloadClient";
import type { PluginIndexResult, PluginManifest } from "../types";
import FluentCheckbox from "./FluentCheckbox";
import { PasteIcon } from "./WinIcons";

type PluginsTabId = "installed" | "source" | "manual";

const SAMPLE_MANIFEST = `{
  "id": "com.example.custom-resolver",
  "name": "Example Site Resolver",
  "version": "1.0.0",
  "author": "Developer",
  "kind": "resolver",
  "domains": ["example.com"],
  "entry": "resolver.js",
  "description": "Resolves direct media or file URLs for supported hosts.",
  "enabled": true
}`;

interface StagedPlugin {
  manifest: PluginManifest;
  selected: boolean;
}

export default function PluginsView() {
  const [activeTab, setActiveTab] = useState<PluginsTabId>("installed");
  const [pluginsDir, setPluginsDir] = useState("");
  const [plugins, setPlugins] = useState<PluginManifest[]>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  // Source Indexer (GitHub repo, raw manifest URL, or local folder)
  const [sourceInput, setSourceInput] = useState("");
  const [indexing, setIndexing] = useState(false);
  const [indexedSourceLabel, setIndexedSourceLabel] = useState<string | null>(null);
  const [staged, setStaged] = useState<StagedPlugin[]>([]);

  // Manual JSON / SDK
  const [rawJson, setRawJson] = useState(SAMPLE_MANIFEST);
  const [sdkOpen, setSdkOpen] = useState(false);

  const load = async () => {
    try {
      const res = await downloadClient.listPlugins();
      setPluginsDir(res.pluginsDir);
      setPlugins(res.plugins);
    } catch {
      // Ignore in preview
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const flashNotice = (msg: string) => {
    setNoticeMsg(msg);
    setTimeout(() => setNoticeMsg((cur) => (cur === msg ? null : cur)), 3200);
  };

  const handleInstallFile = async () => {
    setErrorMsg(null);
    try {
      const installed = await downloadClient.browseAndInstallPlugin();
      if (installed) {
        await load();
        flashNotice(`Installed ${installed.name}`);
        setActiveTab("installed");
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleInstallJson = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    try {
      const installed = await downloadClient.installPluginFromJson(rawJson);
      await load();
      flashNotice(`Registered ${installed.name}`);
      setActiveTab("installed");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleToggle = async (id: string, nextEnabled: boolean) => {
    setPlugins((prev) =>
      prev.map((p) => (p.id === id ? { ...p, enabled: nextEnabled } : p)),
    );
    try {
      await downloadClient.togglePlugin(id, nextEnabled);
    } catch {
      await load();
    }
  };

  const handleRemove = async (id: string) => {
    setPlugins((prev) => prev.filter((p) => p.id !== id));
    await downloadClient.removePlugin(id);
  };

  const handlePasteSource = async () => {
    const txt = await downloadClient.readClipboardText();
    if (txt.trim()) setSourceInput(txt.trim());
  };

  const handleBrowseSourceFolder = async () => {
    const picked = await downloadClient.browseFolder("Select Local Plugins Folder");
    if (picked) {
      setSourceInput(picked);
      await runIndex(picked);
    }
  };

  const runIndex = async (overrideSource?: string) => {
    const target = (overrideSource ?? sourceInput).trim();
    if (!target) return;
    setErrorMsg(null);
    setIndexing(true);
    setStaged([]);
    setIndexedSourceLabel(null);
    try {
      const res: PluginIndexResult =
        await downloadClient.indexPluginsFromSource(target);
      setIndexedSourceLabel(res.sourceLabel);
      setStaged(
        res.plugins.map((m) => ({
          manifest: m,
          selected: true,
        })),
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setIndexing(false);
    }
  };

  const handleInstallSelected = async () => {
    const chosen = staged.filter((s) => s.selected).map((s) => s.manifest);
    if (chosen.length === 0) return;
    setErrorMsg(null);
    try {
      const saved = await downloadClient.installIndexedPlugins(chosen);
      await load();
      setStaged([]);
      setIndexedSourceLabel(null);
      flashNotice(
        `Added ${saved.length} plugin${saved.length === 1 ? "" : "s"}`,
      );
      setActiveTab("installed");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const selectedStagedCount = staged.filter((s) => s.selected).length;

  return (
    <div className="settings-shell">
      {/* Windows 11 Top Tab Navigation */}
      <nav className="settings-top-nav" role="tablist" aria-label="Plugins">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "installed"}
          className={`settings-top-tab ${activeTab === "installed" ? "is-active" : ""}`}
          onClick={() => {
            setErrorMsg(null);
            setActiveTab("installed");
          }}
        >
          <span className="settings-top-tab-icon">
            <PuzzlePieceRegular />
          </span>
          <span>Installed</span>
          {plugins.length > 0 && (
            <span className="sidebar-count-pill" style={{ marginLeft: 2 }}>
              {plugins.length}
            </span>
          )}
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "source"}
          className={`settings-top-tab ${activeTab === "source" ? "is-active" : ""}`}
          onClick={() => {
            setErrorMsg(null);
            setActiveTab("source");
          }}
        >
          <span className="settings-top-tab-icon">
            <GlobeRegular />
          </span>
          <span>Index URL / Folder</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "manual"}
          className={`settings-top-tab ${activeTab === "manual" ? "is-active" : ""}`}
          onClick={() => {
            setErrorMsg(null);
            setActiveTab("manual");
          }}
        >
          <span className="settings-top-tab-icon">
            <CodeRegular />
          </span>
          <span>Install / Paste JSON</span>
        </button>
      </nav>

      <div className="settings-top-body" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        {errorMsg && (
          <div style={{ fontSize: 12.5, color: "var(--error)" }}>{errorMsg}</div>
        )}
        {noticeMsg && (
          <div style={{ fontSize: 12.5, color: "var(--accent)", fontWeight: 500 }}>
            {noticeMsg}
          </div>
        )}

        {/* TAB 1: INSTALLED PLUGINS */}
        {activeTab === "installed" && (
          <>
            <div className="fluent-card settings-list-card">
              {plugins.length === 0 ? (
                <div className="plg-empty">
                  <span className="ext-icon-box" aria-hidden="true">
                    <PuzzlePieceRegular />
                  </span>
                  <div style={{ flex: 1 }}>
                    <div className="settings-row-title">No plugins installed</div>
                    <div className="settings-row-desc">
                      Index a GitHub repository, raw manifest URL, or local plugin folder,
                      or import a <code>.json</code> / <code>.tlplugin</code> file.
                    </div>
                  </div>
                  <button
                    type="button"
                    className="primary-btn compact-btn"
                    onClick={() => setActiveTab("source")}
                  >
                    <AddRegular style={{ width: 15, height: 15 }} />
                    <span>Add Plugin</span>
                  </button>
                </div>
              ) : (
                plugins.map((plg) => (
                  <div key={plg.id} className="settings-row ext-row">
                    <div className="ext-row-left">
                      <span className="ext-icon-box" aria-hidden="true">
                        <PuzzlePieceRegular />
                      </span>
                      <div className="settings-row-copy">
                        <div className="ext-row-title-line">
                          <span className="settings-row-title">{plg.name}</span>
                          <span className="tl-count-chip">v{plg.version}</span>
                          <span className="tl-count-chip">{plg.kind}</span>
                          {plg.source && (
                            <span className="tl-count-chip" title={plg.source}>
                              {plg.source.length > 32
                                ? `${plg.source.slice(0, 32)}...`
                                : plg.source}
                            </span>
                          )}
                        </div>
                        <span className="settings-row-desc">
                          {plg.description || "Custom ThreadLink plugin"} · by {plg.author}
                        </span>
                        {plg.domains.length > 0 && (
                          <div className="plg-domains">
                            {plg.domains.map((d) => (
                              <code key={d} className="plg-domain-tag">
                                {d}
                              </code>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="settings-row-control" style={{ gap: 10 }}>
                      <label className="fluent-switch">
                        <span className="fluent-switch-state">
                          {plg.enabled ? "On" : "Off"}
                        </span>
                        <input
                          type="checkbox"
                          checked={plg.enabled}
                          onChange={(e) => void handleToggle(plg.id, e.target.checked)}
                        />
                        <span className="fluent-switch-track" />
                      </label>

                      <button
                        type="button"
                        className="dl-icon-btn is-danger"
                        title="Uninstall plugin"
                        aria-label={`Uninstall ${plg.name}`}
                        onClick={() => void handleRemove(plg.id)}
                      >
                        <DeleteRegular />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>

            {pluginsDir && (
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
                <span className="settings-row-desc" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  Storage: {pluginsDir}
                </span>
                <button
                  type="button"
                  className="shell-pill-secondary kv-btn-xs"
                  onClick={() => void downloadClient.openFolderPath(pluginsDir)}
                >
                  <FolderRegular style={{ width: 13, height: 13 }} />
                  <span>Open Plugins Folder</span>
                </button>
              </div>
            )}
          </>
        )}

        {/* TAB 2: INDEX FROM GITHUB URL OR LOCAL FOLDER */}
        {activeTab === "source" && (
          <>
            <div className="fluent-card settings-list-card">
              <div className="settings-row" style={{ flexDirection: "column", alignItems: "stretch", gap: 10 }}>
                <div className="settings-row-copy">
                  <span className="settings-row-title">
                    Index Plugins from GitHub URL or Local Location
                  </span>
                  <span className="settings-row-desc">
                    Paste a GitHub repository URL, a direct <code>.json</code> /{" "}
                    <code>.tlplugin</code> URL, or a local Windows folder path to scan and
                    choose which plugins to add and enable.
                  </span>
                </div>

                <form
                  autoComplete="off"
                  style={{ display: "flex", alignItems: "center", gap: 8 }}
                  onSubmit={(e) => {
                    e.preventDefault();
                    void runIndex();
                  }}
                >
                  <div className="kv-input-wrap" style={{ flex: 1 }}>
                    <input
                      type="text"
                      autoComplete="off"
                      spellCheck={false}
                      className="kv-input-bare"
                      placeholder="https://github.com/user/threadlink-plugins  or  C:\Plugins\..."
                      value={sourceInput}
                      onChange={(e) => setSourceInput(e.target.value)}
                    />
                    <button
                      type="button"
                      className="kv-input-inside-btn"
                      title="Paste from clipboard"
                      onClick={() => void handlePasteSource()}
                    >
                      <PasteIcon />
                    </button>
                  </div>

                  <button
                    type="button"
                    className="shell-pill-secondary kv-rect-btn"
                    style={{ height: 36 }}
                    onClick={() => void handleBrowseSourceFolder()}
                  >
                    <FolderRegular style={{ width: 15, height: 15 }} />
                    <span>Browse</span>
                  </button>

                  <button
                    type="submit"
                    className="primary-btn compact-btn"
                    style={{ height: 36 }}
                    disabled={indexing || !sourceInput.trim()}
                  >
                    <SearchRegular style={{ width: 15, height: 15 }} />
                    <span>{indexing ? "Indexing..." : "Index"}</span>
                  </button>
                </form>
              </div>
            </div>

            {staged.length > 0 && (
              <div className="fluent-card settings-list-card">
                <div
                  className="settings-row"
                  style={{
                    background: "var(--surface-low)",
                    padding: "10px 16px",
                  }}
                >
                  <div className="settings-row-copy">
                    <span className="settings-row-title" style={{ fontSize: 13 }}>
                      Found {staged.length} plugin{staged.length === 1 ? "" : "s"} in{" "}
                      <strong>{indexedSourceLabel}</strong>
                    </span>
                    <span className="settings-row-desc">
                      Select the plugins you want to install and decide whether each starts
                      enabled or disabled.
                    </span>
                  </div>
                  <div className="settings-row-control">
                    <button
                      type="button"
                      className="primary-btn compact-btn"
                      disabled={selectedStagedCount === 0}
                      onClick={() => void handleInstallSelected()}
                    >
                      <AddRegular style={{ width: 15, height: 15 }} />
                      <span>
                        Add Selected ({selectedStagedCount})
                      </span>
                    </button>
                  </div>
                </div>

                {staged.map((item, idx) => (
                  <div key={item.manifest.id} className="settings-row ext-row">
                    <div className="ext-row-left" style={{ alignItems: "center" }}>
                      <button
                        type="button"
                        className="tl-check-cell-btn"
                        aria-label={`Select ${item.manifest.name}`}
                        onClick={() =>
                          setStaged((prev) =>
                            prev.map((s, i) =>
                              i === idx ? { ...s, selected: !s.selected } : s,
                            ),
                          )
                        }
                      >
                        <FluentCheckbox checked={item.selected} size="sm" />
                      </button>

                      <div className="settings-row-copy">
                        <div className="ext-row-title-line">
                          <span className="settings-row-title">
                            {item.manifest.name}
                          </span>
                          <span className="tl-count-chip">
                            v{item.manifest.version}
                          </span>
                          <span className="tl-count-chip">
                            {item.manifest.kind}
                          </span>
                        </div>
                        <span className="settings-row-desc">
                          {item.manifest.description || "Third-party plugin"} · by{" "}
                          {item.manifest.author}
                        </span>
                        {item.manifest.domains.length > 0 && (
                          <div className="plg-domains">
                            {item.manifest.domains.map((d) => (
                              <code key={d} className="plg-domain-tag">
                                {d}
                              </code>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="settings-row-control">
                      <label className="fluent-switch" title="Enable on install">
                        <span className="fluent-switch-state">
                          {item.manifest.enabled ? "Enabled" : "Disabled"}
                        </span>
                        <input
                          type="checkbox"
                          checked={item.manifest.enabled}
                          onChange={(e) =>
                            setStaged((prev) =>
                              prev.map((s, i) =>
                                i === idx
                                  ? {
                                      ...s,
                                      manifest: {
                                        ...s.manifest,
                                        enabled: e.target.checked,
                                      },
                                    }
                                  : s,
                              ),
                            )
                          }
                        />
                        <span className="fluent-switch-track" />
                      </label>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </>
        )}

        {/* TAB 3: INSTALL LOCAL FILE, OPEN FOLDER & PASTE JSON */}
        {activeTab === "manual" && (
          <>
            <div className="fluent-card settings-list-card">
              <div className="settings-row">
                <div className="settings-row-copy">
                  <span className="settings-row-title">Install Manifest File</span>
                  <span className="settings-row-desc">
                    Import a single <code>.json</code> or <code>.tlplugin</code> file
                    from your computer.
                  </span>
                </div>
                <div className="settings-row-control">
                  <button
                    type="button"
                    className="primary-btn compact-btn"
                    onClick={() => void handleInstallFile()}
                  >
                    <AddRegular style={{ width: 15, height: 15 }} />
                    <span>Install Plugin File</span>
                  </button>
                </div>
              </div>

              <div className="settings-row">
                <div className="settings-row-copy">
                  <span className="settings-row-title">Plugins Directory</span>
                  <span className="settings-row-desc">
                    {pluginsDir || "Open the local folder where plugin manifests are stored."}
                  </span>
                </div>
                <div className="settings-row-control">
                  <button
                    type="button"
                    className="shell-pill-secondary kv-rect-btn"
                    disabled={!pluginsDir}
                    onClick={() => void downloadClient.openFolderPath(pluginsDir)}
                  >
                    <FolderRegular style={{ width: 15, height: 15 }} />
                    <span>Open Folder</span>
                  </button>
                </div>
              </div>
            </div>

            <form
              autoComplete="off"
              className="fluent-card settings-list-card"
              onSubmit={(e) => void handleInstallJson(e)}
            >
              <div
                className="settings-row"
                style={{ flexDirection: "column", alignItems: "stretch", gap: 10 }}
              >
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 10,
                  }}
                >
                  <div className="settings-row-copy">
                    <span className="settings-row-title">Paste Manifest JSON</span>
                    <span className="settings-row-desc">
                      Paste a raw ThreadLink plugin manifest directly and register it.
                    </span>
                  </div>
                  <button
                    type="button"
                    className="shell-pill-secondary kv-btn-xs"
                    onClick={async () => {
                      const txt = await downloadClient.readClipboardText();
                      if (txt.trim()) setRawJson(txt.trim());
                    }}
                  >
                    <PasteIcon style={{ width: 13, height: 13 }} />
                    <span>Paste Clipboard</span>
                  </button>
                </div>

                <textarea
                  className="fluent-input"
                  style={{
                    height: 176,
                    fontFamily: "var(--font-mono)",
                    fontSize: 12,
                    padding: 10,
                    resize: "vertical",
                  }}
                  value={rawJson}
                  onChange={(e) => setRawJson(e.target.value)}
                />

                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 10,
                  }}
                >
                  <button
                    type="button"
                    className="tl-auth-toggle"
                    onClick={() => setSdkOpen((v) => !v)}
                  >
                    <span>{sdkOpen ? "▾" : "▸"}</span>
                    <span>Plugin Manifest SDK v1</span>
                  </button>

                  <button type="submit" className="primary-btn compact-btn">
                    Register Plugin
                  </button>
                </div>

                {sdkOpen && <pre className="plg-sdk-pre">{SAMPLE_MANIFEST}</pre>}
              </div>
            </form>
          </>
        )}
      </div>
    </div>
  );
}
