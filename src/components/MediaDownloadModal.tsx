import { useEffect, useMemo, useState } from "react";
import type { DownloadTask, MediaEntry, MediaIndexResult } from "../types";
import { cleanDownloadName } from "../utils/formatters";
import CustomSelect from "./CustomSelect";
import FluentCheckbox from "./FluentCheckbox";
import { CheckIcon, CloseIcon, VideoFileIcon } from "./WinIcons";

function normalizeMediaUrlKey(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    if (u.hostname.includes("youtube.com") && u.pathname === "/watch") {
      const v = u.searchParams.get("v");
      if (v) return `yt:${v}`;
    }
    if (u.hostname === "youtu.be" && u.pathname.length > 1) {
      return `yt:${u.pathname.slice(1).split("/")[0]}`;
    }
    u.searchParams.delete("list");
    u.searchParams.delete("index");
    return `${u.hostname.toLowerCase()}${u.pathname}${u.search}`.replace(/\/+$/, "");
  } catch {
    return rawUrl.trim().toLowerCase();
  }
}

function readCompletedSets(): { urls: Set<string>; titles: Set<string> } {
  const urls = new Set<string>();
  const titles = new Set<string>();
  try {
    const raw = window.localStorage.getItem("threadlink_tasks_v1");
    if (!raw) return { urls, titles };
    const parsed = JSON.parse(raw) as DownloadTask[];
    if (!Array.isArray(parsed)) return { urls, titles };
    for (const t of parsed) {
      if (t?.status !== "completed") continue;
      if (t.url) urls.add(normalizeMediaUrlKey(t.url));
      if (t.fileName) {
        const stem = cleanDownloadName(t.fileName.replace(/\.[^.]+$/, ""), 90).toLowerCase();
        if (stem) titles.add(stem);
      }
    }
  } catch {
    // Ignore parse errors
  }
  return { urls, titles };
}

interface MediaDownloadPanelProps {
  result: MediaIndexResult;
  loading: boolean;
  onClose: () => void;
  onSwitchScope: (singleOnly: boolean) => Promise<void>;
  onDownload: (entries: MediaEntry[], quality: string) => Promise<void>;
}

