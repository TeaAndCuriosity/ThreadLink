import { useEffect, useRef, useState } from "react";
import {
  ArrowCounterclockwiseRegular,
  CheckmarkRegular,
  SettingsRegular,
} from "@fluentui/react-icons";
import {
  DEFAULT_TOOLBAR_PREFS,
  type RibbonButtonId,
  type ToolbarPrefs,
} from "../config/toolbarConfig";
import type {
  DownloadEngineConfig,
  DownloadTask,
  MainNavView,
} from "../types";
import { renderRibbonFluentIcon } from "./CustomizeToolbarView";
import { downloadClient } from "../services/downloadClient";

type MenuId = "tasks" | "file" | "downloads" | "view" | "devices" | "help";

interface CommandRibbonProps {
  activeNav: MainNavView;
  selectedTask: DownloadTask | null;
  selectedCount: number;
  canResumeSelected: boolean;
  canPauseSelected: boolean;
  activeCount: number;
  queuedCount: number;
  pausedOrQueuedCount: number;
  completedCount: number;
  resolvedDark: boolean;
  engineConfig: DownloadEngineConfig;
  toolbarPrefs: ToolbarPrefs;
  onUpdateToolbarPrefs: (next: ToolbarPrefs) => void;
  onOpenCustomizeToolbar: () => void;
  onOpenAddUrl: () => void;
  onOpenOptions: () => void;
  onNavigate: (view: MainNavView) => void;
  onResumeSelected: () => void;
  onPauseSelected: () => void;
  onDeleteSelected: () => void;
  onPauseAll: () => void;
  onResumeAll: () => void;
  onClearCompleted: () => void;
  onOpenSelectedFolder: () => void;
  onToggleSidebar: () => void;
  onToggleTheme: () => void;
  onUpdateEngineConfig: (next: DownloadEngineConfig) => void;
  onBrowseDownloadDir: () => void;
}

