import { useCallback, useEffect, useState } from "react";
import { emit, listen } from "@tauri-apps/api/event";
import {
  ArrowDownloadRegular,
  ArrowSyncRegular,
  CheckmarkCircleRegular,
  OpenRegular,
  WarningRegular,
} from "@fluentui/react-icons";
import { APP_CONFIG } from "../config/appConfig";
import { downloadClient } from "../services/downloadClient";
import type { UpdateCheckResult, UpdateProgressPayload } from "../types";
import { formatBytes } from "../utils/formatters";

interface UpdateCheckViewProps {
  betaEnabled: boolean;
  onClose: () => void;
}

export default function UpdateCheckView({
  betaEnabled,
  onClose,
}: UpdateCheckViewProps) {
  const [checking, setChecking] = useState(true);
  const [info, setInfo] = useState<UpdateCheckResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [installing, setInstalling] = useState(false);
  const [progress, setProgress] = useState<UpdateProgressPayload | null>(null);

  const runCheck = useCallback(
    async (useBeta: boolean) => {
      setChecking(true);
      setError(null);
      try {
        const res = await downloadClient.checkForUpdates(useBeta);
        setInfo(res);
        if ("__TAURI_INTERNALS__" in window) {
          void emit("updater://checked", res);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setChecking(false);
      }
    },
    [],
  );

  useEffect(() => {
    void runCheck(betaEnabled);
  }, [betaEnabled, runCheck]);

  useEffect(() => {
    if (!("__TAURI_INTERNALS__" in window)) return;
    let unsubProgress: (() => void) | undefined;
    let unsubRecheck: (() => void) | undefined;

    void listen<UpdateProgressPayload>("updater://progress", (e) => {
      setProgress(e.payload);
    }).then((fn) => {
      unsubProgress = fn;
    });

    void listen<{ betaEnabled?: boolean }>("updater://check-now", (e) => {
      const nextBeta =
        typeof e.payload?.betaEnabled === "boolean"
          ? e.payload.betaEnabled
          : betaEnabled;
      void runCheck(nextBeta);
    }).then((fn) => {
      unsubRecheck = fn;
    });

    return () => {
      unsubProgress?.();
      unsubRecheck?.();
    };
  }, [betaEnabled, runCheck]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !installing) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [installing, onClose]);

  const handleInstall = async () => {
    setInstalling(true);
    setError(null);
    setProgress({
      stage: "downloading",
      downloadedBytes: 0,
      totalBytes: info?.assetSize ?? 0,
      message: "Preparing update download...",
    });
    try {
      await downloadClient.downloadAndInstallUpdate(betaEnabled);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setInstalling(false);
    }
  };

  return (
    <div className="tl-update-dialog">
      {checking ? (
        <div className="tl-update-status-block">
          <div className="tl-update-icon-ring is-checking">
            <ArrowSyncRegular className="tl-spin" />
          </div>
          <div className="tl-update-status-copy">
            <div className="tl-update-heading">Checking for updates...</div>
            <div className="tl-update-subtext">
              Contacting GitHub Releases for Thread Link updates.
            </div>
          </div>
        </div>
      ) : error ? (
        <div className="tl-update-status-block">
          <div className="tl-update-icon-ring is-error">
            <WarningRegular />
          </div>
          <div className="tl-update-status-copy">
            <div className="tl-update-heading">Could not check for updates</div>
            <div className="tl-update-subtext">{error}</div>
          </div>
        </div>
      ) : info?.updateAvailable ? (
        <div className="tl-update-available-block">
          <div className="tl-update-status-block">
            <div className="tl-update-icon-ring is-available">
              <ArrowDownloadRegular />
            </div>
            <div className="tl-update-status-copy">
              <div className="tl-update-heading">
                Update Available ({info.tagName})
              </div>
              <div className="tl-update-subtext">
                {info.releaseName}
                {info.assetSize > 0 ? ` · ${formatBytes(info.assetSize)}` : ""}
              </div>
            </div>
          </div>

          {info.releaseNotes && (
            <pre className="tl-release-notes">{info.releaseNotes}</pre>
          )}

          {info.isStore && (
            <div className="tl-update-subtext">
              Microsoft Store builds receive updates through the Microsoft Store app.
            </div>
          )}

          {installing && progress && (
            <div className="tl-update-progress-wrap">
              <div className="tl-update-progress-meta">
                <span>{progress.message}</span>
                <span className="mono-sm">
                  {progress.totalBytes > 0
                    ? `${formatBytes(progress.downloadedBytes)} / ${formatBytes(progress.totalBytes)}`
                    : formatBytes(progress.downloadedBytes)}
                </span>
              </div>
              <div className="tl-update-track">
                <div
                  className="tl-update-fill"
                  style={{
                    width:
                      progress.totalBytes > 0
                        ? `${Math.min(100, Math.round((progress.downloadedBytes / progress.totalBytes) * 100))}%`
                        : "35%",
                  }}
                />
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="tl-update-status-block">
          <div className="tl-update-icon-ring is-ok">
            <CheckmarkCircleRegular />
          </div>
          <div className="tl-update-status-copy">
            <div className="tl-update-heading">No new update found</div>
            <div className="tl-update-subtext">
              Thread Link {APP_CONFIG.versionLabel} is up to date (
              {betaEnabled ? "Beta" : "Stable"} channel).
            </div>
          </div>
        </div>
      )}

      <div className="tl-update-footer">
        <div className="tl-update-footer-left">
          {!checking && info?.updateAvailable && info.htmlUrl && (
            <button
              type="button"
              className="shell-pill-secondary kv-rect-btn"
              onClick={() => void downloadClient.openExternalUrl(info.htmlUrl)}
            >
              <OpenRegular />
              <span>GitHub Release</span>
            </button>
          )}
          {!checking && (!info?.updateAvailable || error) && (
            <button
              type="button"
              className="shell-pill-secondary kv-rect-btn"
              onClick={() => void runCheck(betaEnabled)}
            >
              <ArrowSyncRegular />
              <span>{error ? "Retry" : "Check Again"}</span>
            </button>
          )}
        </div>

        <div className="tl-update-footer-right">
          {!checking && info?.updateAvailable && info.isStore && (
            <button
              type="button"
              className="primary-btn compact-btn"
              onClick={() =>
                void downloadClient.openExternalUrl(info.storeUrl || APP_CONFIG.msStoreUrl)
              }
            >
              <OpenRegular />
              <span>Open Microsoft Store</span>
            </button>
          )}
          {!checking && info?.updateAvailable && !info.isStore && info.downloadUrl && (
            <button
              type="button"
              className="primary-btn compact-btn"
              disabled={installing}
              onClick={() => void handleInstall()}
            >
              <ArrowDownloadRegular />
              <span>{installing ? "Updating..." : "Download & Install"}</span>
            </button>
          )}
          <button
            type="button"
            className="shell-pill-secondary kv-rect-btn"
            disabled={installing}
            onClick={onClose}
          >
            <span>
              {info?.updateAvailable ? "Later" : checking ? "Cancel" : "OK"}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
