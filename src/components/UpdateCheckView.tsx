import { useCallback, useEffect, useMemo, useState } from "react";
import { emit, listen } from "@tauri-apps/api/event";
import { getCurrentWindow, LogicalSize } from "@tauri-apps/api/window";
import {
  ArrowDownloadRegular,
  ArrowRightRegular,
  ArrowSyncRegular,
  CheckmarkCircleRegular,
  OpenRegular,
  WarningRegular,
} from "@fluentui/react-icons";
import { APP_CONFIG } from "../config/appConfig";
import { downloadClient } from "../services/downloadClient";
import type { UpdateCheckResult, UpdateProgressPayload } from "../types";
import { formatBytes } from "../utils/formatters";
import { parseReleaseNotes } from "../utils/releaseNotes";
import BrandLogo from "./BrandLogo";
import ErrorBanner from "./ErrorBanner";

interface UpdateCheckViewProps {
  betaEnabled: boolean;
  initialInfo?: UpdateCheckResult | null;
  onClose: () => void;
}

export default function UpdateCheckView({
  betaEnabled,
  initialInfo = null,
  onClose,
}: UpdateCheckViewProps) {
  const [checking, setChecking] = useState(!initialInfo);
  const [info, setInfo] = useState<UpdateCheckResult | null>(initialInfo);
  const [error, setError] = useState<string | null>(null);
  const [installing, setInstalling] = useState(false);
  const [progress, setProgress] = useState<UpdateProgressPayload | null>(null);

  const runCheck = useCallback(async (useBeta: boolean) => {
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
  }, []);

  useEffect(() => {
    if (initialInfo) return;
    void runCheck(betaEnabled);
  }, [betaEnabled, initialInfo, runCheck]);

  // Adapt standalone Software Update window size: compact while checking or up-to-date,
  // expanded automatically when update details & release notes are present.
  useEffect(() => {
    if (!("__TAURI_INTERNALS__" in window)) return;
    const win = getCurrentWindow();
    if (win.label !== "update-check") return;
    if (info?.updateAvailable) {
      const targetH = installing
        ? 442
        : info.requiresReinstall || info.extensionUpdated
          ? 414
          : 386;
      void win.setSize(new LogicalSize(480, targetH));
    } else if (error) {
      void win.setSize(new LogicalSize(440, 232));
    } else {
      void win.setSize(new LogicalSize(440, 196));
    }
  }, [info, installing, error]);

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
      message: info?.requiresReinstall
        ? "Downloading installer package..."
        : "Downloading update package...",
    });
    try {
      await downloadClient.downloadAndInstallUpdate(betaEnabled);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setInstalling(false);
    }
  };

  const parsedNotes = useMemo(
    () => parseReleaseNotes(info?.releaseNotes || ""),
    [info?.releaseNotes],
  );

  const pct =
    progress && progress.totalBytes > 0
      ? Math.min(100, Math.round((progress.downloadedBytes / progress.totalBytes) * 100))
      : 0;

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
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div className="tl-update-status-block">
            <div className="tl-update-icon-ring is-error">
              <WarningRegular />
            </div>
            <div className="tl-update-status-copy">
              <div className="tl-update-heading">Could not check for updates</div>
            </div>
          </div>
          <ErrorBanner message={error} />
        </div>
      ) : info?.updateAvailable ? (
        <div className="tl-update-available-block">
          <div className="tl-update-hero">
            <BrandLogo size={38} />
            <div className="tl-update-hero-copy">
              <div className="tl-update-hero-title-row">
                <span className="tl-update-heading">Update Available</span>
                {info.requiresReinstall && (
                  <span className="tl-update-major-badge">Major Update</span>
                )}
              </div>
              <div className="tl-update-version-row">
                <span className="mono-sm">{info.currentVersion}</span>
                <ArrowRightRegular style={{ width: 13, height: 13 }} />
                <span className="mono-sm tl-update-target-ver">
                  {info.latestVersion}
                </span>
              </div>
              <div className="tl-update-meta-strip">
                <span>{info.isPrerelease ? "Public Beta" : "Stable"}</span>
                <span>|</span>
                <span>
                  {info.edition === "Portable" ? "Portable Edition" : `${info.edition} Edition`}
                </span>
                {info.assetSize > 0 && (
                  <>
                    <span>|</span>
                    <span>{formatBytes(info.assetSize)}</span>
                  </>
                )}
              </div>
            </div>
          </div>

          <div className="tl-update-section-label">
            WHAT'S NEW IN {info.latestVersion.toUpperCase()}
          </div>

          <div className="tl-release-card">
            {parsedNotes.length > 0 ? (
              parsedNotes.map((blk, i) =>
                blk.type === "heading" ? (
                  <div key={i} className="tl-release-heading">
                    {blk.text}
                  </div>
                ) : blk.type === "bullet" ? (
                  <div key={i} className="tl-release-bullet">
                    <span className="tl-release-dot" aria-hidden="true" />
                    <span>{blk.text}</span>
                  </div>
                ) : (
                  <div key={i} className="tl-release-text">
                    {blk.text}
                  </div>
                ),
              )
            ) : (
              <div className="tl-release-text">
                {info.releaseName || "New build ready to install."}
              </div>
            )}
          </div>

          {info.extensionUpdated && !info.isStore && (
            <div className="tl-update-hint-line">
              Browser extension files are included and will update automatically on disk.
            </div>
          )}

          {info.requiresReinstall && !info.isStore && (
            <div className="tl-update-hint-line">
              This release updates core components and will run Setup to complete installation.
            </div>
          )}

          {info.isStore && (
            <div className="tl-update-subtext">
              Microsoft Store builds receive updates through the Microsoft Store app.
            </div>
          )}

          {installing && progress && (
            <div className="tl-update-progress-wrap">
              <div className="tl-update-progress-meta">
                <span>
                  {progress.message}
                  {progress.totalBytes > 0 ? ` (${pct}%)` : ""}
                </span>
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
                    width: progress.totalBytes > 0 ? `${pct}%` : "35%",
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
              <span>Release Notes</span>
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
              <span>
                {installing
                  ? "Updating..."
                  : info.requiresReinstall
                    ? "Download & Reinstall"
                    : "Update Now"}
              </span>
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
