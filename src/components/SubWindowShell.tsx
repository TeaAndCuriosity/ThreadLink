import { useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { downloadClient } from "../services/downloadClient";
import {
  CloseIcon,
  MaximizeIcon,
  MinimizeIcon,
  RestoreIcon,
} from "./WinIcons";

interface SubWindowShellProps {
  title: string;
  icon: React.ReactNode;
  children: React.ReactNode;
  padding?: number;
  onBeforeClose?: () => void;
}

export default function SubWindowShell({
  title,
  icon,
  children,
  padding = 14,
  onBeforeClose,
}: SubWindowShellProps) {
  const [isMaximized, setIsMaximized] = useState(false);
  const [sysMenu, setSysMenu] = useState<{ x: number; y: number } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const isTauri = "__TAURI_INTERNALS__" in window;

  useEffect(() => {
    if (!isTauri) return;
    const win = getCurrentWindow();
    win.isMaximized().then(setIsMaximized).catch(() => {});
    // Defer via setTimeout(0) instead of requestAnimationFrame because WebView2 pauses rAF
    // on hidden HWNDs; once React commits the DOM and layout, reveal immediately.
    const timer = window.setTimeout(() => {
      void downloadClient.revealWindow();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [isTauri]);

  useEffect(() => {
    if (!sysMenu) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setSysMenu(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSysMenu(null);
    };
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [sysMenu]);

  const toggleMax = async () => {
    setSysMenu(null);
    if (!isTauri) return;
    const win = getCurrentWindow();
    await win.toggleMaximize();
    setIsMaximized(await win.isMaximized());
  };

  return (
    <div className="app-shell">
      <header
        className="titlebar"
        data-tauri-drag-region
        onMouseDown={(e) => {
          if (!isTauri || e.button !== 0) return;
          const target = e.target as HTMLElement | null;
          if (target?.closest("button, a, input, .caption-controls")) return;
          if (e.detail === 2) {
            void toggleMax();
          } else {
            void getCurrentWindow().startDragging();
          }
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (isTauri) {
            void getCurrentWindow()
              .isMaximized()
              .then(setIsMaximized)
              .catch(() => {});
          }
          setSysMenu({ x: e.clientX, y: e.clientY });
        }}
      >
        <div className="titlebar-left" data-tauri-drag-region>
          <div className="titlebar-brand" data-tauri-drag-region>
            {icon}
            <span className="app-title" data-tauri-drag-region>
              {title}
            </span>
          </div>
        </div>
        <div className="titlebar-right">
          <div className="caption-controls">
            <button
              type="button"
              className="caption-btn"
              aria-label="Minimize"
              onClick={() => {
                if (isTauri) void getCurrentWindow().minimize();
              }}
            >
              <MinimizeIcon />
            </button>
            <button
              type="button"
              className="caption-btn"
              aria-label={isMaximized ? "Restore" : "Maximize"}
              onClick={() => void toggleMax()}
            >
              {isMaximized ? <RestoreIcon /> : <MaximizeIcon />}
            </button>
            <button
              type="button"
              className="caption-btn caption-close"
              aria-label="Close"
              onClick={() => {
                onBeforeClose?.();
                if (isTauri) void getCurrentWindow().close();
              }}
            >
              <CloseIcon />
            </button>
          </div>
        </div>
      </header>

      <div
        style={{
          flex: 1,
          minHeight: 0,
          overflow: "auto",
          padding,
          background: "var(--surface)",
          display: "flex",
          flexDirection: "column",
        }}
      >
        {children}
      </div>

      {sysMenu && (
        <div
          ref={menuRef}
          className="col-context-menu"
          style={{
            left: Math.min(sysMenu.x, window.innerWidth - 180),
            top: Math.min(sysMenu.y, window.innerHeight - 170),
            minWidth: 168,
          }}
          role="menu"
        >
          <button
            type="button"
            className="dropdown-menu-item"
            disabled={!isMaximized}
            onClick={() => void toggleMax()}
          >
            <RestoreIcon />
            <span>Restore</span>
          </button>
          <button
            type="button"
            className="dropdown-menu-item"
            onClick={() => {
              setSysMenu(null);
              if (isTauri) void getCurrentWindow().minimize();
            }}
          >
            <MinimizeIcon />
            <span>Minimize</span>
          </button>
          <button
            type="button"
            className="dropdown-menu-item"
            disabled={isMaximized}
            onClick={() => void toggleMax()}
          >
            <MaximizeIcon />
            <span>Maximize</span>
          </button>
          <div className="dropdown-divider" />
          <button
            type="button"
            className="dropdown-menu-item"
            onClick={() => {
              setSysMenu(null);
              if (isTauri) void getCurrentWindow().close();
            }}
          >
            <CloseIcon />
            <span>Close</span>
          </button>
        </div>
      )}
    </div>
  );
}