function formatDuration(secs: number): string {
  if (!secs || secs <= 0) return "—";
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = secs % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function MediaDownloadPanel({
  result,
  loading,
  onClose,
  onSwitchScope,
  onDownload,
}: MediaDownloadPanelProps) {
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [formatMode, setFormatMode] = useState<"video" | "audio">("video");
  const [quality, setQuality] = useState<string>("best");
  const [busy, setBusy] = useState(false);

  const downloadedIdSet = useMemo(() => {
    const { urls, titles } = readCompletedSets();
    const out = new Set<string>();
    for (const e of result.entries) {
      const urlKey = normalizeMediaUrlKey(e.url);
      const titleKey = cleanDownloadName(e.title, 90).toLowerCase();
      if (urls.has(urlKey) || (titleKey && titles.has(titleKey))) {
        out.add(e.id);
      }
    }
    return out;
  }, [result]);

  useEffect(() => {
    const isPlaylist = result.kind === "playlist" || result.entries.length > 1;
    if (isPlaylist) {
      setSelectedIds(
        new Set(
          result.entries
            .filter((e) => !downloadedIdSet.has(e.id))
            .map((e) => e.id),
        ),
      );
    } else {
      setSelectedIds(new Set(result.entries.map((e) => e.id)));
    }
    setFormatMode("video");
    if (result.kind === "video" && result.availableHeights.length > 0) {
      const top = result.availableHeights[0];
      if (top >= 2160) setQuality("2160p");
      else if (top >= 1080) setQuality("1080p");
      else setQuality("best");
    } else {
      setQuality("best");
    }
  }, [result, downloadedIdSet]);

  const selectedEntries = useMemo(
    () => result.entries.filter((e) => selectedIds.has(e.id)),
    [result, selectedIds],
  );

  const qualityOptions = useMemo(() => {
    if (formatMode === "audio") {
      return [
        { value: "mp3", label: "MP3 — Best Audio Quality" },
        { value: "m4a", label: "M4A — AAC Audio" },
      ];
    }
    const heights = result.availableHeights ?? [2160, 1440, 1080, 720, 480];
    return [
      { value: "best", label: "Best Available (Auto Max)" },
      ...heights
        .filter((h) => [2160, 1440, 1080, 720, 480, 360].includes(h))
        .map((h) => ({
          value: `${h}p`,
          label:
            h === 2160
              ? "4K Ultra HD (2160p)"
              : h === 1440
                ? "2K QHD (1440p)"
                : h === 1080
                  ? "Full HD (1080p)"
                  : `HD / SD (${h}p)`,
        })),
    ];
  }, [formatMode, result]);

  useEffect(() => {
    if (formatMode === "audio" && quality !== "mp3" && quality !== "m4a") {
      setQuality("mp3");
    } else if (
      formatMode === "video" &&
      (quality === "mp3" || quality === "m4a")
    ) {
      setQuality("best");
    }
  }, [formatMode, quality]);

  const isCollection = result.kind === "playlist" || result.entries.length > 1;
  const hasListParam =
    result.sourceUrl.includes("list=") && result.sourceUrl.includes("v=");
  const firstThumb = result.entries[0]?.thumbnail;

  const toggleAll = () => {
    if (selectedIds.size === result.entries.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(result.entries.map((e) => e.id)));
    }
  };

  const handleConfirm = async () => {
    if (selectedEntries.length === 0) return;
    setBusy(true);
    try {
      await onDownload(selectedEntries, quality);
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 12,
        flex: 1,
        minHeight: 0,
      }}
    >
      {/* Header summary with thumbnail */}
      <div
        style={{
          display: "flex",
          gap: 12,
          alignItems: "center",
          padding: 10,
          borderRadius: "var(--r-ctrl)",
          background: "var(--surface-low)",
          border: "1px solid var(--outline-variant)",
        }}
      >
        {firstThumb && (
          <img
            src={firstThumb}
            alt=""
            style={{
              width: 96,
              height: 54,
              objectFit: "cover",
              borderRadius: "var(--r-sm)",
              flexShrink: 0,
            }}
          />
        )}
        <div style={{ flex: 1, minWidth: 0 }}>
          <div
            style={{
              fontWeight: 600,
              fontSize: 13.5,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {cleanDownloadName(result.title)}
          </div>
          <div
            style={{
              fontSize: 12,
              color: "var(--on-surface-variant)",
              marginTop: 2,
            }}
          >
            {result.uploader ? `${result.uploader} · ` : ""}
            {isCollection
              ? `${result.entries.length} videos found`
              : (result.entries[0]?.durationSecs ?? 0) > 0
                ? `Duration: ${formatDuration(result.entries[0].durationSecs)}`
                : "Video Ready · Choose quality"}
          </div>
        </div>
      </div>

      {/* Prompt if link belongs to both a single video AND a playlist */}
      {hasListParam && (
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 8,
            padding: "8px 10px",
            borderRadius: "var(--r-ctrl)",
            background: "var(--secondary-container)",
            fontSize: 12,
          }}
        >
          <span>This link belongs to a playlist. Choose what to download:</span>
          <div style={{ display: "flex", gap: 6 }}>
            <button
              type="button"
              className={`settings-seg-btn ${!isCollection ? "is-active" : ""}`}
              disabled={loading}
              onClick={() => void onSwitchScope(true)}
            >
              Single Video
            </button>
            <button
              type="button"
              className={`settings-seg-btn ${isCollection ? "is-active" : ""}`}
              disabled={loading}
              onClick={() => void onSwitchScope(false)}
            >
              Whole Playlist
            </button>
          </div>
        </div>
      )}

      {/* Format & Quality Controls */}
      <div
        style={{
          display: "flex",
          gap: 10,
          alignItems: "center",
          justifyContent: "space-between",
        }}
      >
        <div className="settings-segmented">
          <button
            type="button"
            className={`settings-seg-btn ${
              formatMode === "video" ? "is-active" : ""
            }`}
            onClick={() => setFormatMode("video")}
          >
            Video (MP4)
          </button>
          <button
            type="button"
            className={`settings-seg-btn ${
              formatMode === "audio" ? "is-active" : ""
            }`}
            onClick={() => setFormatMode("audio")}
          >
            Audio Only
          </button>
        </div>

        {isCollection && (
          <div style={{ display: "flex", gap: 8, alignItems: "center", flex: 1 }}>
            <div style={{ flex: 1 }}>
              <CustomSelect
                ariaLabel="Quality"
                value={quality}
                options={qualityOptions}
                onChange={setQuality}
              />
            </div>
            <button
              type="button"
              className="shell-pill-secondary kv-rect-btn"
              onClick={toggleAll}
            >
              {selectedIds.size === result.entries.length
                ? "Deselect All"
                : "Select All"}
            </button>
          </div>
        )}
      </div>

      {/* Single-Video Direct Quality List (no raw HTML radios) */}
      {!isCollection && (
        <div
          style={{
            border: "1px solid var(--outline-variant)",
            borderRadius: "var(--r-ctrl)",
            overflowY: "auto",
            maxHeight: 230,
          }}
        >
          {qualityOptions.map((opt) => {
            const active = quality === opt.value;
            return (
              <div
                key={opt.value}
                role="button"
                tabIndex={0}
                onClick={() => setQuality(opt.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") setQuality(opt.value);
                }}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  padding: "8px 12px",
                  borderBottom: "1px solid var(--outline-variant)",
                  cursor: "pointer",
                  background: active
                    ? "var(--secondary-container)"
                    : "transparent",
                  fontSize: 12.5,
                  fontWeight: active ? 500 : 400,
                  color: active ? "var(--primary)" : "var(--on-surface)",
                }}
              >
                <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <span style={{ width: 16, display: "inline-flex", justifyContent: "center" }}>
                    {active ? <CheckIcon /> : null}
                  </span>
                  <span>{opt.label}</span>
                </span>
                <span
                  className="mono-sm"
                  style={{ color: "var(--on-surface-variant)" }}
                >
                  {formatMode === "audio" ? opt.value.toUpperCase() : "MP4"}
                </span>
              </div>
            );
          })}
        </div>
      )}

      {/* Selective Playlist / Channel List (click / Ctrl+click without raw checkboxes) */}
      {isCollection && (
        <div
          style={{
            flex: 1,
            minHeight: 160,
            overflowY: "auto",
            border: "1px solid var(--outline-variant)",
            borderRadius: "var(--r-ctrl)",
          }}
        >
          {result.entries.map((entry) => {
            const checked = selectedIds.has(entry.id);
            const alreadyDownloaded = downloadedIdSet.has(entry.id);
            return (
              <div
                key={entry.id}
                role="button"
                tabIndex={0}
                onClick={() => {
                  setSelectedIds((prev) => {
                    const next = new Set(prev);
                    if (next.has(entry.id)) next.delete(entry.id);
                    else next.add(entry.id);
                    return next;
                  });
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    setSelectedIds((prev) => {
                      const next = new Set(prev);
                      if (next.has(entry.id)) next.delete(entry.id);
                      else next.add(entry.id);
                      return next;
                    });
                  }
                }}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 10,
                  padding: "7px 10px",
                  borderBottom: "1px solid var(--outline-variant)",
                  cursor: "pointer",
                  background: checked ? "var(--surface-low)" : "transparent",
                  opacity: alreadyDownloaded && !checked ? 0.72 : 1,
                }}
              >
                <FluentCheckbox checked={checked} />
                <span
                  className="mono-sm"
                  style={{ width: 28, color: "var(--on-surface-variant)" }}
                >
                  #{entry.index}
                </span>
                {entry.thumbnail && (
                  <img
                    src={entry.thumbnail}
                    alt=""
                    style={{
                      width: 48,
                      height: 27,
                      objectFit: "cover",
                      borderRadius: "var(--r-sm)",
                      flexShrink: 0,
                    }}
                  />
                )}
                <span
                  style={{
                    flex: 1,
                    fontSize: 12,
                    fontWeight: 400,
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {cleanDownloadName(entry.title)}
                </span>
                {alreadyDownloaded && (
                  <span
                    style={{
                      fontSize: 10.5,
                      padding: "1px 6px",
                      borderRadius: 4,
                      border: "1px solid var(--outline-variant)",
                      background: "var(--surface-low)",
                      color: "var(--on-surface-variant)",
                      flexShrink: 0,
                    }}
                  >
                    Downloaded
                  </span>
                )}
                <span className="mono-sm">
                  {formatDuration(entry.durationSecs)}
                </span>
              </div>
            );
          })}
        </div>
      )}

      {/* Bottom Actions */}
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          paddingTop: 4,
        }}
      >
        <span style={{ fontSize: 12, color: "var(--on-surface-variant)" }}>
          {isCollection
            ? `${selectedEntries.length} of ${result.entries.length} selected${
                downloadedIdSet.size > 0
                  ? ` · ${downloadedIdSet.size} already downloaded`
                  : ""
              }`
            : "Automatically picks best matching quality"}
        </span>
        <div style={{ display: "flex", gap: 8 }}>
          <button
            type="button"
            className="shell-pill-secondary kv-rect-btn"
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            type="button"
            className="primary-btn compact-btn"
            disabled={selectedEntries.length === 0 || busy || loading}
            onClick={() => void handleConfirm()}
          >
            <CheckIcon />
            <span>
              {busy
                ? "Starting..."
                : isCollection
                  ? `Download (${selectedEntries.length})`
                  : "Download"}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}

