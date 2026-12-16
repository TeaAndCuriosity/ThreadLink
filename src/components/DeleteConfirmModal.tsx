import { useEffect, useState } from "react";
import { DeleteRegular } from "@fluentui/react-icons";
import type { DownloadTask } from "../types";
import { cleanDownloadName, formatBytes } from "../utils/formatters";
import FluentCheckbox from "./FluentCheckbox";
import { CloseIcon } from "./WinIcons";

interface DeleteConfirmModalProps {
  tasks: DownloadTask[];
  onCancel: () => void;
  onConfirm: (deleteFromDisk: boolean) => Promise<void>;
}

export default function DeleteConfirmModal({
  tasks,
  onCancel,
  onConfirm,
}: DeleteConfirmModalProps) {
  const [deleteFromDisk, setDeleteFromDisk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const hasDiskFiles = tasks.some((t) => Boolean(t.savePath));
  const count = tasks.length;

  useEffect(() => {
    setDeleteFromDisk(false);
    setErrorMsg(null);
  }, [count]);

  useEffect(() => {
    if (count === 0) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [count, onCancel]);

  if (count === 0) return null;

  const single = count === 1 ? tasks[0] : null;
  const totalSize = tasks.reduce(
    (sum, t) => sum + (t.totalBytes || t.downloadedBytes || 0),
    0,
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setBusy(true);
    try {
      await onConfirm(deleteFromDisk && hasDiskFiles);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="tl-modal-backdrop" onMouseDown={onCancel}>
      <form
        className="tl-idmdlg fluent-card"
        style={{ width: 440, maxWidth: "92vw" }}
        onMouseDown={(e) => e.stopPropagation()}
        onSubmit={(e) => void handleSubmit(e)}
      >
        <div className="tl-idmdlg-titlebar">
          <div className="tl-idmdlg-title-left">
            <DeleteRegular style={{ width: 16, height: 16 }} />
            <span>
              {count === 1 ? "Delete Download" : `Delete ${count} Downloads`}
            </span>
          </div>
          <button
            type="button"
            className="caption-btn"
            aria-label="Close"
            onClick={onCancel}
          >
            <CloseIcon />
          </button>
        </div>

        <div className="tl-idmdlg-body" style={{ gap: 12 }}>
          <div style={{ fontSize: 13, color: "var(--on-surface)", lineHeight: "19px" }}>
            {single ? (
              <>
                Remove <strong>{cleanDownloadName(single.fileName)}</strong>
                {totalSize > 0 ? ` (${formatBytes(totalSize)})` : ""} from the
                download list?
              </>
            ) : (
              <>
                Remove <strong>{count} selected downloads</strong>
                {totalSize > 0 ? ` (${formatBytes(totalSize)})` : ""} from the
                download list?
              </>
            )}
          </div>

          {hasDiskFiles && (
            <div className="del-disk-box">
              <button
                type="button"
                className="cfi-remember-btn"
                style={{ color: "var(--on-surface)", fontSize: 12.5 }}
                onClick={() => setDeleteFromDisk((v) => !v)}
              >
                <FluentCheckbox checked={deleteFromDisk} size="sm" />
                <span>
                  Also permanently delete{" "}
                  {count === 1 ? "downloaded file" : "downloaded files"} from disk
                </span>
              </button>
              {deleteFromDisk && (
                <div className="del-disk-warn">
                  This permanently deletes the file{count === 1 ? "" : "s"} from
                  your computer and cannot be undone.
                </div>
              )}
            </div>
          )}

          {errorMsg && (
            <div style={{ fontSize: 12, color: "var(--error)" }}>{errorMsg}</div>
          )}

          <div
            style={{
              display: "flex",
              justifyContent: "flex-end",
              gap: 8,
              marginTop: 4,
            }}
          >
            <button
              type="button"
              className="shell-pill-secondary kv-rect-btn"
              onClick={onCancel}
              disabled={busy}
            >
              Cancel
            </button>
            <button
              type="submit"
              className={`primary-btn compact-btn ${deleteFromDisk ? "is-danger-solid" : ""}`}
              disabled={busy}
            >
              {busy
                ? "Deleting..."
                : deleteFromDisk
                  ? "Delete Permanently"
                  : "OK"}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
