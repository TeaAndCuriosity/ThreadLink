import { useEffect, useRef, useState } from "react";
import { LogicalSize } from "@tauri-apps/api/dpi";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { FolderRegular } from "@fluentui/react-icons";
import { downloadClient } from "../services/downloadClient";
import type { CategoryDef } from "../types";
import CustomSelect from "./CustomSelect";
import ErrorBanner from "./ErrorBanner";
import { CloseIcon, DownloadIcon, PasteIcon } from "./WinIcons";

interface AddUrlFormProps {
  downloadDir: string;
  categories: CategoryDef[];
  onCancel: () => void;
  onSubmitUrl: (
    url: string,
    categoryOverride?: string,
    customDir?: string,
  ) => Promise<void>;
}

function extractSafeClipboardUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048 || /[\s\r\n]/.test(trimmed)) {
    return null;
  }
  if (!/^https?:\/\//i.test(trimmed)) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    // Never auto-paste URLs containing embedded credentials/passwords
    if (parsed.username || parsed.password) {
      return null;
    }
    const host = parsed.hostname;
    if (!host || (!host.includes(".") && host !== "localhost")) {
      return null;
    }
    return trimmed;
  } catch {
    return null;
  }
}

export function AddUrlForm({
  downloadDir,
  categories,
  onCancel,
  onSubmitUrl,
}: AddUrlFormProps) {
  const [urlInput, setUrlInput] = useState("");
  const [saveTarget, setSaveTarget] = useState<string>("default");
  const [customDir, setCustomDir] = useState<string | undefined>(undefined);
  const [authExpanded, setAuthExpanded] = useState(false);
  const [saveMenuOpen, setSaveMenuOpen] = useState(false);
  const [login, setLogin] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const closingRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    const tryPrefillFromClipboard = async () => {
      try {
        const raw = await downloadClient.readClipboardText();
        if (cancelled) return;
        const safeUrl = extractSafeClipboardUrl(raw);
        if (safeUrl) {
          setUrlInput((prev) => (prev.trim() ? prev : safeUrl));
          window.setTimeout(() => {
            inputRef.current?.focus();
            inputRef.current?.select();
          }, 40);
          return;
        }
      } catch {
        // Ignore clipboard read errors
      }
      if (!cancelled) {
        window.setTimeout(() => inputRef.current?.focus(), 40);
      }
    };

    void tryPrefillFromClipboard();

    const onWindowFocus = () => {
      if (!inputRef.current?.value.trim()) {
        void tryPrefillFromClipboard();
      }
    };
    window.addEventListener("focus", onWindowFocus);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", onWindowFocus);
    };
  }, []);

  // Keep native Add New Download subwindow compact (238px) and expand cleanly when options/dropdown open
  useEffect(() => {
    if (closingRef.current || !("__TAURI_INTERNALS__" in window)) return;
    const win = getCurrentWindow();
    if (win.label !== "add-url") return;
    const errExtra = errorMsg
      ? Math.min(130, 36 + Math.ceil(errorMsg.length / 58) * 16)
      : 0;
    const h = saveMenuOpen
      ? 368
      : authExpanded
        ? 316 + errExtra
        : errorMsg
          ? 246 + errExtra
          : statusNote
            ? 262
            : 238;
    void win.setSize(new LogicalSize(520, h)).catch(() => {});
  }, [authExpanded, saveMenuOpen, statusNote, errorMsg]);

  const handlePaste = async () => {
    const txt = await downloadClient.readClipboardText();
    if (txt.trim()) setUrlInput(txt.trim());
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    let finalUrl = urlInput.trim();
    if (!finalUrl) return;

    if (authExpanded && login.trim()) {
      try {
        const parsed = new URL(finalUrl);
        parsed.username = login.trim();
        parsed.password = password;
        finalUrl = parsed.toString();
      } catch {
        // Keep raw URL
      }
    }

    setErrorMsg(null);
    setStatusNote("Checking link...");
    setBusy(true);
    try {
      await onSubmitUrl(
        finalUrl,
        saveTarget === "default" ? undefined : saveTarget,
        customDir,
      );
      closingRef.current = true;
      setUrlInput("");
      setCustomDir(undefined);
      setLogin("");
      setPassword("");
      setAuthExpanded(false);
      // In Tauri, open_subwindow("media-picker") or handleSmartUrlSubmit closes "add-url"
      // cleanly from Rust; only call onCancel() in browser modal mode to avoid double-closing HWND.
      if (!("__TAURI_INTERNALS__" in window)) {
        onCancel();
      }
    } catch (err) {
      if (!closingRef.current) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (!closingRef.current) {
        setBusy(false);
        setStatusNote(null);
      }
    }
  };

  const handleBrowseFolder = async () => {
    const picked = await downloadClient.browseFolder("Select Save Location");
    if (picked) {
      setCustomDir(picked);
    }
  };

  const saveOptions = [
    { value: "default", label: "Default Location" },
    ...categories.map((c) => ({
      value: c.id,
      label: c.label,
    })),
  ];

  const activeFolderLabel = customDir
    ? customDir
    : saveTarget === "default"
      ? downloadDir
      : `${downloadDir}\\${categories.find((c) => c.id === saveTarget)?.label ?? saveTarget}`;

  return (
    <form
      autoComplete="off"
      style={{ display: "flex", flexDirection: "column", gap: 10, paddingTop: 2 }}
      onSubmit={(e) => void handleSubmit(e)}
    >
      {/* URL Field */}
      <div className="win-field">
        <label htmlFor="tl-add-url" className="win-field-label">
          URL
        </label>
        <div className="kv-input-wrap">
          <input
            id="tl-add-url"
            ref={inputRef}
            type="url"
            name="tl_download_source_url"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            data-form-type="other"
            className="kv-input-bare"
            placeholder="Paste any file, video, playlist, or channel URL..."
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            required
          />
          <button
            type="button"
            className="kv-input-inside-btn"
            title="Paste from clipboard"
            onClick={() => void handlePaste()}
          >
            <PasteIcon />
          </button>
        </div>
      </div>

      {/* Save To + Modify Location Row */}
      <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <CustomSelect
              label="Save To"
              ariaLabel="Save To"
              value={saveTarget}
              options={saveOptions}
              onOpenChange={setSaveMenuOpen}
              onChange={(val) => {
                setSaveTarget(val);
                setCustomDir(undefined);
              }}
            />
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
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            fontSize: 11.5,
            color: "var(--on-surface-variant)",
            paddingLeft: 2,
          }}
        >
          <span
            style={{
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
            title={activeFolderLabel}
          >
            {activeFolderLabel}
          </span>
          {customDir && (
            <button
              type="button"
              className="tl-text-action"
              style={{ flexShrink: 0, fontSize: 11.5 }}
              onClick={() => setCustomDir(undefined)}
            >
              Reset
            </button>
          )}
        </div>
      </div>

      {authExpanded && (
        <div className="tl-idmdlg-auth-fields" style={{ marginTop: 2 }}>
          <label>
            <span>Login</span>
            <input
              type="text"
              autoComplete="off"
              spellCheck={false}
              className="fluent-input"
              value={login}
              onChange={(e) => setLogin(e.target.value)}
            />
          </label>
          <label>
            <span>Password</span>
            <input
              type="password"
              autoComplete="new-password"
              className="fluent-input"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
        </div>
      )}

      {statusNote && (
        <div style={{ fontSize: 12, color: "var(--primary)" }}>{statusNote}</div>
      )}

      {errorMsg && <ErrorBanner message={errorMsg} />}

      {/* Compact Footer Row: Expand Options on Left + Cancel / Download on Right */}
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 10,
          marginTop: "auto",
          paddingTop: 2,
        }}
      >
        <button
          type="button"
          className="tl-auth-toggle"
          onClick={() => setAuthExpanded((v) => !v)}
        >
          <span>{authExpanded ? "▾" : "▸"}</span>
          <span>{authExpanded ? "Hide options" : "More options"}</span>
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
            disabled={!urlInput.trim() || busy}
          >
            {busy ? "Checking..." : "Download"}
          </button>
        </div>
      </div>
    </form>
  );
}

interface AddUrlModalProps {
  open: boolean;
  downloadDir: string;
  categories: CategoryDef[];
  onClose: () => void;
  onSubmitUrl: (
    url: string,
    categoryOverride?: string,
    customDir?: string,
  ) => Promise<void>;
}

export default function AddUrlModal({
  open,
  downloadDir,
  categories,
  onClose,
  onSubmitUrl,
}: AddUrlModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="tl-modal-backdrop" onMouseDown={onClose}>
      <div
        className="tl-idmdlg fluent-card"
        style={{ width: 560 }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="tl-idmdlg-titlebar">
          <div className="tl-idmdlg-title-left">
            <DownloadIcon />
            <span>Add New Download</span>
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

        <div className="tl-idmdlg-body">
          <AddUrlForm
            downloadDir={downloadDir}
            categories={categories}
            onCancel={onClose}
            onSubmitUrl={onSubmitUrl}
          />
        </div>
      </div>
    </div>
  );
}
