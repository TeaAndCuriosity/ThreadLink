import { useEffect, useState } from "react";
import {
  CopyRegular,
  FolderRegular,
  GlobeRegular,
  PlugConnectedRegular,
} from "@fluentui/react-icons";
import { APP_CONFIG } from "../config/appConfig";
import { downloadClient } from "../services/downloadClient";
import type { DownloadEngineConfig } from "../types";

interface DevicesViewProps {
  engineConfig: DownloadEngineConfig;
}

export default function DevicesView({ engineConfig }: DevicesViewProps) {
  const [chromeEnabled, setChromeEnabled] = useState(true);
  const [firefoxEnabled, setFirefoxEnabled] = useState(true);
  const [paths, setPaths] = useState({
    chromeDir: "extension\\chrome-extension",
    firefoxDir: "extension\\firefox-extension",
  });
  const [copiedId, setCopiedId] = useState<"chrome" | "firefox" | null>(null);

  useEffect(() => {
    void downloadClient.getBridgeBrowsers().then((res) => {
      setChromeEnabled(res.chromeEnabled);
      setFirefoxEnabled(res.firefoxEnabled);
    });
    void downloadClient.getExtensionPaths().then(setPaths);
  }, [engineConfig.bridgePort]);

  const handleToggleBrowser = async (
    target: "chrome" | "firefox",
    nextValue: boolean,
  ) => {
    const nextChrome = target === "chrome" ? nextValue : chromeEnabled;
    const nextFirefox = target === "firefox" ? nextValue : firefoxEnabled;
    setChromeEnabled(nextChrome);
    setFirefoxEnabled(nextFirefox);
    try {
      const saved = await downloadClient.setBridgeBrowsers(
        nextChrome,
        nextFirefox,
      );
      setChromeEnabled(saved.chromeEnabled);
      setFirefoxEnabled(saved.firefoxEnabled);
    } catch {
      // Keep optimistic toggle in browser preview
    }
  };

  const handleCopyPath = (which: "chrome" | "firefox", dirPath: string) => {
    void downloadClient.writeClipboardText(dirPath);
    setCopiedId(which);
    setTimeout(() => setCopiedId((prev) => (prev === which ? null : prev)), 1600);
  };

  return (
    <div className="ext-shell">
      <div className="ext-header">
        <div>
          <h2 className="ext-title">Browser Integration</h2>
          <p className="ext-subtitle">
            Capture downloads and media streams directly from your installed
            browsers into {APP_CONFIG.brandName}.
          </p>
        </div>
      </div>

      <div className="fluent-card settings-list-card ext-list-card">
        {/* Chrome & Edge */}
        <div
          role="switch"
          aria-checked={chromeEnabled}
          tabIndex={0}
          className="settings-row ext-row ext-row-clickable"
          onClick={() => void handleToggleBrowser("chrome", !chromeEnabled)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              void handleToggleBrowser("chrome", !chromeEnabled);
            }
          }}
        >
          <div className="ext-row-left">
            <span className="ext-icon-box" aria-hidden="true">
              <GlobeRegular />
            </span>
            <div className="settings-row-copy">
              <span className="settings-row-title">
                Google Chrome & Microsoft Edge
              </span>
              <span className="settings-row-desc">
                Intercepts browser downloads, right-click links, and HTML5 video
                or audio streams.
              </span>
              <div
                className="ext-row-actions"
                onClick={(e) => e.stopPropagation()}
              >
                <button
                  type="button"
                  className="shell-pill-secondary kv-btn-xs"
                  onClick={() => void downloadClient.openFolderPath(paths.chromeDir)}
                >
                  <FolderRegular style={{ width: 13, height: 13 }} />
                  <span>Open Folder</span>
                </button>
                <button
                  type="button"
                  className="shell-pill-secondary kv-btn-xs"
                  onClick={() => handleCopyPath("chrome", paths.chromeDir)}
                >
                  <CopyRegular style={{ width: 13, height: 13 }} />
                  <span>{copiedId === "chrome" ? "Copied" : "Copy Path"}</span>
                </button>
              </div>
            </div>
          </div>

          <div
            className="settings-row-control"
            onClick={(e) => e.stopPropagation()}
          >
            <label className="fluent-switch">
              <span className="fluent-switch-state">
                {chromeEnabled ? "On" : "Off"}
              </span>
              <input
                type="checkbox"
                checked={chromeEnabled}
                onChange={(e) =>
                  void handleToggleBrowser("chrome", e.target.checked)
                }
              />
              <span className="fluent-switch-track" />
            </label>
          </div>
        </div>

        {/* Firefox */}
        <div
          role="switch"
          aria-checked={firefoxEnabled}
          tabIndex={0}
          className="settings-row ext-row ext-row-clickable"
          onClick={() => void handleToggleBrowser("firefox", !firefoxEnabled)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              void handleToggleBrowser("firefox", !firefoxEnabled);
            }
          }}
        >
          <div className="ext-row-left">
            <span className="ext-icon-box" aria-hidden="true">
              <PlugConnectedRegular />
            </span>
            <div className="settings-row-copy">
              <span className="settings-row-title">Mozilla Firefox</span>
              <span className="settings-row-desc">
                Captures Firefox desktop downloads, page links, and media
                streams automatically.
              </span>
              <div
                className="ext-row-actions"
                onClick={(e) => e.stopPropagation()}
              >
                <button
                  type="button"
                  className="shell-pill-secondary kv-btn-xs"
                  onClick={() => void downloadClient.openFolderPath(paths.firefoxDir)}
                >
                  <FolderRegular style={{ width: 13, height: 13 }} />
                  <span>Open Folder</span>
                </button>
                <button
                  type="button"
                  className="shell-pill-secondary kv-btn-xs"
                  onClick={() => handleCopyPath("firefox", paths.firefoxDir)}
                >
                  <CopyRegular style={{ width: 13, height: 13 }} />
                  <span>{copiedId === "firefox" ? "Copied" : "Copy Path"}</span>
                </button>
              </div>
            </div>
          </div>

          <div
            className="settings-row-control"
            onClick={(e) => e.stopPropagation()}
          >
            <label className="fluent-switch">
              <span className="fluent-switch-state">
                {firefoxEnabled ? "On" : "Off"}
              </span>
              <input
                type="checkbox"
                checked={firefoxEnabled}
                onChange={(e) =>
                  void handleToggleBrowser("firefox", e.target.checked)
                }
              />
              <span className="fluent-switch-track" />
            </label>
          </div>
        </div>
      </div>

      <div className="ext-footnote">
        <span>
          Manual unpacked load: open <code>chrome://extensions</code> (or{" "}
          <code>edge://extensions</code>), enable <strong>Developer mode</strong>,
          and choose <strong>Load unpacked</strong> with the copied folder path.
        </span>
      </div>
    </div>
  );
}
