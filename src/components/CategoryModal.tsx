import { useEffect, useRef, useState } from "react";
import {
  AppsRegular,
  DismissRegular,
  DocumentTextRegular,
  FolderOpenRegular,
  FolderRegular,
  FolderZipRegular,
  ImageRegular,
  MusicNote2Regular,
  VideoClipRegular,
} from "@fluentui/react-icons";
import { downloadClient } from "../services/downloadClient";
import type { CategoryDef, CategoryIconId } from "../types";

interface CategoryModalProps {
  open: boolean;
  initialCategory: CategoryDef | null;
  defaultDownloadDir: string;
  onClose: () => void;
  onSave: (cat: CategoryDef) => void;
}

export function renderCategoryIconById(icon: CategoryIconId) {
  switch (icon) {
    case "bolt":
      return <AppsRegular />;
    case "archive":
      return <FolderZipRegular />;
    case "document":
      return <DocumentTextRegular />;
    case "video":
      return <VideoClipRegular />;
    case "photo":
      return <ImageRegular />;
    case "audio":
      return <MusicNote2Regular />;
    case "folder":
      return <FolderRegular />;
  }
}

function inferIconFromCategory(label: string, extensions: string[]): CategoryIconId {
  const lower = label.toLowerCase();
  const extSet = new Set(extensions);
  if (
    lower.includes("video") ||
    lower.includes("movie") ||
    ["mp4", "mkv", "webm", "mov", "avi"].some((e) => extSet.has(e))
  ) {
    return "video";
  }
  if (
    lower.includes("music") ||
    lower.includes("audio") ||
    lower.includes("rhythm") ||
    ["mp3", "flac", "wav", "aac", "ogg", "m4a"].some((e) => extSet.has(e))
  ) {
    return "audio";
  }
  if (
    lower.includes("pic") ||
    lower.includes("image") ||
    lower.includes("photo") ||
    ["png", "jpg", "jpeg", "webp", "gif", "svg"].some((e) => extSet.has(e))
  ) {
    return "photo";
  }
  if (
    lower.includes("zip") ||
    lower.includes("archive") ||
    lower.includes("compress") ||
    ["zip", "7z", "rar", "tar", "gz", "iso"].some((e) => extSet.has(e))
  ) {
    return "archive";
  }
  if (
    lower.includes("doc") ||
    lower.includes("book") ||
    lower.includes("pdf") ||
    ["pdf", "doc", "docx", "txt", "md", "xls", "xlsx"].some((e) => extSet.has(e))
  ) {
    return "document";
  }
  if (
    lower.includes("prog") ||
    lower.includes("app") ||
    lower.includes("soft") ||
    ["exe", "msi", "msix", "dmg", "deb"].some((e) => extSet.has(e))
  ) {
    return "bolt";
  }
  return "folder";
}

