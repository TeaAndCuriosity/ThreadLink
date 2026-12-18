import { useEffect, useMemo, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { FolderRegular } from "@fluentui/react-icons";
import { getExtensionFromName, useFileTypeIcons } from "../hooks/useFileTypeIcons";
import { downloadClient, isTauriRuntime } from "../services/downloadClient";
import type { CategoryDef } from "../types";
import { cleanDownloadName, formatBytes } from "../utils/formatters";
import CustomSelect from "./CustomSelect";
import FluentCheckbox from "./FluentCheckbox";
import { DownloadIcon } from "./WinIcons";

export interface PendingConfirmDownload {
  url: string;
  fileName: string;
  title?: string;
  quality?: string;
  sizeBytes?: number;
  isMedia?: boolean;
  category?: string;
  referrer?: string;
  prefetchTaskId?: string;
  initialDir?: string;
}

export interface ConfirmedDownloadPayload {
  url: string;
  fileName: string;
  category: string;
  customDir?: string;
  quality?: string;
  isMedia: boolean;
  startImmediately: boolean;
  sizeBytes?: number;
  prefetchTaskId?: string;
  referrer?: string;
}

const CATEGORY_DIRS_KEY = "threadlink_cat_dirs_v1";

function loadSavedCategoryDirs(): Record<string, string> {
  try {
    const raw = window.localStorage.getItem(CATEGORY_DIRS_KEY);
    if (!raw) return {};
    return JSON.parse(raw) as Record<string, string>;
  } catch {
    return {};
  }
}

function saveCategoryDir(catId: string, dir: string): void {
  try {
    const map = loadSavedCategoryDirs();
    map[catId] = dir;
    window.localStorage.setItem(CATEGORY_DIRS_KEY, JSON.stringify(map));
  } catch {
    // Ignore
  }
}

function formatQualityBadge(quality?: string): string {
  if (!quality) return "";
  const q = quality.toLowerCase();
  if (q === "best") return "Best HD";
  if (q === "mp3") return "MP3 Audio";
  if (q === "mp3_320") return "MP3 320k";
  if (q === "m4a") return "M4A Audio";
  if (q === "flac") return "FLAC Lossless";
  if (q === "wav") return "WAV Audio";
  if (q === "opus") return "OPUS Audio";
  if (q === "ogg") return "OGG Audio";
  if (q.includes(":")) {
    const [res, cont] = q.split(":");
    return `${res === "best" ? "Best HD" : res} ${(cont || "mp4").toUpperCase()}`;
  }
  if (q.endsWith("p")) return `${q} MP4`;
  return quality.toUpperCase();
}

interface ConfirmDownloadViewProps {
  pending: PendingConfirmDownload;
  downloadDir: string;
  categories: CategoryDef[];
  onCancel: () => void;
  onConfirm: (payload: ConfirmedDownloadPayload) => Promise<void>;
}

export default function ConfirmDownloadView({
  pending,
  downloadDir,
  categories,
  onCancel,
  onConfirm,
}: ConfirmDownloadViewProps) {
  const initialCleanName = useMemo(
    () => cleanDownloadName(pending.fileName || pending.title || "download"),
    [pending.fileName, pending.title],
  );

  const inferredCategory = useMemo(() => {
    if (pending.category) return pending.category;
    if (
      pending.quality &&
      ["mp3", "mp3_320", "m4a", "flac", "wav", "opus", "ogg"].includes(
        pending.quality.toLowerCase(),
      )
    ) {
      return "rhythm";
    }
    const ext = getExtensionFromName(initialCleanName);
    const matched = categories.find((c) => c.extensions.includes(ext));
    if (matched) return matched.id;
    if (pending.isMedia) return "videos";
    return "other";
  }, [pending.category, pending.quality, pending.isMedia, initialCleanName, categories]);

  const [fileName, setFileName] = useState(initialCleanName);
  const [category, setCategory] = useState(inferredCategory);
  const [customDir, setCustomDir] = useState<string | undefined>(() => {
    const catSave = categories.find((c) => c.id === inferredCategory)?.saveDir?.trim();
    if (catSave) return catSave;
    const saved = loadSavedCategoryDirs();
    return saved[inferredCategory];
  });
  const [rememberDir, setRememberDir] = useState(false);
  const [description, setDescription] = useState("");
  const [sizeBytes, setSizeBytes] = useState<number>(pending.sizeBytes ?? 0);
  const [probingSize, setProbingSize] = useState(false);
  const [prefetchPct, setPrefetchPct] = useState<number>(0);
  const [busy, setBusy] = useState(false);

  // Sync if a fresh pending download arrives while window is already open
  useEffect(() => {
    setFileName(initialCleanName);
    setCategory(inferredCategory);
    const catSave = categories.find((c) => c.id === inferredCategory)?.saveDir?.trim();
    const saved = loadSavedCategoryDirs();
    setCustomDir(catSave || saved[inferredCategory]);
    setRememberDir(false);
    setDescription("");
    setSizeBytes(pending.sizeBytes ?? 0);
    setPrefetchPct(0);
  }, [pending.url, initialCleanName, inferredCategory, pending.sizeBytes, categories]);

  // Show live background pre-download progress while the user reviews Download File Info
  useEffect(() => {
    if (!isTauriRuntime() || !pending.prefetchTaskId) return;
    let unsub: (() => void) | undefined;
    void listen<{
      taskId: string;
      pct: number;
      totalBytes: number;
    }>("confirm://prefetch-progress", (e) => {
      if (e.payload.taskId !== pending.prefetchTaskId) return;
      if (e.payload.pct > 0) setPrefetchPct(e.payload.pct);
      if (e.payload.totalBytes > 0) setSizeBytes(e.payload.totalBytes);
    }).then((fn) => {
      unsub = fn;
    });
    return () => {
      unsub?.();
    };
  }, [pending.prefetchTaskId]);

  // Background probe size for direct HTTP files when size wasn't supplied by browser
  useEffect(() => {
    if (pending.isMedia || (pending.sizeBytes && pending.sizeBytes > 0)) return;
    let alive = true;
    setProbingSize(true);
    void downloadClient
      .probeUrl(pending.url)
      .then((res) => {
        if (!alive) return;
        if (res.totalBytes > 0) setSizeBytes(res.totalBytes);
        if (!pending.fileName && res.fileName) {
          setFileName(cleanDownloadName(res.fileName));
        }
      })
      .catch(() => {})
      .finally(() => {
        if (alive) setProbingSize(false);
      });
    return () => {
      alive = false;
    };
  }, [pending.url, pending.isMedia, pending.sizeBytes, pending.fileName]);

  const osIcons = useFileTypeIcons([fileName]);
  const ext = getExtensionFromName(fileName);
  const osIcon = ext ? osIcons[ext] : "";

  const activeCategoryDef = categories.find((c) => c.id === category);
  const activeCategoryLabel = activeCategoryDef?.label ?? "Other";

  const activeFolderPath = useMemo(() => {
    if (customDir) return customDir;
    const base = downloadDir.replace(/[\\/]+$/, "");
    return `${base}\\${activeCategoryLabel}`;
  }, [customDir, downloadDir, activeCategoryLabel]);

  const handleCategoryChange = (nextCat: string) => {
    setCategory(nextCat);
    const catSave = categories.find((c) => c.id === nextCat)?.saveDir?.trim();
    const saved = loadSavedCategoryDirs();
    setCustomDir(catSave || saved[nextCat]);
  };

  const handleBrowseFolder = async () => {
    const picked = await downloadClient.browseFolder(
      `Select Save Location for ${activeCategoryLabel}`,
    );
    if (picked) {
      setCustomDir(picked);
    }
  };

  const handleSubmit = async (startImmediately: boolean) => {
    const cleaned = cleanDownloadName(fileName.trim() || initialCleanName);
    if (!cleaned) return;
    if (rememberDir && customDir) {
      saveCategoryDir(category, customDir);
    }
    setBusy(true);
    try {
      await onConfirm({
        url: pending.url,
        fileName: cleaned,
        category,
        customDir: customDir || undefined,
        quality: pending.quality,
        isMedia: Boolean(pending.isMedia),
        startImmediately,
        sizeBytes: sizeBytes > 0 ? sizeBytes : undefined,
        prefetchTaskId: pending.prefetchTaskId,
        referrer: pending.referrer,
      });
    } finally {
      setBusy(false);
    }
  };

  const qualityBadge = formatQualityBadge(pending.quality);

  return (
    <form
      autoComplete="off"
      className="cfi-root"
      onSubmit={(e) => {
        e.preventDefault();
        void handleSubmit(true);
      }}
    >
      {/* Top Info Section: URL + File Name on Left, Native File Icon + Size Card on Right */}
      <div className="cfi-top-grid">
        <div className="cfi-fields-col">
          <div className="win-field">
            <label htmlFor="cfi-url" className="win-field-label">
              URL
            </label>
            <input
              id="cfi-url"
              type="text"
              readOnly
              className="fluent-input cfi-url-input"
              value={pending.url}
              title={pending.url}
              onFocus={(e) => e.currentTarget.select()}
            />
          </div>

          <div className="win-field">
            <label htmlFor="cfi-name" className="win-field-label">
              File Name
            </label>
            <input
              id="cfi-name"
              type="text"
              autoComplete="off"
              spellCheck={false}
              className="fluent-input"
              value={fileName}
              onChange={(e) => setFileName(e.target.value)}
              required
            />
          </div>
        </div>

        <div className="cfi-preview-card">
          <div className="cfi-icon-box">
            {osIcon ? (
              <img src={osIcon} alt="" className="cfi-os-icon" />
            ) : (
              <DownloadIcon className="cfi-fallback-icon" />
            )}
          </div>
          <div className="cfi-size-val">
            {sizeBytes > 0
              ? formatBytes(sizeBytes)
              : probingSize
                ? "Checking..."
                : qualityBadge || (ext ? `${ext.toUpperCase()} File` : "Ready")}
          </div>
          {qualityBadge && sizeBytes > 0 && (
            <div className="cfi-quality-sub">{qualityBadge}</div>
          )}
          {!qualityBadge && ext && (
            <div className="cfi-quality-sub">{ext.toUpperCase()}</div>
          )}
          {prefetchPct > 0 && (
            <div
              style={{
                fontSize: 10.5,
                color: "var(--accent)",
                fontWeight: 500,
              }}
            >
              {prefetchPct}% buffered
            </div>
          )}
        </div>
      </div>

      {/* Category & Save To Location */}
      <div className="cfi-save-section">
        <div className="cfi-save-row">
          <div style={{ width: 175, flexShrink: 0 }}>
            <CustomSelect
              label="Category"
              ariaLabel="Category"
              value={category}
              options={[
                ...categories.map((c) => ({ value: c.id, label: c.label })),
                ...(categories.some((c) => c.id === "other")
                  ? []
                  : [{ value: "other", label: "Other" }]),
              ]}
              onChange={handleCategoryChange}
            />
          </div>

          <div className="win-field" style={{ flex: 1, minWidth: 0 }}>
            <label className="win-field-label">Save Folder</label>
            <div className="cfi-path-box" title={activeFolderPath}>
              <span>{activeFolderPath}</span>
            </div>
          </div>

          <button
            type="button"
            className="shell-pill-secondary kv-rect-btn"
            style={{ height: 36, flexShrink: 0 }}
            onClick={() => void handleBrowseFolder()}
            title="Choose custom destination folder"
          >
            <FolderRegular style={{ width: 15, height: 15 }} />
            <span>Modify</span>
          </button>
        </div>

        <div className="cfi-remember-row">
          <button
            type="button"
            className="cfi-remember-btn"
            onClick={() => setRememberDir((v) => !v)}
            disabled={!customDir}
          >
            <FluentCheckbox checked={rememberDir} size="sm" />
            <span>Remember this folder for &ldquo;{activeCategoryLabel}&rdquo; category</span>
          </button>
          {customDir && (
            <button
              type="button"
              className="tl-text-action"
              style={{ fontSize: 11.5 }}
              onClick={() => {
                setCustomDir(undefined);
                setRememberDir(false);
              }}
            >
              Reset default
            </button>
          )}
        </div>
      </div>

      {/* Optional Description */}
      <div className="win-field">
        <label htmlFor="cfi-desc" className="win-field-label">
          Description (optional)
        </label>
        <input
          id="cfi-desc"
          type="text"
          autoComplete="off"
          className="fluent-input"
          placeholder="Add a note for this download..."
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
      </div>

      {/* Footer Actions */}
      <div className="cfi-footer">
        <button
          type="button"
          className="shell-pill-secondary kv-rect-btn"
          disabled={busy || !fileName.trim()}
          onClick={() => void handleSubmit(false)}
        >
          Download Later
        </button>

        <div style={{ display: "flex", gap: 8 }}>
          <button
            type="button"
            className="shell-pill-secondary kv-rect-btn"
            onClick={onCancel}
          >
            Cancel
          </button>
          <button
            type="submit"
            className="primary-btn compact-btn"
            disabled={busy || !fileName.trim()}
          >
            {busy ? "Starting..." : "Start Download"}
          </button>
        </div>
      </div>
    </form>
  );
}
