import { useEffect, useState } from "react";
import {
  AppGenericRegular,
  ArrowMoveRegular,
  CheckmarkCircleRegular,
  DismissRegular,
  FolderRegular,
  OpenRegular,
} from "@fluentui/react-icons";
import { downloadClient } from "../services/downloadClient";
import { cleanDownloadName, formatBytes, stripEmojis } from "../utils/formatters";
import FluentCheckbox from "./FluentCheckbox";

export const HIDE_COMPLETE_DLG_KEY = "threadlink_hide_complete_dlg_v1";

export interface CompletedDownloadNotice {
  taskId: string;
  fileName: string;
  url: string;
  savePath: string;
  totalBytes: number;
  batchCount?: number;
  failedCount?: number;
}

interface DownloadCompleteViewProps {
  notice: CompletedDownloadNotice;
  onClose: () => void;
  onMovedPath: (taskId: string, newPath: string) => Promise<void>;
}

export default function DownloadCompleteView({
  notice,
  onClose,
  onMovedPath,
}: DownloadCompleteViewProps) {
  const [savePath, setSavePath] = useState(notice.savePath);
  const [dontShowAgain, setDontShowAgain] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(HIDE_COMPLETE_DLG_KEY) === "true";
    } catch {
      return false;
    }
  });
  const [moving, setMoving] = useState(false);
  const [moveStatus, setMoveStatus] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    setSavePath(notice.savePath);
    setMoveStatus(null);
    setErrorMsg(null);
  }, [notice.taskId, notice.savePath]);

  const handleToggleDontShow = () => {
    const next = !dontShowAgain;
    setDontShowAgain(next);
    try {
      window.localStorage.setItem(HIDE_COMPLETE_DLG_KEY, next ? "true" : "false");
    } catch {
      // Ignore
    }
  };

  const handleMoveFile = async () => {
    if (!savePath) return;
    setErrorMsg(null);
    const destDir = await downloadClient.browseFolder(
      "Move Downloaded File To Folder",
    );
    if (!destDir) return;
    setMoving(true);
    try {
      const nextPath = await downloadClient.moveDownloadedFile(savePath, destDir);
      setSavePath(nextPath);
      await onMovedPath(notice.taskId, nextPath);
      setMoveStatus("File moved successfully");
      setTimeout(() => setMoveStatus(null), 2600);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setMoving(false);
    }
  };

  const isBatch = (notice.batchCount ?? 1) > 1 || (notice.failedCount ?? 0) > 0;
  const displayName = cleanDownloadName(notice.fileName);
  const displayPath = savePath ? stripEmojis(savePath) : displayName;
  const formattedBytes =
    notice.totalBytes > 0
      ? `${formatBytes(notice.totalBytes)} (${notice.totalBytes.toLocaleString()} bytes)`
      : "Completed";
  const batchSubtitle = (() => {
    const okCount = notice.batchCount ?? 1;
    const failCount = notice.failedCount ?? 0;
    const sizeText = notice.totalBytes > 0 ? ` · ${formatBytes(notice.totalBytes)}` : "";
    if (failCount > 0) {
      return `${okCount} file${okCount === 1 ? "" : "s"} completed · ${failCount} failed${sizeText}`;
    }
    return `${okCount} files completed${sizeText}`;
  })();

  return (
    <div className="dc-root">
      {/* Top Status Summary */}
      <div className="dc-header-row">
        <div className="dc-icon-badge" aria-hidden="true">
          <FolderRegular className="dc-folder-glyph" />
          <CheckmarkCircleRegular className="dc-check-glyph" />
        </div>
        <div className="dc-header-copy">
          <div className="dc-title">
            {isBatch ? "All downloads complete" : "Download complete"}
          </div>
          <div className="dc-sub">
            {isBatch ? batchSubtitle : `Downloaded ${formattedBytes}`}
          </div>
        </div>
      </div>

      {/* Address & Saved As Fields */}
      <div className="dc-fields">
        <div className="win-field">
          <label htmlFor="dc-url" className="win-field-label">
            {isBatch ? "Last completed" : "Address"}
          </label>
          <input
            id="dc-url"
            type="text"
            readOnly
            className="fluent-input cfi-url-input"
            value={isBatch ? displayName : notice.url}
            title={isBatch ? displayName : notice.url}
            onFocus={(e) => e.currentTarget.select()}
          />
        </div>

        <div className="win-field">
          <label htmlFor="dc-path" className="win-field-label">
            {isBatch ? "Saved in" : "Saved as"}
          </label>
          <input
            id="dc-path"
            type="text"
            readOnly
            className="fluent-input"
            value={displayPath}
            title={displayPath}
            onFocus={(e) => e.currentTarget.select()}
          />
        </div>
      </div>

      {moveStatus && (
        <div style={{ fontSize: 12, color: "var(--accent)", fontWeight: 500 }}>
          {moveStatus}
        </div>
      )}
      {errorMsg && (
        <div style={{ fontSize: 12, color: "var(--error)" }}>{errorMsg}</div>
      )}

      {/* Primary Action Row */}
      <div className="dc-actions-row">
        {!isBatch && (
          <button
            type="button"
            className="primary-btn compact-btn tm-action-btn"
            disabled={!savePath}
            onClick={() => {
              void downloadClient.openFilePath(savePath);
              onClose();
            }}
          >
            <OpenRegular />
            <span>Open</span>
          </button>
        )}

        {!isBatch && (
          <button
            type="button"
            className="shell-pill-secondary kv-rect-btn tm-action-btn"
            disabled={!savePath}
            onClick={() => void downloadClient.openWithDialog(savePath)}
          >
            <AppGenericRegular />
            <span>Open with...</span>
          </button>
        )}

        <button
          type="button"
          className={
            isBatch
              ? "primary-btn compact-btn tm-action-btn"
              : "shell-pill-secondary kv-rect-btn tm-action-btn"
          }
          disabled={!savePath}
          onClick={() => {
            void downloadClient.openFolderPath(savePath);
            onClose();
          }}
        >
          <FolderRegular />
          <span>Open folder</span>
        </button>

        <button
          type="button"
          className="shell-pill-secondary kv-rect-btn tm-action-btn"
          style={{ marginLeft: "auto" }}
          onClick={onClose}
        >
          <DismissRegular />
          <span>Close</span>
        </button>
      </div>

      {/* Footer: Don't Show Again + Click-to-Move File Handle */}
      <div className="dc-footer-row">
        <button
          type="button"
          className="cfi-remember-btn"
          onClick={handleToggleDontShow}
        >
          <FluentCheckbox checked={dontShowAgain} size="sm" />
          <span>Don&apos;t show this dialog again</span>
        </button>

        {!isBatch && (
          <button
            type="button"
            className="shell-pill-secondary dc-move-btn"
            disabled={moving || !savePath}
            title="Move downloaded file to another folder"
            aria-label="Move downloaded file to another folder"
            onClick={() => void handleMoveFile()}
          >
            <ArrowMoveRegular />
            <span>{moving ? "Moving..." : "Move File"}</span>
          </button>
        )}
      </div>
    </div>
  );
}