function buildDefaultCategoryPath(baseDir: string, catName: string): string {
  const base = (baseDir || "").replace(/[\\/]+$/, "");
  const cleanName = catName.trim().replace(/[<>:"/\\|?*]+/g, "") || "Category";
  return base ? `${base}\\${cleanName}` : cleanName;
}

export default function CategoryModal({
  open,
  initialCategory,
  defaultDownloadDir,
  onClose,
  onSave,
}: CategoryModalProps) {
  const [label, setLabel] = useState("");
  const [extText, setExtText] = useState("");
  const [saveDir, setSaveDir] = useState("");
  const [customDirTouched, setCustomDirTouched] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    if (initialCategory) {
      setLabel(initialCategory.label);
      setExtText(initialCategory.extensions.join(", "));
      const initialPath =
        initialCategory.saveDir?.trim() ||
        buildDefaultCategoryPath(defaultDownloadDir, initialCategory.label);
      setSaveDir(initialPath);
      setCustomDirTouched(Boolean(initialCategory.saveDir?.trim()));
    } else {
      setLabel("");
      setExtText("");
      setSaveDir(buildDefaultCategoryPath(defaultDownloadDir, ""));
      setCustomDirTouched(false);
    }
    setTimeout(() => inputRef.current?.focus(), 30);
  }, [open, initialCategory, defaultDownloadDir]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const defaultPathForCurrentLabel = buildDefaultCategoryPath(
    defaultDownloadDir,
    label,
  );

  const handleLabelChange = (nextLabel: string) => {
    setLabel(nextLabel);
    if (!customDirTouched) {
      setSaveDir(buildDefaultCategoryPath(defaultDownloadDir, nextLabel));
    }
  };

  const handleBrowse = async () => {
    const picked = await downloadClient.browseFolder(
      `Select Save Location for ${label.trim() || "Category"}`,
    );
    if (picked) {
      setSaveDir(picked);
      setCustomDirTouched(true);
    }
  };

  const handleResetDefaultDir = () => {
    setSaveDir(defaultPathForCurrentLabel);
    setCustomDirTouched(false);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanLabel = label.trim();
    if (!cleanLabel) return;
    const extensions = extText
      .split(/[,\s]+/)
      .map((s) => s.replace(/^\./, "").trim().toLowerCase())
      .filter(Boolean);

    const id =
      initialCategory?.id ??
      cleanLabel
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "") +
        "_" +
        Date.now().toString(36).slice(-4);

    const icon =
      initialCategory?.icon ?? inferIconFromCategory(cleanLabel, extensions);

    const resolvedSaveDir =
      saveDir.trim() || buildDefaultCategoryPath(defaultDownloadDir, cleanLabel);

    onSave({
      id,
      label: cleanLabel,
      icon,
      extensions,
      saveDir: resolvedSaveDir,
    });
    onClose();
  };

  const headerIcon = initialCategory?.icon ?? "folder";
  const isCustomDir =
    saveDir.trim().toLowerCase() !== defaultPathForCurrentLabel.toLowerCase();

  return (
    <div className="tl-modal-backdrop" onMouseDown={onClose}>
      <div
        className="tl-idmdlg fluent-card"
        style={{ width: 472 }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="tl-idmdlg-titlebar">
          <div className="tl-idmdlg-title-left">
            {renderCategoryIconById(headerIcon)}
            <span>{initialCategory ? "Edit Category" : "Add Category"}</span>
          </div>
          <button
            type="button"
            className="caption-btn"
            aria-label="Close"
            onClick={onClose}
          >
            <DismissRegular />
          </button>
        </div>

        <form
          autoComplete="off"
          className="tl-idmdlg-body"
          style={{ display: "flex", flexDirection: "column", gap: 13 }}
          onSubmit={handleSubmit}
        >
          <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
            <label style={{ fontSize: 12, color: "var(--on-surface-variant)" }}>
              Category Name
            </label>
            <input
              ref={inputRef}
              type="text"
              autoComplete="off"
              spellCheck={false}
              className="fluent-input"
              placeholder="e.g. Music, Disk Images, Code"
              value={label}
              onChange={(e) => handleLabelChange(e.target.value)}
              required
            />
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
            <label style={{ fontSize: 12, color: "var(--on-surface-variant)" }}>
              Supported File Extensions (comma separated)
            </label>
            <textarea
              className="fluent-input cat-ext-textarea"
              rows={3}
              placeholder="e.g. mp3, flac, wav, ogg"
              value={extText}
              onChange={(e) => setExtText(e.target.value)}
            />
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
              }}
            >
              <label style={{ fontSize: 12, color: "var(--on-surface-variant)" }}>
                Save Location
              </label>
              {isCustomDir && (
                <button
                  type="button"
                  className="cat-loc-reset-btn"
                  onClick={handleResetDefaultDir}
                >
                  Use Default
                </button>
              )}
            </div>
            <div className="cat-loc-row">
              <input
                type="text"
                autoComplete="off"
                spellCheck={false}
                className="fluent-input cat-loc-input"
                placeholder={defaultPathForCurrentLabel}
                value={saveDir}
                onChange={(e) => {
                  setSaveDir(e.target.value);
                  setCustomDirTouched(true);
                }}
              />
              <button
                type="button"
                className="shell-pill-secondary cat-loc-browse-btn"
                onClick={() => void handleBrowse()}
              >
                <FolderOpenRegular />
                <span>Browse</span>
              </button>
            </div>
            <span className="cat-loc-hint">
              Folder is created automatically if it does not exist.
            </span>
          </div>

          <div
            style={{
              display: "flex",
              justifyContent: "flex-end",
              gap: 8,
              paddingTop: 4,
            }}
          >
            <button
              type="button"
              className="shell-pill-secondary"
              onClick={onClose}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="primary-btn"
              disabled={!label.trim()}
            >
              {initialCategory ? "OK" : "Create"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