interface MediaDownloadModalProps {
  open: boolean;
  result: MediaIndexResult | null;
  loading: boolean;
  onClose: () => void;
  onSwitchScope: (singleOnly: boolean) => Promise<void>;
  onDownload: (entries: MediaEntry[], quality: string) => Promise<void>;
}

export default function MediaDownloadModal({
  open,
  result,
  loading,
  onClose,
  onSwitchScope,
  onDownload,
}: MediaDownloadModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open || !result) return null;

  const isCollection = result.kind === "playlist" || result.entries.length > 1;

  return (
    <div className="tl-modal-backdrop" onMouseDown={onClose}>
      <div
        className="tl-idmdlg fluent-card"
        style={{
          width: isCollection ? 680 : 540,
          maxWidth: "94vw",
          maxHeight: "84vh",
          display: "flex",
          flexDirection: "column",
        }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="tl-idmdlg-titlebar">
          <div className="tl-idmdlg-title-left">
            <VideoFileIcon />
            <span>
              {isCollection ? "Download Playlist / Channel" : "Download Video"}
            </span>
          </div>
          <button
            type="button"
            className="caption-btn"
            aria-label="Close"
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </div>

        <div
          className="tl-idmdlg-body"
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 12,
            overflow: "visible",
            flex: 1,
            minHeight: 0,
          }}
        >
          <MediaDownloadPanel
            result={result}
            loading={loading}
            onClose={onClose}
            onSwitchScope={onSwitchScope}
            onDownload={onDownload}
          />
        </div>
      </div>
    </div>
  );
}