export default function CommandRibbon({
  activeNav,
  selectedTask,
  selectedCount,
  canResumeSelected,
  canPauseSelected,
  activeCount,
  queuedCount,
  pausedOrQueuedCount,
  completedCount,
  resolvedDark,
  engineConfig,
  toolbarPrefs,
  onUpdateToolbarPrefs,
  onOpenCustomizeToolbar,
  onOpenAddUrl,
  onOpenOptions,
  onNavigate,
  onResumeSelected,
  onPauseSelected,
  onDeleteSelected,
  onPauseAll,
  onResumeAll,
  onClearCompleted,
  onOpenSelectedFolder,
  onToggleSidebar,
  onToggleTheme,
  onUpdateEngineConfig,
  onBrowseDownloadDir,
}: CommandRibbonProps) {
  const [openMenu, setOpenMenu] = useState<MenuId | null>(null);
  const [ribbonMenu, setRibbonMenu] = useState<{ x: number; y: number } | null>(
    null,
  );

  const barRef = useRef<HTMLDivElement>(null);
  const ribbonMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!openMenu && !ribbonMenu) return;
    const onDown = (e: MouseEvent) => {
      if (barRef.current && !barRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
      if (
        ribbonMenuRef.current &&
        !ribbonMenuRef.current.contains(e.target as Node)
      ) {
        setRibbonMenu(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpenMenu(null);
        setRibbonMenu(null);
      }
    };
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [openMenu, ribbonMenu]);

  const hasActiveOrQueued = activeCount > 0 || queuedCount > 0;
  const hasSelection = selectedCount > 0 || !!selectedTask;

  const closeAnd = (fn: () => void) => {
    setOpenMenu(null);
    fn();
  };

  const vis = toolbarPrefs.visible;
  const showGroup1 = vis.addUrl || vis.batch;
  const showGroup2 = vis.resume || vis.stop || vis.stopAll;
  const showGroup3 = vis.delete || vis.clearDone;
  const showGroup4 =
    vis.options || vis.startQueue || vis.stopQueue || vis.devices;

  const renderBtn = (
    id: RibbonButtonId,
    label: string,
    title: string,
    onClick: () => void,
    disabled = false,
    isActive = false,
  ) => {
    if (!vis[id]) return null;
    return (
      <button
        key={id}
        type="button"
        className={`ribbon-btn ${isActive ? "is-active" : ""}`}
        disabled={disabled}
        title={title}
        onClick={onClick}
      >
        <span className="ribbon-icon">{renderRibbonFluentIcon(id)}</span>
        {toolbarPrefs.showLabels && (
          <span className="ribbon-label">{label}</span>
        )}
      </button>
    );
  };

  return (
    <div className="command-chrome" ref={barRef}>
      {/* Classic Top Menu Bar */}
      <div className="menu-bar" role="menubar">
        {(
          [
            { id: "tasks", label: "Tasks" },
            { id: "file", label: "File" },
            { id: "downloads", label: "Downloads" },
            { id: "view", label: "View" },
            { id: "devices", label: "Devices" },
            { id: "help", label: "Help" },
          ] as { id: MenuId; label: string }[]
        ).map((m) => (
          <div key={m.id} className="menu-item-wrap">
            <button
              type="button"
              role="menuitem"
              className={`menu-item-btn ${openMenu === m.id ? "is-open" : ""}`}
              onClick={() => {
                if (m.id === "devices") {
                  setOpenMenu(null);
                  onNavigate("devices");
                  return;
                }
                setOpenMenu((prev) => (prev === m.id ? null : m.id));
              }}
              onMouseEnter={() => {
                if (openMenu && m.id !== "devices") setOpenMenu(m.id);
              }}
            >
              {m.label}
            </button>

            {openMenu === m.id && (
              <div className="menu-dropdown" role="menu">
                {m.id === "tasks" && (
                  <>
                    <button
                      type="button"
                      className="dropdown-menu-item"
                      onClick={() => closeAnd(onOpenAddUrl)}
                    >
                      <span>Add New Download...</span>
                      <kbd>Ctrl+N</kbd>
                    </button>
                    <button
                      type="button"
                      className="dropdown-menu-item"
                      onClick={() => closeAnd(() => onNavigate("batch"))}
                    >
                      <span>Batch URL Grabber...</span>
                    </button>
                    <div className="dropdown-divider" />
                    <button
                      type="button"
                      className="dropdown-menu-item"
                      disabled={pausedOrQueuedCount === 0}
                      onClick={() => closeAnd(onResumeAll)}
                    >
                      <span>Start Queue</span>
                    </button>
                    <button
                      type="button"
                      className="dropdown-menu-item"
                      disabled={!hasActiveOrQueued}
                      onClick={() => closeAnd(onPauseAll)}
                    >
                      <span>Stop Queue</span>
                    </button>
                    <div className="dropdown-divider" />
                    <button
                      type="button"
                      className="dropdown-menu-item"
                      onClick={() => closeAnd(() => void downloadClient.exitApplication())}
                    >
                      <span>Exit Thread Link</span>
                    </button>
                  </>
                )}

                {m.id === "file" && (
                  <>
                    <button
                      type="button"
                      className="dropdown-menu-item"
                      disabled={!selectedTask?.savePath}
                      onClick={() => closeAnd(onOpenSelectedFolder)}
                    >
                      <span>Open Containing Folder</span>
                    </button>
                    <button
                      type="button"
                      className="dropdown-menu-item"
                      disabled={!selectedTask}
                      onClick={() =>
                        closeAnd(() => {
                          if (selectedTask) {
                            void downloadClient.writeClipboardText(
                              selectedTask.url,
                            );
                          }
                        })
                      }
                    >
                      <span>Copy Download URL</span>
                    </button>
                    <div className="dropdown-divider" />
                    <button
                      type="button"
                      className="dropdown-menu-item"
                      onClick={() => closeAnd(onBrowseDownloadDir)}
                    >
                      <span>Change Download Folder...</span>
                    </button>
                  </>
                )}

                {m.id === "downloads" && (
                  <>
                    <button
                      type="button"
                      className="dropdown-menu-item"
                      disabled={!canResumeSelected}
                      onClick={() => closeAnd(onResumeSelected)}
                    >
                      <span>Resume Selected</span>
                    </button>
                    <button
                      type="button"
                      className="dropdown-menu-item"
                      disabled={!canPauseSelected}
                      onClick={() => closeAnd(onPauseSelected)}
                    >
                      <span>Pause Selected</span>
                    </button>
                    <button
                      type="button"
                      className="dropdown-menu-item"
                      disabled={!hasSelection}
                      onClick={() => closeAnd(onDeleteSelected)}
                    >
                      <span>Delete Selected</span>
                    </button>
                    <div className="dropdown-divider" />
                    <button
                      type="button"
                      className="dropdown-menu-item"
                      disabled={!hasActiveOrQueued}
                      onClick={() => closeAnd(onPauseAll)}
                    >
                      <span>Stop All Downloads</span>
                    </button>
                    <button
                      type="button"
                      className="dropdown-menu-item"
                      disabled={completedCount === 0}
                      onClick={() => closeAnd(onClearCompleted)}
                    >
                      <span>Clear Completed</span>
                    </button>
                    <div className="dropdown-divider" />
                    <button
                      type="button"
                      className="dropdown-menu-item"
                      onClick={() =>
                        onUpdateEngineConfig({
                          ...engineConfig,
                          organizeByCategory: !engineConfig.organizeByCategory,
                        })
                      }
                    >
                      <span className="tl-menu-icon-row">
                        <span className="tl-menu-mark">
                          {engineConfig.organizeByCategory ? <CheckmarkRegular /> : null}
                        </span>
                        <span>Auto-Categorize Subfolders</span>
                      </span>
                    </button>
                    <button
                      type="button"
                      className="dropdown-menu-item"
                      onClick={() => closeAnd(onOpenOptions)}
                    >
                      <span>Options &amp; Threads...</span>
                      <kbd>Ctrl+,</kbd>
                    </button>
                  </>
                )}

                {m.id === "view" && (
                  <>
                    <button
                      type="button"
                      className="dropdown-menu-item"
                      onClick={() => closeAnd(() => onNavigate("all"))}
                    >
                      <span>All Downloads</span>
                      <kbd>Ctrl+1</kbd>
                    </button>
                    <div className="dropdown-divider" />
                    <button
                      type="button"
                      className="dropdown-menu-item"
                      onClick={() => closeAnd(onOpenCustomizeToolbar)}
                    >
                      <span>Customize Toolbar...</span>
                    </button>
                    <button
                      type="button"
                      className="dropdown-menu-item"
                      onClick={() => closeAnd(onToggleSidebar)}
                    >
                      <span>Toggle Sidebar</span>
                      <kbd>Ctrl+B</kbd>
                    </button>
                    <button
                      type="button"
                      className="dropdown-menu-item"
                      onClick={() => closeAnd(onToggleTheme)}
                    >
                      <span>
                        Switch to {resolvedDark ? "Light" : "Dark"} Theme
                      </span>
                    </button>
                  </>
                )}

                {m.id === "help" && (
                  <button
                    type="button"
                    className="dropdown-menu-item"
                    onClick={() => closeAnd(onOpenOptions)}
                  >
                    <span>Keyboard Shortcuts &amp; About</span>
                  </button>
                )}
              </div>
            )}
          </div>
        ))}
      </div>

      {/* Modern Fluent Icon Ribbon (Microsoft Fluent System Icons) */}
      <div
        className={`ribbon-bar ${
          toolbarPrefs.size === "large" ? "is-large" : "is-small"
        } ${toolbarPrefs.showLabels ? "" : "no-labels"}`}
        role="toolbar"
        aria-label="Download Actions"
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setOpenMenu(null);
          setRibbonMenu({ x: e.clientX, y: e.clientY });
        }}
      >
        {renderBtn("addUrl", "Add URL", "Add New Download (Ctrl+N)", onOpenAddUrl)}
        {renderBtn(
          "batch",
          "Batch",
          "Batch URL & Pattern Grabber",
          () => onNavigate("batch"),
          false,
          activeNav === "batch",
        )}

        {showGroup1 && showGroup2 && <div className="ribbon-divider" />}

        {renderBtn(
          "resume",
          "Resume",
          "Resume Selected Download",
          onResumeSelected,
          !canResumeSelected,
        )}
        {renderBtn(
          "stop",
          "Stop",
          "Pause Selected Download",
          onPauseSelected,
          !canPauseSelected,
        )}
        {renderBtn(
          "stopAll",
          "Stop All",
          "Stop All Active & Queued Downloads",
          onPauseAll,
          !hasActiveOrQueued,
        )}

        {showGroup2 && showGroup3 && <div className="ribbon-divider" />}

        {renderBtn(
          "delete",
          "Delete",
          "Delete Selected Item(s)",
          onDeleteSelected,
          !hasSelection,
        )}
        {renderBtn(
          "clearDone",
          "Clear Done",
          "Clear All Completed Downloads",
          onClearCompleted,
          completedCount === 0,
        )}

        {showGroup3 && showGroup4 && <div className="ribbon-divider" />}

        {renderBtn("options", "Options", "Thread Link Options", onOpenOptions)}
        {renderBtn(
          "startQueue",
          "Start Queue",
          "Start Queued Downloads",
          onResumeAll,
          pausedOrQueuedCount === 0,
        )}
        {renderBtn(
          "stopQueue",
          "Stop Queue",
          "Stop Active Queue",
          onPauseAll,
          !hasActiveOrQueued,
        )}
        {renderBtn(
          "devices",
          "Devices",
          "Chrome & Firefox Extensions",
          () => onNavigate("devices"),
          false,
          activeNav === "devices",
        )}
      </div>

      {/* Ribbon Right-Click Menu (Opens Separate Customize Toolbar Window) */}
      {ribbonMenu && (
        <div
          ref={ribbonMenuRef}
          className="col-context-menu"
          style={{
            left: Math.min(ribbonMenu.x, window.innerWidth - 220),
            top: Math.min(ribbonMenu.y, window.innerHeight - 230),
            minWidth: 210,
          }}
          role="menu"
        >
          <div className="dropdown-section-label">Toolbar</div>
          <button
            type="button"
            className="dropdown-menu-item"
            onClick={() => {
              onUpdateToolbarPrefs({ ...toolbarPrefs, size: "large" });
              setRibbonMenu(null);
            }}
          >
            <span className="tl-menu-icon-row">
              <span className="tl-menu-mark">
                {toolbarPrefs.size === "large" ? <CheckmarkRegular /> : null}
              </span>
              <span>Large Toolbar</span>
            </span>
          </button>
          <button
            type="button"
            className="dropdown-menu-item"
            onClick={() => {
              onUpdateToolbarPrefs({ ...toolbarPrefs, size: "small" });
              setRibbonMenu(null);
            }}
          >
            <span className="tl-menu-icon-row">
              <span className="tl-menu-mark">
                {toolbarPrefs.size === "small" ? <CheckmarkRegular /> : null}
              </span>
              <span>Small Toolbar</span>
            </span>
          </button>
          <button
            type="button"
            className="dropdown-menu-item"
            onClick={() => {
              onUpdateToolbarPrefs({
                ...toolbarPrefs,
                showLabels: !toolbarPrefs.showLabels,
              });
              setRibbonMenu(null);
            }}
          >
            <span className="tl-menu-icon-row">
              <span className="tl-menu-mark">
                {toolbarPrefs.showLabels ? <CheckmarkRegular /> : null}
              </span>
              <span>Show Button Labels</span>
            </span>
          </button>

          <div className="dropdown-divider" />

          <button
            type="button"
            className="dropdown-menu-item"
            onClick={() => {
              setRibbonMenu(null);
              onOpenCustomizeToolbar();
            }}
          >
            <span className="tl-menu-icon-row">
              <span className="tl-menu-mark">
                <SettingsRegular />
              </span>
              <span>Customize Toolbar...</span>
            </span>
          </button>

          <button
            type="button"
            className="dropdown-menu-item"
            onClick={() => {
              onUpdateToolbarPrefs(DEFAULT_TOOLBAR_PREFS);
              setRibbonMenu(null);
            }}
          >
            <span className="tl-menu-icon-row">
              <span className="tl-menu-mark">
                <ArrowCounterclockwiseRegular />
              </span>
              <span>Reset Toolbar</span>
            </span>
          </button>
        </div>
      )}
    </div>
  );
}
