import { useMemo } from "react";
import { CheckmarkCircleRegular, DismissRegular, PuzzlePieceRegular } from "@fluentui/react-icons";
import type { PostUpdateNotice } from "../types";
import { parseReleaseNotes } from "../utils/releaseNotes";

interface PostUpdateModalProps {
  notice: PostUpdateNotice | null;
  onOpenExtensions: () => void;
  onClose: () => void;
}

export default function PostUpdateModal({
  notice,
  onOpenExtensions,
  onClose,
}: PostUpdateModalProps) {
  const blocks = useMemo(
    () => parseReleaseNotes(notice?.releaseNotes || ""),
    [notice?.releaseNotes],
  );

  if (!notice) return null;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card tl-post-update-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="tl-post-update-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div className="tl-post-update-head-title">
            <CheckmarkCircleRegular
              style={{ width: 18, height: 18, color: "var(--accent)" }}
            />
            <span id="tl-post-update-title">
              Updated to Thread Link {notice.version}
            </span>
          </div>
          <button
            type="button"
            className="icon-btn-sm"
            aria-label="Close"
            onClick={onClose}
          >
            <DismissRegular />
          </button>
        </div>

        <div className="tl-post-update-body">
          <div className="tl-update-section-label">WHAT'S NEW IN THIS UPDATE</div>
          <div className="tl-release-card">
            {blocks.length > 0 ? (
              blocks.map((blk, i) =>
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
                {notice.releaseName || `Thread Link ${notice.version} is ready.`}
              </div>
            )}
          </div>

          {notice.extensionUpdated && (
            <div className="tl-ext-refresh-box">
              <div className="tl-ext-refresh-head">
                <PuzzlePieceRegular style={{ width: 16, height: 16, color: "var(--accent)" }} />
                <span>Refresh Browser Extensions</span>
              </div>
              <p className="tl-ext-refresh-copy">
                The Chrome/Edge and Firefox extension files were updated automatically on disk. Open{" "}
                <code>chrome://extensions</code> (or <code>about:debugging</code>) and click{" "}
                <strong>Reload</strong> on Thread Link so the browser uses the latest version.
              </p>
            </div>
          )}
        </div>

        <div className="tl-update-footer" style={{ paddingTop: 12 }}>
          <div className="tl-update-footer-left">
            {notice.extensionUpdated && (
              <button
                type="button"
                className="shell-pill-secondary kv-rect-btn"
                onClick={() => {
                  onClose();
                  onOpenExtensions();
                }}
              >
                <PuzzlePieceRegular />
                <span>Open Extensions Setup</span>
              </button>
            )}
          </div>
          <div className="tl-update-footer-right">
            <button
              type="button"
              className="primary-btn compact-btn"
              onClick={onClose}
            >
              <span>Got it</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
