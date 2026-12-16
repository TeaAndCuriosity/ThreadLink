import { useEffect, useRef, useState } from "react";
import { CheckmarkRegular } from "@fluentui/react-icons";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { APP_CONFIG } from "../config/appConfig";
import BrandLogo from "./BrandLogo";
import {
  BackIcon,
  CloseIcon,
  ForwardIcon,
  MaximizeIcon,
  MinimizeIcon,
  RestoreIcon,
} from "./WinIcons";

interface TitleBarProps {
  alwaysOnTop: boolean;
  onToggleAlwaysOnTop: () => void;
  canGoBack: boolean;
  canGoForward: boolean;
  onBack: () => void;
  onForward: () => void;
}

export default function TitleBar({
  alwaysOnTop,
  onToggleAlwaysOnTop,
  canGoBack,
  canGoForward,
  onBack,
  onForward,
}: TitleBarProps) {
  const [isMaximized, setIsMaximized] = useState(false);
  const [sysMenu, setSysMenu] = useState<{ x: number; y: number } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const isTauri = "__TAURI_INTERNALS__" in window;

  useEffect(() => {
    if (!isTauri) return;
    const win = getCurrentWindow();
    win.isMaximized().then(setIsMaximized).catch(() => {});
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

  const handleMinimize = () => {
    setSysMenu(null);
    if (!isTauri) return;
    void getCurrentWindow().minimize();
  };

  const handleToggleMaximize = async () => {
    setSysMenu(null);
    if (!isTauri) return;
    const win = getCurrentWindow();
    await win.toggleMaximize();
    setIsMaximized(await win.isMaximized());
  };

  const handleClose = () => {
    setSysMenu(null);
    if (!isTauri) return;
    void getCurrentWindow().close();
  };

  return (
    <>
      <header
        className="titlebar"
        data-tauri-drag-region
        onMouseDown={(e) => {
          if (!isTauri || e.button !== 0) return;
          const target = e.target as HTMLElement | null;
          if (
            target?.closest(
              "button, a, input, .caption-controls, .history-nav-controls",
            )
          ) {
            return;
          }
          if (e.detail === 2) {
            void handleToggleMaximize();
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
            <span className="titlebar-brand-badge" aria-hidden="true">
              <BrandLogo size={24} />
            </span>
            <span className="app-title" data-tauri-drag-region>
              {APP_CONFIG.brandName}
            </span>
          </div>

          <div className="history-nav-controls">
            <button
              type="button"
              className="history-nav-btn"
              aria-label="Back"
              title="Back (Alt + Left)"
              disabled={!canGoBack}
              onClick={onBack}
            >
              <BackIcon />
            </button>
            <button
              type="button"
              className="history-nav-btn"
              aria-label="Forward"
              title="Forward (Alt + Right)"
              disabled={!canGoForward}
              onClick={onForward}
            >
              <ForwardIcon />
            </button>
          </div>
        </div>

        <div className="titlebar-right">
          <div className="caption-controls">
            <button
              type="button"
              className="caption-btn"
              aria-label="Minimize"
              onClick={handleMinimize}
            >
              <MinimizeIcon />
            </button>
            <button
              type="button"
              className="caption-btn"
              aria-label={isMaximized ? "Restore" : "Maximize"}
              onClick={() => void handleToggleMaximize()}
            >
              {isMaximized ? <RestoreIcon /> : <MaximizeIcon />}
            </button>
            <button
              type="button"
              className="caption-btn caption-close"
              aria-label="Close"
              onClick={handleClose}
            >
              <CloseIcon />
            </button>
          </div>
        </div>
      </header>

      {sysMenu && (
        <div
          ref={menuRef}
          className="col-context-menu"
          style={{
            left: Math.min(sysMenu.x, window.innerWidth - 190),
            top: Math.min(sysMenu.y, window.innerHeight - 200),
            minWidth: 178,
          }}
          role="menu"
        >
          <button
            type="button"
            className="dropdown-menu-item"
            disabled={!isMaximized}
            onClick={() => void handleToggleMaximize()}
          >
            <RestoreIcon />
            <span>Restore</span>
          </button>
          <button
            type="button"
            className="dropdown-menu-item"
            onClick={handleMinimize}
          >
            <MinimizeIcon />
            <span>Minimize</span>
          </button>
          <button
            type="button"
            className="dropdown-menu-item"
            disabled={isMaximized}
            onClick={() => void handleToggleMaximize()}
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
              onToggleAlwaysOnTop();
            }}
          >
            <span className="tl-menu-icon-row">
              <span className="tl-menu-mark">
                {alwaysOnTop ? <CheckmarkRegular /> : null}
              </span>
              <span>Always on Top</span>
            </span>
          </button>
          <div className="dropdown-divider" />
          <button
            type="button"
            className="dropdown-menu-item"
            onClick={handleClose}
          >
            <CloseIcon />
            <span>Close</span>
            <kbd>Alt+F4</kbd>
          </button>
        </div>
      )}
    </>
  );
}
