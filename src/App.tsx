import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AddRegular,
  ArrowCounterclockwiseRegular,
  ArrowDownloadRegular,
  ArrowDownRegular,
  ArrowSyncRegular,
  ArrowUpRegular,
  DeleteRegular,
  DismissRegular,
  EditRegular,
  FolderOpenRegular,
  PanelLeftContractRegular,
  PanelLeftExpandRegular,
  PuzzlePieceRegular,
} from "@fluentui/react-icons";
import { emit, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import BrandLogo from "./components/BrandLogo";
import { renderCategoryIconById } from "./components/CategoryModal";
import CommandRibbon from "./components/CommandRibbon";
import type {
  ConfirmedDownloadPayload,
  PendingConfirmDownload,
} from "./components/ConfirmDownloadView";
import type { CompletedDownloadNotice } from "./components/DownloadCompleteView";
import DownloadsView from "./components/DownloadsView";
import SubWindowShell from "./components/SubWindowShell";
import TitleBar from "./components/TitleBar";

const AddUrlModal = lazy(() => import("./components/AddUrlModal"));
const AddUrlForm = lazy(() =>
  import("./components/AddUrlModal").then((m) => ({ default: m.AddUrlForm })),
);
const BatchGrabberView = lazy(() => import("./components/BatchGrabberView"));
const CategoryModal = lazy(() => import("./components/CategoryModal"));
const ConfirmDownloadView = lazy(
  () => import("./components/ConfirmDownloadView"),
);
const CustomizeToolbarView = lazy(
  () => import("./components/CustomizeToolbarView"),
);
const DeleteConfirmModal = lazy(
  () => import("./components/DeleteConfirmModal"),
);
const DevicesView = lazy(() => import("./components/DevicesView"));
const DownloadCompleteView = lazy(
  () => import("./components/DownloadCompleteView"),
);
const DownloadDetailsModal = lazy(
  () => import("./components/DownloadDetailsModal"),
);
const DownloadDetailsPanel = lazy(() =>
  import("./components/DownloadDetailsModal").then((m) => ({
    default: m.DownloadDetailsPanel,
  })),
);
const MediaDownloadModal = lazy(
  () => import("./components/MediaDownloadModal"),
);
const MediaDownloadPanel = lazy(() =>
  import("./components/MediaDownloadModal").then((m) => ({
    default: m.MediaDownloadPanel,
  })),
);
const PluginsView = lazy(() => import("./components/PluginsView"));
const PostUpdateModal = lazy(() => import("./components/PostUpdateModal"));
const SettingsView = lazy(() => import("./components/SettingsView"));
const UpdateCheckView = lazy(() => import("./components/UpdateCheckView"));

const HIDE_COMPLETE_DLG_KEY = "threadlink_hide_complete_dlg_v1";
import {
  BoltIcon,
  CheckIcon,
  DownloadIcon,
  ExternalLinkIcon,
  PasteIcon,
  PauseIcon,
  SettingsIcon,
  VideoFileIcon,
} from "./components/WinIcons";
import {
  APP_CONFIG,
  DEFAULT_CATEGORIES,
  DEFAULT_ENGINE_CONFIG,
  NAV_ITEMS,
} from "./config/appConfig";
import {
  loadToolbarPrefs,
  TOOLBAR_STORAGE_KEY,
  type ToolbarPrefs,
} from "./config/toolbarConfig";
import { downloadClient, isTauriRuntime } from "./services/downloadClient";
import {
  cleanDownloadName,
  setStoredSpeedUnit,
  type SpeedUnit,
} from "./utils/formatters";
import type {
  AppSettings,
  CategoryDef,
  CategoryFilter,
  DownloadEngineConfig,
  DownloadProgressEvent,
  DownloadTask,
  MainNavView,
  MediaEntry,
  MediaIndexResult,
  NavIconId,
  PostUpdateNotice,
  UpdateCheckResult,
} from "./types";

const DEFAULT_SETTINGS: AppSettings = {
  theme: "light",
  cornerStyle: "rounded",
  accentColor: "blue",
  alwaysOnTop: false,
  sidebarDefaultCollapsed: false,
  fontFamily: "Manrope",
  iconPack: "fluent",
  autoCheckUpdates: true,
  betaUpdates: true,
  clipboardPlaylistMonitor: true,
};

function resolveFontStack(font: string): string {
  const f = (font || "Manrope").trim();
  switch (f) {
    case "Manrope":
      return '"Manrope", "Segoe UI Variable", "Segoe UI", system-ui, sans-serif';
    case "Segoe UI":
      return '"Segoe UI Variable", "Segoe UI", system-ui, sans-serif';
    case "Inter":
      return '"Inter", "Segoe UI Variable", system-ui, sans-serif';
    case "Cascadia Mono":
      return '"Cascadia Mono", "Consolas", monospace';
    case "Georgia":
      return '"Georgia", "Times New Roman", serif';
    default:
      return `"${f.replace(/"/g, "")}", "Segoe UI Variable", "Segoe UI", system-ui, sans-serif`;
  }
}

const STORAGE_KEYS = {
  settings: "threadlink_settings_v1",
  sidebarCollapsed: "threadlink_sidebar_collapsed_v1",
  sidebarWidth: "threadlink_sidebar_width_v1",
  tasks: "threadlink_tasks_v1",
  speedHistory: "threadlink_speed_history_v1",
  categories: "threadlink_categories_v1",
  pendingMedia: "threadlink_pending_media_v1",
  pendingConfirm: "threadlink_pending_confirm_v1",
  completedNotice: "threadlink_completed_notice_v1",
  detailsTaskId: "threadlink_details_task_id_v1",
};

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function isKnownMediaSite(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (
      /^([a-z0-9-]+\.)*(pornhub|xvideos\d*|xnxx\d*|xhamster\d*|redtube|youporn|spankbang|eporner|hqporner|tube8|txxx|missav|hanime|javhd|chaturbate|stripchat|motherless|beeg|youjizz|erome|rule34video)\.[a-z.]+$/i.test(
        host,
      )
    ) {
      return true;
    }
    return [
      "youtube.com",
      "youtu.be",
      "vimeo.com",
      "dailymotion.com",
      "dai.ly",
      "twitch.tv",
      "soundcloud.com",
      "tiktok.com",
      "instagram.com",
      "facebook.com",
      "fb.watch",
      "x.com",
      "twitter.com",
      "reddit.com",
      "v.redd.it",
      "bilibili.com",
      "b23.tv",
      "rumble.com",
      "kick.com",
      "odysee.com",
      "streamable.com",
      "loom.com",
      "ted.com",
      "bandcamp.com",
      "bunkr.si",
      "bunkr.cr",
      "coomer.su",
      "kemono.su",
    ].some((d) => host === d || host.endsWith(`.${d}`));
  } catch {
    return false;
  }
}

function inferCategoryFromMime(mime: string): string | null {
  const m = mime.toLowerCase();
  if (m.startsWith("video/")) return "videos";
  if (m.startsWith("audio/")) return "rhythm";
  if (m.startsWith("image/")) return "pictures";
  if (m === "application/pdf" || m.startsWith("text/plain")) return "documents";
  if (m.includes("zip") || m.includes("compressed") || m.includes("tar")) {
    return "archive";
  }
  if (m.includes("msdownload") || m.includes("msi") || m.includes("executable")) {
    return "programs";
  }
  return null;
}

function parseMediaFormatMeta(quality?: string): {
  isAudio: boolean;
  ext: string;
  mimeType: string;
} {
  const q = (quality || "best").trim().toLowerCase();
  switch (q) {
    case "mp3":
    case "mp3_320":
    case "mp3_192":
      return { isAudio: true, ext: "mp3", mimeType: "audio/mpeg" };
    case "m4a":
    case "aac":
      return { isAudio: true, ext: "m4a", mimeType: "audio/mp4" };
    case "opus":
      return { isAudio: true, ext: "opus", mimeType: "audio/opus" };
    case "flac":
      return { isAudio: true, ext: "flac", mimeType: "audio/flac" };
    case "wav":
      return { isAudio: true, ext: "wav", mimeType: "audio/wav" };
    case "ogg":
    case "vorbis":
      return { isAudio: true, ext: "ogg", mimeType: "audio/ogg" };
    default: {
      const container = q.includes(":") ? q.split(":")[1] : "mp4";
      if (container === "mkv") {
        return { isAudio: false, ext: "mkv", mimeType: "video/x-matroska" };
      }
      if (container === "webm") {
        return { isAudio: false, ext: "webm", mimeType: "video/webm" };
      }
      return { isAudio: false, ext: "mp4", mimeType: "video/mp4" };
    }
  }
}

function renderNavIcon(icon: NavIconId) {
  switch (icon) {
    case "all":
      return <ArrowDownloadRegular />;
    case "active":
      return <BoltIcon />;
    case "queued":
      return <PauseIcon />;
    case "completed":
      return <CheckIcon />;
    case "batch":
      return <DownloadIcon />;
    case "media":
      return <VideoFileIcon />;
    case "devices":
      return <ExternalLinkIcon />;
  }
}

export default function App() {
  const isTauri = isTauriRuntime();
  const windowLabel = isTauri ? getCurrentWindow().label : "main";
  const isMainWindow = windowLabel === "main";

  const [settings, setSettings] = useState<AppSettings>(() => ({
    ...DEFAULT_SETTINGS,
    ...readJson<Partial<AppSettings>>(STORAGE_KEYS.settings, {}),
  }));
  const settingsRef = useRef<AppSettings>(settings);
  settingsRef.current = settings;
  const clipboardIndexingRef = useRef<boolean>(false);
  const indexingUrlSetRef = useRef<Set<string>>(new Set());
  const [systemDark, setSystemDark] = useState<boolean>(() =>
    window.matchMedia("(prefers-color-scheme: dark)").matches,
  );
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() =>
    readJson<boolean>(
      STORAGE_KEYS.sidebarCollapsed,
      readJson<Partial<AppSettings>>(STORAGE_KEYS.settings, {})
        .sidebarDefaultCollapsed ?? false,
    ),
  );
  const [sidebarWidth, setSidebarWidth] = useState<number>(() => {
    const saved = readJson<number>(STORAGE_KEYS.sidebarWidth, 186);
    return typeof saved === "number" && saved >= 150 && saved <= 320
      ? saved
      : 186;
  });
  const [resizingSidebar, setResizingSidebar] = useState<boolean>(false);

  const [engineConfig, setEngineConfig] = useState<DownloadEngineConfig>(
    DEFAULT_ENGINE_CONFIG,
  );
  const [, setSpeedUnitVersion] = useState<SpeedUnit>("MB/s");
  const [toolbarPrefs, setToolbarPrefs] =
    useState<ToolbarPrefs>(loadToolbarPrefs);
  const [tasks, setTasks] = useState<DownloadTask[]>(() =>
    readJson<DownloadTask[]>(STORAGE_KEYS.tasks, []),
  );
  const tasksRef = useRef<DownloadTask[]>(tasks);
  tasksRef.current = tasks;
  const completedNotifiedIdsRef = useRef<Set<string>>(new Set());
  const failedNotifiedIdsRef = useRef<Set<string>>(new Set());
  const batchCompletedRef = useRef<{
    count: number;
    failed: number;
    totalBytes: number;
    lastNotice: CompletedDownloadNotice | null;
  }>({ count: 0, failed: 0, totalBytes: 0, lastNotice: null });
  const [speedHistory, setSpeedHistory] = useState<Record<string, number[]>>(
    () => readJson<Record<string, number[]>>(STORAGE_KEYS.speedHistory, {}),
  );
  const speedHistoryRef = useRef<Record<string, number[]>>(speedHistory);
  speedHistoryRef.current = speedHistory;
  const lastSpeedSampleAtRef = useRef<Record<string, number>>({});
  const [selectedTaskIds, setSelectedTaskIds] = useState<string[]>([]);
  const [deleteConfirmIds, setDeleteConfirmIds] = useState<string[]>([]);
  const prefetchMapRef = useRef<
    Record<
      string,
      {
        task: DownloadTask;
        speedHistory: number[];
        initialDir?: string;
      }
    >
  >({});
  const [detailsTaskId, setDetailsTaskId] = useState<string | null>(() =>
    windowLabel === "details"
      ? window.localStorage.getItem(STORAGE_KEYS.detailsTaskId)
      : null,
  );

  // Browser-preview modal fallbacks (when !isTauri)
  const [addUrlOpen, setAddUrlOpen] = useState<boolean>(false);
  const [optionsModalOpen, setOptionsModalOpen] = useState<boolean>(false);
  const [mediaModalResult, setMediaModalResult] =
    useState<MediaIndexResult | null>(() =>
      windowLabel === "media-picker"
        ? readJson<MediaIndexResult | null>(STORAGE_KEYS.pendingMedia, null)
        : null,
    );
  const [confirmPayload, setConfirmPayload] =
    useState<PendingConfirmDownload | null>(() =>
      windowLabel === "confirm-download"
        ? readJson<PendingConfirmDownload | null>(
            STORAGE_KEYS.pendingConfirm,
            null,
          )
        : null,
    );
  const [completedNotice, setCompletedNotice] =
    useState<CompletedDownloadNotice | null>(() =>
      windowLabel === "download-complete"
        ? readJson<CompletedDownloadNotice | null>(
            STORAGE_KEYS.completedNotice,
            null,
          )
        : null,
    );
  const [mediaSwitching, setMediaSwitching] = useState<boolean>(false);

  const [categories, setCategories] = useState<CategoryDef[]>(() => {
    const stored = readJson<CategoryDef[]>(
      STORAGE_KEYS.categories,
      DEFAULT_CATEGORIES,
    );
    const migratedKey = "threadlink_cat_ext_migrated_v2";
    try {
      if (window.localStorage.getItem(migratedKey) === "1") {
        return stored;
      }
      const defaultsById = new Map(DEFAULT_CATEGORIES.map((c) => [c.id, c]));
      const merged = stored.map((cat) => {
        const def = defaultsById.get(cat.id);
        if (!def) return cat;
        const extSet = new Set([
          ...cat.extensions.map((e) => e.toLowerCase()),
          ...def.extensions,
        ]);
        return { ...cat, extensions: Array.from(extSet) };
      });
      window.localStorage.setItem(migratedKey, "1");
      return merged;
    } catch {
      return stored;
    }
  });
  const [categoryMenu, setCategoryMenu] = useState<{
    cat: CategoryDef;
    x: number;
    y: number;
  } | null>(null);
  const categoryMenuRef = useRef<HTMLDivElement>(null);
  const [categoryMenuAdjustedPos, setCategoryMenuAdjustedPos] = useState<{
    left: number;
    top: number;
  } | null>(null);
  const [dragCatState, setDragCatState] = useState<{
    dragId: string;
    overId: string | null;
    position: "before" | "after";
  } | null>(null);
  const catDragMovedRef = useRef(false);
  const [categoryModalState, setCategoryModalState] = useState<{
    open: boolean;
    editing: CategoryDef | null;
  }>({ open: false, editing: null });
  const [folderNotice, setFolderNotice] = useState<{
    id: number;
    categoryId: string;
    title: string;
    detail: string;
  } | null>(null);
  const [availableUpdate, setAvailableUpdate] = useState<UpdateCheckResult | null>(null);
  const [postUpdateNotice, setPostUpdateNotice] = useState<PostUpdateNotice | null>(null);
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>("all");

  // Navigation history stack (main window)
  const [navHistory, setNavHistory] = useState<MainNavView[]>(["all"]);
  const [navIndex, setNavIndex] = useState<number>(0);
  const activeNav: MainNavView = navHistory[navIndex] ?? "all";

  const navigateTo = useCallback(
    (view: MainNavView) => {
      if (isTauri && isMainWindow) {
        if (view === "batch") {
          void downloadClient.openSubwindow({
            label: "batch",
            title: "Batch Grabber",
            width: 640,
            height: 460,
            minWidth: 460,
            minHeight: 340,
          });
          return;
        }
        if (view === "devices") {
          void downloadClient.openSubwindow({
            label: "devices",
            title: "Browser Extensions",
            width: 720,
            height: 430,
            minWidth: 500,
            minHeight: 340,
          });
          return;
        }
        if (view === "plugins") {
          void downloadClient.openSubwindow({
            label: "plugins",
            title: "Plugins",
            width: 880,
            height: 600,
            minWidth: 680,
            minHeight: 460,
          });
          return;
        }
        if (view === "settings") {
          void downloadClient.openOptionsWindow();
          return;
        }
      }

      setNavHistory((prev) => {
        if (prev[navIndex] === view) return prev;
        const sliced = prev.slice(0, navIndex + 1);
        sliced.push(view);
        setNavIndex(sliced.length - 1);
        return sliced;
      });
    },
    [navIndex, isTauri, isMainWindow],
  );

  const goBack = useCallback(() => {
    setNavIndex((i) => Math.max(0, i - 1));
  }, []);

  const goForward = useCallback(() => {
    setNavIndex((i) => Math.min(navHistory.length - 1, i + 1));
  }, [navHistory.length]);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  const resolvedDark =
    settings.theme === "dark" || (settings.theme === "system" && systemDark);
  useLayoutEffect(() => {
    document.documentElement.setAttribute(
      "data-theme",
      resolvedDark ? "dark" : "light",
    );
    document.documentElement.setAttribute("data-corners", settings.cornerStyle);
    document.documentElement.setAttribute(
      "data-accent",
      settings.accentColor || "blue",
    );
    document.documentElement.setAttribute(
      "data-icon-pack",
      settings.iconPack || "fluent",
    );
    document.documentElement.style.setProperty(
      "--font-ui",
      resolveFontStack(settings.fontFamily),
    );
  }, [
    resolvedDark,
    settings.cornerStyle,
    settings.accentColor,
    settings.fontFamily,
    settings.iconPack,
  ]);

  useEffect(() => {
    if (!isTauri) return;
    void (async () => {
      try {
        const [savedSettings, savedEngine, defaultPaths] = await Promise.all([
          downloadClient.getSettings(),
          downloadClient.getEngineConfig(),
          downloadClient.getDefaultPaths(),
        ]);
        if (savedSettings) setSettings(savedSettings);
        setEngineConfig((prev) => ({
          ...prev,
          ...(savedEngine ?? {}),
          threadsPerFile: Math.max(
            4,
            savedEngine?.threadsPerFile ?? prev.threadsPerFile,
          ),
          maxConcurrentDownloads: Math.max(
            1,
            Math.min(
              3,
              savedEngine?.maxConcurrentDownloads ?? prev.maxConcurrentDownloads,
            ),
          ),
          downloadDir:
            savedEngine?.downloadDir ||
            defaultPaths.downloadDir ||
            prev.downloadDir,
        }));
      } catch {
        // Fallback to defaults
      }
    })();
  }, [isTauri]);

  // On main-window boot, reconcile any tasks left in "downloading" state from a prior session:
  // if their final output file already exists on disk (no live worker survives app restart),
  // mark them completed with their true disk size; otherwise mark them paused with 0 speed.
  const reconciledBootRef = useRef(false);
  useEffect(() => {
    if (!isTauri || !isMainWindow || reconciledBootRef.current) return;
    reconciledBootRef.current = true;
    const stale = tasks.filter((t) => t.status === "downloading");
    if (stale.length === 0) return;
    const paths = stale.map((t) => t.savePath).filter(Boolean);
    void (async () => {
      try {
        const diskSizes =
          paths.length > 0 ? await downloadClient.inspectSavedFiles(paths) : {};
        setTasks((prev) =>
          prev.map((t) => {
            if (t.status !== "downloading") return t;
            const diskSize = t.savePath ? diskSizes[t.savePath] : undefined;
            if (typeof diskSize === "number" && diskSize > 0) {
              return {
                ...t,
                status: "completed",
                downloadedBytes: diskSize,
                totalBytes: diskSize,
                speedBps: 0,
                segmentProgress: Array(Math.max(1, t.threads)).fill(100),
                error: undefined,
              };
            }
            return {
              ...t,
              status: "paused",
              speedBps: 0,
            };
          }),
        );
      } catch {
        // Ignore inspection errors on startup
      }
    })();
  }, [isTauri, isMainWindow, tasks]);

  // Persist tasks (throttled while actively downloading to eliminate 18x/sec JSON.stringify UI stutter)
  const lastTasksPersistAtRef = useRef<number>(0);
  const tasksPersistTimerRef = useRef<number | null>(null);
  const lastTasksSyncEmitAtRef = useRef<number>(0);
  useEffect(() => {
    if (!isMainWindow) return;
    const anyActive = tasks.some((t) => t.status === "downloading");
    const now = Date.now();

    const flushTasks = (list: DownloadTask[]) => {
      lastTasksPersistAtRef.current = Date.now();
      try {
        window.localStorage.setItem(STORAGE_KEYS.tasks, JSON.stringify(list));
      } catch {
        // Ignore quota
      }
      if (isTauri) {
        lastTasksSyncEmitAtRef.current = Date.now();
        void emit("tasks://synced", list);
      }
    };

    if (!anyActive || now - lastTasksPersistAtRef.current >= 1200) {
      if (tasksPersistTimerRef.current !== null) {
        window.clearTimeout(tasksPersistTimerRef.current);
        tasksPersistTimerRef.current = null;
      }
      flushTasks(tasks);
    } else {
      if (isTauri && now - lastTasksSyncEmitAtRef.current >= 650) {
        lastTasksSyncEmitAtRef.current = now;
        void emit("tasks://synced", tasks);
      }
      if (tasksPersistTimerRef.current === null) {
        tasksPersistTimerRef.current = window.setTimeout(() => {
          tasksPersistTimerRef.current = null;
          flushTasks(tasksRef.current);
        }, 1200);
      }
    }
  }, [tasks, isMainWindow, isTauri]);

  // Persist speed history (throttled every 2s during active downloads)
  const lastSpeedPersistAtRef = useRef<number>(0);
  const speedPersistTimerRef = useRef<number | null>(null);
  useEffect(() => {
    if (!isMainWindow) return;
    const now = Date.now();
    const flushSpeed = (hist: Record<string, number[]>) => {
      lastSpeedPersistAtRef.current = Date.now();
      try {
        window.localStorage.setItem(
          STORAGE_KEYS.speedHistory,
          JSON.stringify(hist),
        );
      } catch {
        // Ignore quota
      }
    };
    if (now - lastSpeedPersistAtRef.current >= 2000) {
      if (speedPersistTimerRef.current !== null) {
        window.clearTimeout(speedPersistTimerRef.current);
        speedPersistTimerRef.current = null;
      }
      flushSpeed(speedHistory);
    } else if (speedPersistTimerRef.current === null) {
      speedPersistTimerRef.current = window.setTimeout(() => {
        speedPersistTimerRef.current = null;
        flushSpeed(speedHistoryRef.current);
      }, 2000);
    }
  }, [speedHistory, isMainWindow]);

  useEffect(() => {
    if (!isMainWindow) return;
    const onBeforeUnload = () => {
      try {
        window.localStorage.setItem(
          STORAGE_KEYS.tasks,
          JSON.stringify(tasksRef.current),
        );
        window.localStorage.setItem(
          STORAGE_KEYS.speedHistory,
          JSON.stringify(speedHistoryRef.current),
        );
      } catch {
        // Ignore
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [isMainWindow]);

  useEffect(() => {
    if (!folderNotice) return;
    const t = window.setTimeout(() => setFolderNotice(null), 9000);
    return () => window.clearTimeout(t);
  }, [folderNotice]);

  // Silent startup check against GitHub Releases (once per launch when enabled)
  const updateCheckedBootRef = useRef(false);
  useEffect(() => {
    if (!isTauri || !isMainWindow || updateCheckedBootRef.current) return;
    updateCheckedBootRef.current = true;
    void downloadClient.consumePostUpdateNotice().then((notice) => {
      if (notice) setPostUpdateNotice(notice);
    });
    if (settings.autoCheckUpdates === false) return;
    const timer = window.setTimeout(() => {
      void downloadClient
        .checkForUpdates(settings.betaUpdates !== false)
        .then((res) => {
          if (res.updateAvailable) {
            setAvailableUpdate(res);
          }
        })
      .catch(() => {
        // Offline or no releases published yet
      });
    }, 1200);
    return () => window.clearTimeout(timer);
  }, [isTauri, isMainWindow, settings.autoCheckUpdates, settings.betaUpdates]);

  useEffect(() => {
    if (!isMainWindow) return;
    try {
      window.localStorage.setItem(
        STORAGE_KEYS.categories,
        JSON.stringify(categories),
      );
    } catch {
      // Ignore
    }
    if (isTauri) {
      void emit("categories://updated", categories);
    }
  }, [categories, isMainWindow, isTauri]);

  useLayoutEffect(() => {
    if (!categoryMenu || !categoryMenuRef.current) {
      setCategoryMenuAdjustedPos(null);
      return;
    }
    const rect = categoryMenuRef.current.getBoundingClientRect();
    const left = Math.max(8, Math.min(categoryMenu.x, window.innerWidth - rect.width - 8));
    const top = Math.max(8, Math.min(categoryMenu.y, window.innerHeight - rect.height - 8));
    setCategoryMenuAdjustedPos({ left, top });
  }, [categoryMenu]);

  useEffect(() => {
    if (!categoryMenu) return;
    const onDown = () => setCategoryMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setCategoryMenu(null);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [categoryMenu]);

  // Sync settings/engine across all windows
  useEffect(() => {
    if (!isTauri) return;
    let unlistenSettings: (() => void) | undefined;
    let unlistenEngine: (() => void) | undefined;

    void listen<AppSettings>("settings://updated", (e) => {
      setSettings(e.payload);
      window.localStorage.setItem(
        STORAGE_KEYS.settings,
        JSON.stringify(e.payload),
      );
    }).then((fn) => {
      unlistenSettings = fn;
    });

    void listen<DownloadEngineConfig>("engine://updated", (e) => {
      setEngineConfig(e.payload);
    }).then((fn) => {
      unlistenEngine = fn;
    });

    let unlistenToolbar: (() => void) | undefined;
    void listen<ToolbarPrefs>("toolbar://updated", (e) => {
      setToolbarPrefs(e.payload);
      try {
        window.localStorage.setItem(
          TOOLBAR_STORAGE_KEY,
          JSON.stringify(e.payload),
        );
      } catch {
        // Ignore
      }
    }).then((fn) => {
      unlistenToolbar = fn;
    });

    let unlistenSpeedUnit: (() => void) | undefined;
    void listen<SpeedUnit>("speedunit://updated", (e) => {
      setStoredSpeedUnit(e.payload);
      setSpeedUnitVersion(e.payload);
    }).then((fn) => {
      unlistenSpeedUnit = fn;
    });

    let unlistenCategories: (() => void) | undefined;
    if (!isMainWindow) {
      void listen<CategoryDef[]>("categories://updated", (e) => {
        setCategories(e.payload);
      }).then((fn) => {
        unlistenCategories = fn;
      });
    }

    return () => {
      unlistenSettings?.();
      unlistenEngine?.();
      unlistenToolbar?.();
      unlistenSpeedUnit?.();
      unlistenCategories?.();
    };
  }, [isTauri]);

  // Listen to Rust download progress events in BOTH main and details windows
  useEffect(() => {
    if (!isTauri || (!isMainWindow && windowLabel !== "details")) return;
    let unlisten: (() => void) | undefined;
    const pendingProgress = new Map<string, DownloadProgressEvent>();
    let flushTimer: number | null = null;

    const flushPendingProgress = () => {
      flushTimer = null;
      if (pendingProgress.size === 0) return;
      const batch = new Map(pendingProgress);
      pendingProgress.clear();

      setTasks((prev) => {
        let changed = false;
        const next = prev.map((t) => {
          const p = batch.get(t.id);
          if (!p) return t;
          changed = true;
          return {
            ...t,
            downloadedBytes:
              p.downloadedBytes > 0 ? p.downloadedBytes : t.downloadedBytes,
            totalBytes: p.totalBytes > 0 ? p.totalBytes : t.totalBytes,
            speedBps: p.speedBps,
            status: p.status,
            savePath: p.savePath || t.savePath,
            threads:
              p.segmentProgress.length > 0
                ? p.segmentProgress.length
                : t.threads,
            segmentProgress:
              p.segmentProgress.length > 0
                ? p.segmentProgress
                : t.segmentProgress,
            error: p.error,
          };
        });
        return changed ? next : prev;
      });
    };

    const scheduleProgressFlush = () => {
      if (flushTimer !== null) return;
      const delayMs = document.hidden ? 900 : 300;
      flushTimer = window.setTimeout(flushPendingProgress, delayMs);
    };

    void listen<DownloadProgressEvent>("download://progress", (event) => {
      const p = event.payload;
      const pre = prefetchMapRef.current[p.taskId];
      if (pre) {
        const nextDownloaded =
          p.downloadedBytes > 0 ? p.downloadedBytes : pre.task.downloadedBytes;
        const nextTotal =
          p.totalBytes > 0 ? p.totalBytes : pre.task.totalBytes;
        pre.task = {
          ...pre.task,
          downloadedBytes: nextDownloaded,
          totalBytes: nextTotal,
          speedBps: p.speedBps,
          status: p.status,
          savePath: p.savePath || pre.task.savePath,
          threads:
            p.segmentProgress.length > 0
              ? p.segmentProgress.length
              : pre.task.threads,
          segmentProgress:
            p.segmentProgress.length > 0
              ? p.segmentProgress
              : pre.task.segmentProgress,
          error: p.error,
        };
        if (p.status === "downloading") {
          const now = Date.now();
          const lastAt = lastSpeedSampleAtRef.current[p.taskId] ?? 0;
          if (now - lastAt >= 1000 || pre.speedHistory.length === 0) {
            lastSpeedSampleAtRef.current[p.taskId] = now;
            pre.speedHistory = [...pre.speedHistory, p.speedBps].slice(-60);
          }
        }
        const pct =
          nextTotal > 0
            ? Math.min(100, Math.round((nextDownloaded / nextTotal) * 100))
            : p.status === "completed"
              ? 100
              : 0;
        void emit("confirm://prefetch-progress", {
          taskId: p.taskId,
          pct,
          totalBytes: nextTotal,
        });
        return;
      }
      // Detect completion/failure synchronously via tasksRef (React 19 batches setTasks updaters asynchronously)
      let newlyCompleted: CompletedDownloadNotice | null = null;
      let newlyFailed = false;
      if (
        isMainWindow &&
        p.status === "completed" &&
        !completedNotifiedIdsRef.current.has(p.taskId)
      ) {
        const prevTask = tasksRef.current.find((t) => t.id === p.taskId);
        if (prevTask && prevTask.status !== "completed") {
          completedNotifiedIdsRef.current.add(p.taskId);
          newlyCompleted = {
            taskId: prevTask.id,
            fileName: prevTask.fileName,
            url: prevTask.url,
            savePath: p.savePath || prevTask.savePath,
            totalBytes:
              (p.totalBytes > 0 ? p.totalBytes : prevTask.totalBytes) ||
              (p.downloadedBytes > 0
                ? p.downloadedBytes
                : prevTask.downloadedBytes),
          };
          batchCompletedRef.current.count += 1;
          batchCompletedRef.current.totalBytes += newlyCompleted.totalBytes;
          batchCompletedRef.current.lastNotice = newlyCompleted;
        }
      } else if (
        isMainWindow &&
        p.status === "failed" &&
        !failedNotifiedIdsRef.current.has(p.taskId)
      ) {
        const prevTask = tasksRef.current.find((t) => t.id === p.taskId);
        if (prevTask && prevTask.status !== "failed") {
          failedNotifiedIdsRef.current.add(p.taskId);
          newlyFailed = true;
          batchCompletedRef.current.failed += 1;
        }
      }

      // Coalesce active "downloading" ticks to cut WebView2 React re-renders 4x-12x;
      // flush terminal state transitions (completed/failed/paused) immediately.
      pendingProgress.set(p.taskId, p);
      if (p.status !== "downloading") {
        if (flushTimer !== null) {
          window.clearTimeout(flushTimer);
          flushTimer = null;
        }
        flushPendingProgress();
      } else {
        scheduleProgressFlush();
      }

      if (isMainWindow && (newlyCompleted || newlyFailed)) {
        // Only open "Download complete" once ALL queued & downloading tasks in the current batch finish
        const remainingInQueue = tasksRef.current.some(
          (t) =>
            t.id !== p.taskId &&
            (t.status === "downloading" || t.status === "queued"),
        );
        const hasPendingDispatch = Array.from(dispatchingIdsRef.current).some(
          (did) => did !== p.taskId,
        );
        if (!remainingInQueue && !hasPendingDispatch) {
          const batch = batchCompletedRef.current;
          if (batch.count > 0 && batch.lastNotice) {
            const hideDlg =
              window.localStorage.getItem(HIDE_COMPLETE_DLG_KEY) === "true";
            const summaryNotice: CompletedDownloadNotice =
              batch.count === 1 && batch.failed === 0
                ? batch.lastNotice
                : {
                    ...batch.lastNotice,
                    totalBytes: batch.totalBytes,
                    batchCount: batch.count,
                    failedCount: batch.failed,
                  };
            batchCompletedRef.current = {
              count: 0,
              failed: 0,
              totalBytes: 0,
              lastNotice: null,
            };
            if (hideDlg) {
              void downloadClient.closeSubwindow("details");
            } else {
              window.localStorage.setItem(
                STORAGE_KEYS.completedNotice,
                JSON.stringify(summaryNotice),
              );
              void emit("complete://notice", summaryNotice);
              void downloadClient.openSubwindow({
                label: "download-complete",
                title:
                  (summaryNotice.batchCount ?? 1) > 1
                    ? "All downloads complete"
                    : "Download complete",
                width: 520,
                height: 318,
                minWidth: 460,
                minHeight: 295,
                resizable: false,
              });
            }
          } else {
            batchCompletedRef.current = {
              count: 0,
              failed: 0,
              totalBytes: 0,
              lastNotice: null,
            };
          }
        }
      }
      if (p.status === "downloading") {
        const now = Date.now();
        const lastAt = lastSpeedSampleAtRef.current[p.taskId] ?? 0;
        if (now - lastAt >= 1000) {
          lastSpeedSampleAtRef.current[p.taskId] = now;
          setSpeedHistory((prev) => {
            const existing = prev[p.taskId] ?? [];
            return { ...prev, [p.taskId]: [...existing, p.speedBps].slice(-60) };
          });
        }
      }
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      if (flushTimer !== null) window.clearTimeout(flushTimer);
      unlisten?.();
    };
  }, [isTauri, isMainWindow, windowLabel]);

  // Sub-window event listeners for media-picker and details
  useEffect(() => {
    if (!isTauri || isMainWindow) return;
    let u1: (() => void) | undefined;
    let u2: (() => void) | undefined;
    let u3: (() => void) | undefined;
    let u4: (() => void) | undefined;

    if (windowLabel === "media-picker") {
      void listen<MediaIndexResult>("media://result", (e) => {
        setMediaModalResult(e.payload);
      }).then((fn) => {
        u1 = fn;
      });
    }

    if (windowLabel === "confirm-download") {
      void listen<PendingConfirmDownload>("confirm://payload", (e) => {
        setConfirmPayload(e.payload);
      }).then((fn) => {
        u1 = fn;
      });
    }

    if (windowLabel === "download-complete") {
      void listen<CompletedDownloadNotice>("complete://notice", (e) => {
        setCompletedNotice(e.payload);
      }).then((fn) => {
        u1 = fn;
      });
    }

    if (windowLabel === "details") {
      void listen<string>("details://select", (e) => {
        setDetailsTaskId(e.payload);
      }).then((fn) => {
        u2 = fn;
      });
      void listen<DownloadTask[]>("tasks://synced", (e) => {
        setTasks(e.payload);
      }).then((fn) => {
        u3 = fn;
      });
      void listen<Record<string, number[]>>("speed://synced", (e) => {
        setSpeedHistory(e.payload);
      }).then((fn) => {
        u4 = fn;
      });
    }
    return () => {
      u1?.();
      u2?.();
      u3?.();
      u4?.();
    };
  }, [isTauri, isMainWindow, windowLabel]);

  const openTransferWindowForTask = useCallback(
    (id: string) => {
      if (isTauri) {
        window.localStorage.setItem(STORAGE_KEYS.detailsTaskId, id);
        void emit("details://select", id);
        void downloadClient.openSubwindow({
          label: "details",
          title: "Live Transfer",
          width: 710,
          height: 580,
          minWidth: 560,
          minHeight: 490,
        });
      } else {
        setDetailsTaskId(id);
      }
    },
    [isTauri],
  );

  const resolveAndPrepareCategoryDir = useCallback(
    async (
      categoryId: string,
      explicitDir?: string,
      notifyIfCreated = true,
    ): Promise<string> => {
      const base = (engineConfig.downloadDir || "").replace(/[\\/]+$/, "");
      const cat = categories.find((c) => c.id === categoryId);
      const fallbackFolderName =
        cat?.label?.trim().replace(/[<>:"/\\|?*]+/g, "") ||
        (categoryId === "videos"
          ? "Videos"
          : categoryId === "rhythm"
            ? "Rhythm"
            : categoryId === "pictures"
              ? "Pictures"
              : categoryId === "documents"
                ? "Documents"
                : categoryId === "archive"
                  ? "Archive"
                  : categoryId === "programs"
                    ? "Programs"
                    : "Other");
      const defaultCatDir = engineConfig.organizeByCategory
        ? `${base}\\${fallbackFolderName}`
        : base;
      const desiredDir =
        explicitDir?.trim() || cat?.saveDir?.trim() || defaultCatDir;

      try {
        const prep = await downloadClient.prepareSaveFolder(
          desiredDir,
          defaultCatDir,
        );
        if (notifyIfCreated && !prep.existed) {
          setFolderNotice({
            id: Date.now(),
            categoryId,
            title: prep.usedFallback
              ? "Folder not found — created default location"
              : "Folder not found — created automatically",
            detail: prep.usedFallback
              ? `Could not access "${prep.originalMissing ?? desiredDir}". Saving to "${prep.resolvedDir}".`
              : `Created "${prep.resolvedDir}" and started download.`,
          });
        }
        return prep.resolvedDir;
      } catch {
        return defaultCatDir;
      }
    },
    [categories, engineConfig.downloadDir, engineConfig.organizeByCategory],
  );

  const handleProbeAndAdd = useCallback(
    async (
      url: string,
      threads: number,
      customName?: string,
      categoryOverride?: string,
      customDir?: string,
      autoOpenTransfer = true,
    ) => {
      const probe = await downloadClient.probeUrl(url);
      const taskId = `dl_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const fileName = cleanDownloadName(customName || probe.fileName);
      const effectiveThreads = probe.supportsRanges
        ? Math.max(4, Math.min(24, threads))
        : 1;
      const ext = fileName.split(".").pop()?.toLowerCase() ?? "";
      const matchedCategory =
        categoryOverride ||
        categories.find((c) => c.extensions.includes(ext))?.id ||
        inferCategoryFromMime(probe.mimeType) ||
        probe.category;

      const resolvedDir = await resolveAndPrepareCategoryDir(
        matchedCategory,
        customDir,
        true,
      );

      const newTask: DownloadTask = {
        id: taskId,
        url: probe.url,
        fileName,
        category: matchedCategory,
        mimeType: probe.mimeType,
        totalBytes: probe.totalBytes,
        downloadedBytes: 0,
        speedBps: 0,
        status: "downloading",
        threads: effectiveThreads,
        supportsRanges: probe.supportsRanges,
        savePath: "",
        segmentProgress: Array.from({ length: effectiveThreads }, () => 0),
        addedAt: new Date().toLocaleTimeString(),
      };

      setTasks((prev) => [newTask, ...prev]);
      setSelectedTaskIds([taskId]);
      setSpeedHistory((prev) => ({ ...prev, [taskId]: [0] }));

      const savePath = await downloadClient.startDownload({
        taskId,
        url: probe.url,
        fileName,
        downloadDir: resolvedDir,
        threads: effectiveThreads,
        organizeByCategory: false,
        skipExistingFiles: engineConfig.skipExistingFiles,
        autoVerifyChecksum: engineConfig.autoVerifyChecksum,
        autoExtractArchives: engineConfig.autoExtractArchives,
      });

      setTasks((prev) =>
        prev.map((t) => (t.id === taskId ? { ...t, savePath } : t)),
      );
      if (autoOpenTransfer) {
        openTransferWindowForTask(taskId);
      }
    },
    [categories, engineConfig, openTransferWindowForTask, resolveAndPrepareCategoryDir],
  );

  const handleQueueMediaEntries = useCallback(
    async (entries: MediaEntry[], quality: string) => {
      if (entries.length === 0) return;
      const fmt = parseMediaFormatMeta(quality);
      const targetCategory = fmt.isAudio ? "rhythm" : "videos";
      const resolvedDir = await resolveAndPrepareCategoryDir(
        targetCategory,
        undefined,
        true,
      );
      const mediaThreads = Math.max(4, Math.min(24, engineConfig.threadsPerFile));
      const baseTs = Date.now();
      const newTasks: DownloadTask[] = entries.map((entry, idx) => {
        const taskId = `media_${baseTs}_${idx}_${Math.random().toString(36).slice(2, 6)}`;
        const cleanTitle = cleanDownloadName(entry.title, 90);
        return {
          id: taskId,
          url: entry.url,
          fileName: `${cleanTitle}.${fmt.ext}`,
          category: targetCategory,
          mimeType: fmt.mimeType,
          totalBytes: 0,
          downloadedBytes: 0,
          speedBps: 0,
          status: "queued",
          threads: mediaThreads,
          supportsRanges: true,
          savePath: `${resolvedDir}\\${cleanTitle}.${fmt.ext}`,
          segmentProgress: Array.from({ length: mediaThreads }, () => 0),
          addedAt: new Date().toLocaleTimeString(),
          mediaQuality: quality,
        };
      });

      setTasks((prev) => [...newTasks, ...prev]);
      setSelectedTaskIds([newTasks[0].id]);
      setSpeedHistory((prev) => {
        const next = { ...prev };
        for (const t of newTasks) next[t.id] = [0];
        return next;
      });

      downloadClient.logEvent(
        "info",
        "queue",
        `QUEUED ${newTasks.length} media item(s) quality=${quality} threads=${mediaThreads} maxConcurrent=${Math.max(1, Math.min(3, engineConfig.maxConcurrentDownloads || 3))}`,
        newTasks.length === 1 ? newTasks[0].id : undefined,
      );

      if (newTasks.length === 1) {
        openTransferWindowForTask(newTasks[0].id);
      }
    },
    [
      engineConfig.maxConcurrentDownloads,
      engineConfig.threadsPerFile,
      openTransferWindowForTask,
      resolveAndPrepareCategoryDir,
    ],
  );

  const handleQueueBatchUrls = useCallback(
    async (urls: string[]) => {
      const threads = Math.max(4, Math.min(24, engineConfig.threadsPerFile));
      const baseTs = Date.now();
      const queued: DownloadTask[] = [];
      for (let idx = 0; idx < urls.length; idx++) {
        const u = urls[idx];
        const isMedia = isKnownMediaSite(u);
        const taskId = `${isMedia ? "media" : "dl"}_${baseTs}_${idx}_${Math.random().toString(36).slice(2, 6)}`;
        const rawSeg = u.split("/").pop()?.split("?")[0] || (isMedia ? "video.mp4" : "download");
        const cleanName = cleanDownloadName(rawSeg, 90);
        const ext = cleanName.split(".").pop()?.toLowerCase() ?? "";
        const category = isMedia
          ? "videos"
          : categories.find((c) => c.extensions.includes(ext))?.id || "other";
        const resolvedDir = await resolveAndPrepareCategoryDir(category, undefined, true);
        queued.push({
          id: taskId,
          url: u,
          fileName: cleanName,
          category,
          mimeType: isMedia ? "video/mp4" : "application/octet-stream",
          totalBytes: 0,
          downloadedBytes: 0,
          speedBps: 0,
          status: "queued",
          threads,
          supportsRanges: true,
          savePath: `${resolvedDir}\\${cleanName}`,
          segmentProgress: Array.from({ length: threads }, () => 0),
          addedAt: new Date().toLocaleTimeString(),
          mediaQuality: isMedia ? "best" : undefined,
        });
      }
      if (queued.length > 0) {
        downloadClient.logEvent(
          "info",
          "queue",
          `BATCH queued ${queued.length} URL(s) threads=${threads}`,
        );
        setTasks((prev) => [...queued, ...prev]);
        setSelectedTaskIds([queued[0].id]);
      }
    },
    [categories, engineConfig.threadsPerFile, resolveAndPrepareCategoryDir],
  );

  const handlePauseTask = useCallback(async (id: string) => {
    const existing = tasksRef.current.find((t) => t.id === id);
    if (!existing || existing.status === "completed") return;
    if (existing.status === "downloading") {
      if (id.startsWith("media_")) {
        await downloadClient.stopMediaDownload(id);
      } else {
        await downloadClient.pauseDownload(id);
      }
    }
    dispatchingIdsRef.current.delete(id);
    setTasks((prev) =>
      prev.map((t) =>
        t.id === id && t.status !== "completed"
          ? { ...t, status: "paused", speedBps: 0 }
          : t,
      ),
    );
  }, []);

  const dispatchingIdsRef = useRef<Set<string>>(new Set());

  const handleResumeTask = useCallback(
    async (id: string, overrideTarget?: DownloadTask) => {
      const target = overrideTarget ?? tasksRef.current.find((t) => t.id === id);
      if (!target) return;
      if (!overrideTarget && (target.status === "completed" || target.status === "downloading")) {
        return;
      }

      const maxConcurrent = Math.max(1, Math.min(3, engineConfig.maxConcurrentDownloads || 3));
      if (!overrideTarget) {
        const activeCount = tasksRef.current.filter(
          (t) => t.id !== id && t.status === "downloading",
        ).length;
        const dispatchingCount = Array.from(dispatchingIdsRef.current).filter(
          (dId) => dId !== id,
        ).length;
        if (activeCount + dispatchingCount >= maxConcurrent) {
          downloadClient.logEvent(
            "debug",
            "queue",
            `WAITING slot busy (${activeCount + dispatchingCount}/${maxConcurrent}) -> kept queued "${target.fileName}"`,
            id,
          );
          setTasks((prev) =>
            prev.map((t) =>
              t.id === id && t.status !== "completed"
                ? { ...t, status: "queued", error: undefined }
                : t,
            ),
          );
          return;
        }
        dispatchingIdsRef.current.add(id);
      }

      try {
        const resolvedDir = await resolveAndPrepareCategoryDir(
          target.category,
          undefined,
          true,
        );
        // Update tasksRef optimistically alongside setTasks so concurrent queue ticks never double-dispatch
        tasksRef.current = tasksRef.current.map((t) =>
          t.id === id ? { ...t, status: "downloading", error: undefined } : t,
        );
        setTasks((prev) =>
          prev.map((t) =>
            t.id === id ? { ...t, status: "downloading", error: undefined } : t,
          ),
        );
        if (target.id.startsWith("media_")) {
          const cleanTitle = cleanDownloadName(
            target.fileName.replace(/\.[^.]+$/, ""),
            90,
          );
          await downloadClient.startMediaDownload({
            taskId: target.id,
            url: target.url,
            title: cleanTitle,
            quality: target.mediaQuality || "best",
            downloadDir: resolvedDir,
            organizeByCategory: false,
            threads: Math.max(1, Math.min(24, engineConfig.threadsPerFile)),
            referrer: target.referrer,
            skipExistingFiles: engineConfig.skipExistingFiles,
          });
          return;
        }
        await downloadClient.startDownload({
          taskId: target.id,
          url: target.url,
          fileName: target.fileName,
          downloadDir: resolvedDir,
          threads: target.threads,
          organizeByCategory: false,
          skipExistingFiles: engineConfig.skipExistingFiles,
          autoVerifyChecksum: engineConfig.autoVerifyChecksum,
          autoExtractArchives: engineConfig.autoExtractArchives,
        });
      } catch (err) {
        dispatchingIdsRef.current.delete(id);
        throw err;
      }
    },
    [engineConfig, resolveAndPrepareCategoryDir],
  );

  // Respect maxConcurrentDownloads (1-3 max) strictly across active + dispatching tasks
  useEffect(() => {
    if (!isMainWindow || !isTauri) return;
    const activeIds = new Set(
      tasks.filter((t) => t.status === "downloading").map((t) => t.id),
    );
    for (const id of Array.from(dispatchingIdsRef.current)) {
      const found = tasks.find((t) => t.id === id);
      if (!found || found.status !== "queued" || activeIds.has(id)) {
        dispatchingIdsRef.current.delete(id);
      }
    }
    const maxConcurrent = Math.max(1, Math.min(3, engineConfig.maxConcurrentDownloads || 3));
    const inFlightCount = activeIds.size + dispatchingIdsRef.current.size;
    const slots = Math.max(0, maxConcurrent - inFlightCount);

    const queuedReady = tasks.filter(
      (t) => t.status === "queued" && !dispatchingIdsRef.current.has(t.id),
    );
    const toStart = slots > 0 ? queuedReady.slice(0, slots) : [];

    for (let idx = 0; idx < toStart.length; idx++) {
      const t = toStart[idx];
      dispatchingIdsRef.current.add(t.id);
      downloadClient.logEvent(
        "info",
        "queue",
        `DISPATCH slot ${inFlightCount + idx + 1}/${maxConcurrent} -> "${t.fileName}"`,
        t.id,
      );
      void handleResumeTask(t.id, t).catch((err) => {
        dispatchingIdsRef.current.delete(t.id);
        downloadClient.logEvent(
          "error",
          "queue",
          `DISPATCH failed "${t.fileName}": ${err instanceof Error ? err.message : String(err)}`,
          t.id,
        );
      });
    }

    // Lookahead pre-warmer: silently resolve the next 2 queued media tracks into Rust probe_cache
    // while active slots download/convert so the next track starts with a 0ms cache HIT!
    const lookaheadMediaUrls = queuedReady
      .slice(toStart.length)
      .filter((t) => t.id.startsWith("media_"))
      .slice(0, 2)
      .map((t) => t.url);
    if (lookaheadMediaUrls.length > 0) {
      void downloadClient.prewarmMediaUrls(lookaheadMediaUrls);
    }
  }, [tasks, engineConfig.maxConcurrentDownloads, handleResumeTask, isMainWindow, isTauri]);

  const handleRemoveTask = useCallback((id: string) => {
    setDeleteConfirmIds([id]);
  }, []);

  const handlePauseTasks = useCallback(
    async (ids: string[]) => {
      for (const id of ids) {
        await handlePauseTask(id);
      }
    },
    [handlePauseTask],
  );

  // Enqueue selected resumable tasks so Ctrl+A -> Resume respects the 1-3 concurrent download queue
  const handleResumeTasks = useCallback(async (ids: string[]) => {
    if (ids.length === 0) return;
    const idSet = new Set(ids);
    setTasks((prev) =>
      prev.map((t) =>
        idSet.has(t.id) && (t.status === "paused" || t.status === "failed")
          ? { ...t, status: "queued", error: undefined }
          : t,
      ),
    );
  }, []);

  const handleRemoveTasks = useCallback((ids: string[]) => {
    if (ids.length > 0) {
      setDeleteConfirmIds(ids);
    }
  }, []);

  const executeConfirmedDelete = useCallback(
    async (deleteFromDisk: boolean) => {
      const idSet = new Set(deleteConfirmIds);
      const targets = tasks.filter((t) => idSet.has(t.id));
      const hadActive = targets.some((t) => t.status === "downloading");

      for (const t of targets) {
        if (t.status === "downloading") {
          await handlePauseTask(t.id);
        }
      }

      if (deleteFromDisk) {
        if (hadActive) {
          await new Promise((r) => setTimeout(r, 150));
        }
        const paths = targets
          .map((t) => t.savePath)
          .filter((p): p is string => Boolean(p && p.trim()));
        if (paths.length > 0) {
          await downloadClient.deleteDownloadedFiles(paths);
        }
      }

      for (const t of targets) {
        const shouldRemovePartial =
          t.status !== "completed" || deleteFromDisk ? t.savePath || null : null;
        void downloadClient.cleanupTaskTemp(t.id, shouldRemovePartial).catch(() => {});
      }

      setTasks((prev) => prev.filter((t) => !idSet.has(t.id)));
      setSelectedTaskIds((prev) => prev.filter((x) => !idSet.has(x)));
      setSpeedHistory((prev) => {
        const next = { ...prev };
        for (const id of idSet) delete next[id];
        return next;
      });
      if (detailsTaskId && idSet.has(detailsTaskId)) {
        setDetailsTaskId(null);
        void downloadClient.closeSubwindow("details");
      }
      setDeleteConfirmIds([]);
    },
    [deleteConfirmIds, tasks, handlePauseTask, detailsTaskId],
  );

  const handleMoveTasksCategory = useCallback(
    (ids: string[], categoryId: string) => {
      const idSet = new Set(ids);
      const completedToMove = tasks.filter(
        (t) => idSet.has(t.id) && t.status === "completed" && Boolean(t.savePath),
      );
      setTasks((prev) =>
        prev.map((t) => (idSet.has(t.id) ? { ...t, category: categoryId } : t)),
      );
      if (completedToMove.length > 0 && isTauri) {
        void (async () => {
          const targetDir = await resolveAndPrepareCategoryDir(
            categoryId,
            undefined,
            true,
          );
          for (const task of completedToMove) {
            try {
              const movedPath = await downloadClient.moveDownloadedFile(
                task.savePath,
                targetDir,
              );
              if (movedPath && movedPath !== task.savePath) {
                setTasks((prev) =>
                  prev.map((t) =>
                    t.id === task.id ? { ...t, savePath: movedPath } : t,
                  ),
                );
              }
            } catch {
              // Keep task category updated even if source file was manually moved/deleted
            }
          }
        })();
      }
    },
    [tasks, isTauri, resolveAndPrepareCategoryDir],
  );

  const handleRedownloadTasks = useCallback(
    async (ids: string[]) => {
      if (ids.length === 0) return;
      const idSet = new Set(ids);
      for (const id of ids) {
        completedNotifiedIdsRef.current.delete(id);
        failedNotifiedIdsRef.current.delete(id);
        const existing = tasksRef.current.find((t) => t.id === id);
        if (existing?.status === "downloading") {
          await handlePauseTask(id);
        }
        await downloadClient.cleanupTaskTemp(id, null).catch(() => {});
      }
      setSpeedHistory((prev) => {
        const next = { ...prev };
        for (const id of ids) next[id] = [0];
        return next;
      });
      setTasks((prev) =>
        prev.map((t) =>
          idSet.has(t.id)
            ? {
                ...t,
                downloadedBytes: 0,
                speedBps: 0,
                status: "queued",
                segmentProgress: t.segmentProgress.map(() => 0),
                error: undefined,
              }
            : t,
        ),
      );
    },
    [handlePauseTask],
  );

  const handleRenameTask = useCallback(
    async (id: string, newName: string) => {
      const target = tasks.find((t) => t.id === id);
      if (!target) return;
      const trimmed = newName.trim();
      if (!trimmed) return;
      let nextPath = target.savePath;
      if (target.savePath) {
        try {
          nextPath = await downloadClient.renameDownloadedFile(
            target.savePath,
            trimmed,
          );
        } catch {
          // Keep UI name updated even if file hasn't been created on disk yet
        }
      }
      const nextBase = nextPath
        ? nextPath.split(/[/\\]/).pop() || trimmed
        : trimmed;
      setTasks((prev) =>
        prev.map((t) =>
          t.id === id ? { ...t, fileName: nextBase, savePath: nextPath } : t,
        ),
      );
    },
    [tasks],
  );

  const handleRefreshTaskUrl = useCallback((id: string, newUrl: string) => {
    const clean = newUrl.trim();
    if (!clean) return;
    setTasks((prev) =>
      prev.map((t) =>
        t.id === id ? { ...t, url: clean, error: undefined } : t,
      ),
    );
  }, []);

  const handleQueueState = useCallback(
    async (ids: string[], action: "enqueue" | "dequeue") => {
      const idSet = new Set(ids);
      if (action === "dequeue") {
        for (const t of tasks) {
          if (idSet.has(t.id) && t.status === "downloading") {
            await handlePauseTask(t.id);
          }
        }
        setTasks((prev) =>
          prev.map((t) =>
            idSet.has(t.id) && (t.status === "queued" || t.status === "downloading")
              ? { ...t, status: "paused", speedBps: 0 }
              : t,
          ),
        );
      } else {
        setTasks((prev) =>
          prev.map((t) =>
            idSet.has(t.id) && t.status !== "completed"
              ? { ...t, status: "queued", speedBps: 0 }
              : t,
          ),
        );
      }
    },
    [tasks, handlePauseTask],
  );

  // Unified smart URL handler: detects video/playlist pages vs direct files
  const handleSmartUrlSubmit = useCallback(
    async (url: string, categoryOverride?: string, customDir?: string) => {
      let treatAsMedia = isKnownMediaSite(url);
      if (!treatAsMedia) {
        try {
          const probe = await downloadClient.probeUrl(url);
          if (probe.mimeType.toLowerCase().includes("text/html")) {
            treatAsMedia = true;
          }
        } catch {
          treatAsMedia = true;
        }
      }

      if (treatAsMedia && isTauri) {
        const normKey = url.trim();
        if (indexingUrlSetRef.current.has(normKey)) {
          return;
        }
        indexingUrlSetRef.current.add(normKey);
        try {
          const res = await downloadClient.indexMediaUrl(url, false);
          window.localStorage.setItem(
            STORAGE_KEYS.pendingMedia,
            JSON.stringify(res),
          );
          await emit("media://result", res);
          await downloadClient.openSubwindow({
            label: "media-picker",
            title: "Download Video / Playlist",
            width: res.entries.length > 1 ? 640 : 540,
            height: res.entries.length > 1 ? 610 : 480,
            minWidth: 520,
            minHeight: res.entries.length > 1 ? 540 : 400,
          });
        } finally {
          indexingUrlSetRef.current.delete(normKey);
        }
        return;
      }

      if (isTauri && !isMainWindow) {
        await emit("action://start-direct", {
          url,
          categoryOverride,
          customDir,
        });
        void downloadClient.closeSubwindow("add-url");
      } else {
        await handleProbeAndAdd(
          url,
          engineConfig.threadsPerFile,
          undefined,
          categoryOverride,
          customDir,
        );
      }
    },
    [isTauri, isMainWindow, handleProbeAndAdd, engineConfig.threadsPerFile],
  );

  const cancelPrefetchTask = useCallback(async (prefetchId?: string) => {
    if (!prefetchId) return;
    const entry = prefetchMapRef.current[prefetchId];
    if (!entry) return;
    delete prefetchMapRef.current[prefetchId];
    if (prefetchId.startsWith("media_")) {
      await downloadClient.stopMediaDownload(prefetchId);
    } else {
      await downloadClient.pauseDownload(prefetchId);
    }
    const savePath = entry.task.savePath;
    void downloadClient
      .cleanupTaskTemp(prefetchId, savePath || null)
      .catch(() => {});
  }, []);

  const startSpeculativePrefetch = useCallback(
    async (pending: PendingConfirmDownload): Promise<string | undefined> => {
      if (!isTauri) return undefined;
      const threads = Math.max(4, Math.min(24, engineConfig.threadsPerFile));
      const isMedia = Boolean(pending.isMedia);
      const cleanName = cleanDownloadName(pending.fileName, 90);
      const ext = cleanName.split(".").pop()?.toLowerCase() ?? "";
      const isAudioExt = ["mp3", "m4a", "wav", "flac", "ogg", "opus", "aac"].includes(ext);
      const fmt = parseMediaFormatMeta(pending.quality);
      const isAudio = fmt.isAudio || isAudioExt;
      const taskId = isMedia
        ? `media_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
        : `dl_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

      const category =
        pending.category ||
        (isAudio ? "rhythm" : isMedia ? "videos" : undefined) ||
        categories.find((c) => c.extensions.includes(ext))?.id ||
        "other";

      let rememberedDir: string | undefined = categories
        .find((c) => c.id === category)
        ?.saveDir?.trim();
      if (!rememberedDir) {
        try {
          const raw = window.localStorage.getItem("threadlink_cat_dirs_v1");
          if (raw) {
            const parsed = JSON.parse(raw) as Record<string, string>;
            rememberedDir = parsed[category];
          }
        } catch {
          // Ignore
        }
      }

      const resolvedDir = await resolveAndPrepareCategoryDir(
        category,
        rememberedDir,
        false,
      );

      const initialTask: DownloadTask = {
        id: taskId,
        url: pending.url,
        fileName: cleanName,
        category,
        mimeType: isAudio
          ? "audio/mpeg"
          : isMedia
            ? "video/mp4"
            : "application/octet-stream",
        totalBytes: pending.sizeBytes ?? 0,
        downloadedBytes: 0,
        speedBps: 0,
        status: "downloading",
        threads,
        supportsRanges: true,
        savePath: "",
        segmentProgress: Array.from({ length: threads }, () => 0),
        addedAt: new Date().toLocaleTimeString(),
        mediaQuality: pending.quality,
        referrer: pending.referrer,
      };

      prefetchMapRef.current[taskId] = {
        task: initialTask,
        speedHistory: [0],
        initialDir: rememberedDir,
      };

      try {
        let savePath = "";
        if (isMedia) {
          const stem = cleanDownloadName(cleanName.replace(/\.[^.]+$/, ""), 90);
          savePath = await downloadClient.startMediaDownload({
            taskId,
            url: pending.url,
            title: stem,
            quality: pending.quality || "best",
            downloadDir: resolvedDir,
            organizeByCategory: false,
            threads,
            referrer: pending.referrer,
            skipExistingFiles: engineConfig.skipExistingFiles,
          });
        } else {
          savePath = await downloadClient.startDownload({
            taskId,
            url: pending.url,
            fileName: cleanName,
            downloadDir: resolvedDir,
            threads,
            organizeByCategory: false,
            skipExistingFiles: engineConfig.skipExistingFiles,
            autoVerifyChecksum: engineConfig.autoVerifyChecksum,
            autoExtractArchives: engineConfig.autoExtractArchives,
          });
        }
        if (prefetchMapRef.current[taskId]) {
          prefetchMapRef.current[taskId].task.savePath = savePath;
        }
        return taskId;
      } catch {
        delete prefetchMapRef.current[taskId];
        return undefined;
      }
    },
    [isTauri, engineConfig, categories, resolveAndPrepareCategoryDir],
  );

  const handleConfirmedDownload = useCallback(
    async (payload: ConfirmedDownloadPayload) => {
      const threads = Math.max(4, Math.min(24, engineConfig.threadsPerFile));
      const cleanName = cleanDownloadName(payload.fileName);

      if (!payload.startImmediately) {
        if (payload.prefetchTaskId) {
          await cancelPrefetchTask(payload.prefetchTaskId);
        }
        const nameExt = cleanName.split(".").pop()?.toLowerCase() ?? "";
        const isAudio =
          payload.quality === "mp3" ||
          payload.quality === "m4a" ||
          ["mp3", "m4a", "wav", "flac", "ogg", "opus", "aac"].includes(nameExt);
        const taskId = payload.isMedia
          ? `media_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
          : `dl_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        const queuedTask: DownloadTask = {
          id: taskId,
          url: payload.url,
          fileName: cleanName,
          category: payload.category,
          mimeType: isAudio
            ? "audio/mpeg"
            : payload.isMedia
              ? "video/mp4"
              : "application/octet-stream",
          totalBytes: payload.sizeBytes ?? 0,
          downloadedBytes: 0,
          speedBps: 0,
          status: "paused",
          threads,
          supportsRanges: true,
          savePath: payload.customDir
            ? `${payload.customDir}\\${cleanName}`
            : "",
          segmentProgress: Array.from({ length: threads }, () => 0),
          addedAt: new Date().toLocaleTimeString(),
          mediaQuality: payload.quality,
          referrer: payload.referrer,
        };
        setTasks((prev) => [queuedTask, ...prev]);
        setSelectedTaskIds([taskId]);
        return;
      }

      // Fast-path: promote the already-running speculative background pre-download!
      if (payload.prefetchTaskId && prefetchMapRef.current[payload.prefetchTaskId]) {
        const pre = prefetchMapRef.current[payload.prefetchTaskId];
        const sameName =
          pre.task.fileName.toLowerCase() === cleanName.toLowerCase();
        const sameDir = (pre.initialDir || "") === (payload.customDir || "");
        const sameCat = pre.task.category === payload.category;

        if (sameName && sameDir && sameCat) {
          delete prefetchMapRef.current[payload.prefetchTaskId];
          const promotedTask: DownloadTask = {
            ...pre.task,
            fileName: cleanName,
            category: payload.category,
          };
          setTasks((prev) => {
            const next = [promotedTask, ...prev];
            try {
              window.localStorage.setItem(STORAGE_KEYS.tasks, JSON.stringify(next));
            } catch {
              // Ignore
            }
            if (isTauri) void emit("tasks://synced", next);
            return next;
          });
          setSpeedHistory((prev) => {
            const next = { ...prev, [promotedTask.id]: pre.speedHistory };
            try {
              window.localStorage.setItem(
                STORAGE_KEYS.speedHistory,
                JSON.stringify(next),
              );
            } catch {
              // Ignore
            }
            if (isTauri) void emit("speed://synced", next);
            return next;
          });
          setSelectedTaskIds([promotedTask.id]);
          if (promotedTask.status === "completed") {
            const hideDlg =
              window.localStorage.getItem(HIDE_COMPLETE_DLG_KEY) === "true";
            void downloadClient.closeSubwindow("confirm-download");
            if (!hideDlg) {
              const notice: CompletedDownloadNotice = {
                taskId: promotedTask.id,
                fileName: promotedTask.fileName,
                url: promotedTask.url,
                savePath: promotedTask.savePath,
                totalBytes:
                  promotedTask.totalBytes || promotedTask.downloadedBytes,
              };
              window.localStorage.setItem(
                STORAGE_KEYS.completedNotice,
                JSON.stringify(notice),
              );
              void emit("complete://notice", notice);
              void downloadClient.openSubwindow({
                label: "download-complete",
                title: "Download complete",
                width: 520,
                height: 318,
                minWidth: 460,
                minHeight: 295,
                resizable: false,
              });
            }
          } else {
            openTransferWindowForTask(promotedTask.id);
          }
          return;
        }

        // User changed file name, category, or save folder: cancel pre-download and start cleanly
        await cancelPrefetchTask(payload.prefetchTaskId);
      }

      if (payload.isMedia) {
        const nameExt = cleanName.split(".").pop()?.toLowerCase() ?? "";
        const isAudioExt = ["mp3", "m4a", "wav", "flac", "ogg", "opus", "aac"].includes(nameExt);
        const fmt = parseMediaFormatMeta(payload.quality);
        const isAudio = fmt.isAudio || isAudioExt;
        const ext = fmt.isAudio
          ? fmt.ext
          : isAudioExt
            ? nameExt
            : fmt.ext;
        const stem = cleanDownloadName(cleanName.replace(/\.[^.]+$/, ""), 90);
        const resolvedQuality =
          payload.quality || (ext === "m4a" ? "m4a" : isAudio ? "mp3" : "best");
        const targetCategory = payload.category || (isAudio ? "rhythm" : "videos");
        const resolvedDir = await resolveAndPrepareCategoryDir(
          targetCategory,
          payload.customDir,
          true,
        );
        const taskId = `media_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        const newTask: DownloadTask = {
          id: taskId,
          url: payload.url,
          fileName: `${stem}.${ext}`,
          category: targetCategory,
          mimeType: isAudio ? fmt.mimeType : fmt.mimeType,
          totalBytes: payload.sizeBytes ?? 0,
          downloadedBytes: 0,
          speedBps: 0,
          status: "downloading",
          threads,
          supportsRanges: true,
          savePath: "",
          segmentProgress: Array.from({ length: threads }, () => 0),
          addedAt: new Date().toLocaleTimeString(),
          mediaQuality: resolvedQuality,
          referrer: payload.referrer,
        };
        setTasks((prev) => [newTask, ...prev]);
        setSelectedTaskIds([taskId]);
        setSpeedHistory((prev) => ({ ...prev, [taskId]: [0] }));

        const savePath = await downloadClient.startMediaDownload({
          taskId,
          url: payload.url,
          title: stem,
          quality: resolvedQuality,
          downloadDir: resolvedDir,
          organizeByCategory: false,
          threads,
          referrer: payload.referrer,
          skipExistingFiles: engineConfig.skipExistingFiles,
        });
        setTasks((prev) =>
          prev.map((t) => (t.id === taskId ? { ...t, savePath } : t)),
        );
        openTransferWindowForTask(taskId);
        return;
      }

      await handleProbeAndAdd(
        payload.url,
        threads,
        cleanName,
        payload.category,
        payload.customDir,
        true,
      );
    },
    [
      isTauri,
      engineConfig,
      handleProbeAndAdd,
      openTransferWindowForTask,
      cancelPrefetchTask,
      resolveAndPrepareCategoryDir,
    ],
  );

  // Latest callbacks ref so Tauri listeners never leak duplicate subscriptions on re-render
  const mainActionHandlersRef = useRef({
    threadsPerFile: engineConfig.threadsPerFile,
    handleSmartUrlSubmit,
    handleProbeAndAdd,
    handleQueueMediaEntries,
    handleQueueBatchUrls,
    handleConfirmedDownload,
    startSpeculativePrefetch,
    cancelPrefetchTask,
    handlePauseTask,
    handleResumeTask,
    handleRemoveTask,
  });
  mainActionHandlersRef.current = {
    threadsPerFile: engineConfig.threadsPerFile,
    handleSmartUrlSubmit,
    handleProbeAndAdd,
    handleQueueMediaEntries,
    handleQueueBatchUrls,
    handleConfirmedDownload,
    startSpeculativePrefetch,
    cancelPrefetchTask,
    handlePauseTask,
    handleResumeTask,
    handleRemoveTask,
  };

  // Main window listens to bridge + sub-window actions (registered once)
  useEffect(() => {
    if (!isTauri || !isMainWindow) return;
    let disposed = false;
    const unsubs: (() => void)[] = [];

    const register = (p: Promise<() => void>) => {
      void p.then((unsub) => {
        if (disposed) {
          unsub();
        } else {
          unsubs.push(unsub);
        }
      });
    };

    register(
      listen<{
        url?: string;
        urls?: string[];
        fileName?: string;
        title?: string;
        quality?: string;
        sizeBytes?: number;
        isMedia?: boolean;
        referrer?: string;
        mode?: string;
      }>("bridge://queue", async (e) => {
        const {
          url,
          urls,
          fileName,
          title,
          quality,
          sizeBytes,
          isMedia,
          referrer,
          mode,
        } = e.payload;
        const h = mainActionHandlersRef.current;

        if (url && mode === "confirm_download") {
          const isAudio =
            quality === "mp3" ||
            quality === "m4a" ||
            /\.(mp3|m4a|wav|flac|ogg|opus|aac)$/i.test(fileName || "");
          const ext =
            quality === "mp3" || quality === "m4a"
              ? quality
              : isAudio
                ? (fileName?.split(".").pop()?.toLowerCase() || "mp3")
                : isMedia
                  ? "mp4"
                  : "";
          const rawBase = fileName || title || url.split("/").pop()?.split("?")[0] || "download";
          const resolvedName =
            ext && !rawBase.toLowerCase().endsWith(`.${ext}`)
              ? `${cleanDownloadName(rawBase.replace(/\.[^.]+$/, ""), 90)}.${ext}`
              : cleanDownloadName(rawBase, 90);
          const pending: PendingConfirmDownload = {
            url,
            fileName: resolvedName,
            title: title ? cleanDownloadName(title, 90) : undefined,
            quality,
            sizeBytes,
            isMedia: Boolean(isMedia || isKnownMediaSite(url)),
            referrer,
          };
          // Open Download File Info immediately without blocking on prefetch setup
          window.localStorage.setItem(
            STORAGE_KEYS.pendingConfirm,
            JSON.stringify(pending),
          );
          await emit("confirm://payload", pending);
          await downloadClient.openSubwindow({
            label: "confirm-download",
            title: "Download File Info",
            width: 580,
            height: 368,
            minWidth: 500,
            minHeight: 340,
            resizable: false,
          });
          void h
            .startSpeculativePrefetch(pending)
            .then((prefetchTaskId) => {
              if (!prefetchTaskId) return;
              const updated: PendingConfirmDownload = {
                ...pending,
                prefetchTaskId,
              };
              window.localStorage.setItem(
                STORAGE_KEYS.pendingConfirm,
                JSON.stringify(updated),
              );
              void emit("confirm://payload", updated);
            })
            .catch(() => {});
          return;
        }

        if (url && (mode === "media_index" || isKnownMediaSite(url))) {
          await h.handleSmartUrlSubmit(url);
        } else if (url) {
          const pending: PendingConfirmDownload = {
            url,
            fileName: cleanDownloadName(
              fileName || url.split("/").pop()?.split("?")[0] || "download",
              90,
            ),
            sizeBytes,
            isMedia: false,
            referrer,
          };
          const prefetchTaskId = await h.startSpeculativePrefetch(pending);
          if (prefetchTaskId) pending.prefetchTaskId = prefetchTaskId;
          window.localStorage.setItem(
            STORAGE_KEYS.pendingConfirm,
            JSON.stringify(pending),
          );
          await emit("confirm://payload", pending);
          await downloadClient.openSubwindow({
            label: "confirm-download",
            title: "Download File Info",
            width: 580,
            height: 368,
            minWidth: 500,
            minHeight: 340,
            resizable: false,
          });
        } else if (urls && urls.length > 0) {
          await h.handleQueueBatchUrls(urls);
        }
      }),
    );

    register(
      listen<string>("clipboard://playlist-url", async (e) => {
        const playlistUrl = (e.payload || "").trim();
        if (!playlistUrl) return;
        if (settingsRef.current.clipboardPlaylistMonitor === false) return;
        if (clipboardIndexingRef.current) return;
        clipboardIndexingRef.current = true;
        try {
          await mainActionHandlersRef.current.handleSmartUrlSubmit(playlistUrl);
        } catch (err) {
          downloadClient.logEvent(
            "warn",
            "clip",
            `Clipboard playlist index failed: ${err instanceof Error ? err.message : String(err)}`,
          );
        } finally {
          clipboardIndexingRef.current = false;
        }
      }),
    );

    register(
      listen<ConfirmedDownloadPayload>("action://confirm-download", (e) => {
        void mainActionHandlersRef.current.handleConfirmedDownload(e.payload);
      }),
    );

    register(
      listen<{ prefetchTaskId?: string }>("action://cancel-confirm", (e) => {
        void mainActionHandlersRef.current.cancelPrefetchTask(
          e.payload?.prefetchTaskId,
        );
      }),
    );

    register(
      listen<{ taskId: string; newPath: string }>("action://task-moved", (e) => {
        const { taskId, newPath } = e.payload;
        setTasks((prev) =>
          prev.map((t) => (t.id === taskId ? { ...t, savePath: newPath } : t)),
        );
      }),
    );

    register(
      listen<{ url: string; categoryOverride?: string; customDir?: string }>(
        "action://start-direct",
        (e) => {
          const h = mainActionHandlersRef.current;
          void h.handleProbeAndAdd(
            e.payload.url,
            h.threadsPerFile,
            undefined,
            e.payload.categoryOverride,
            e.payload.customDir,
          );
        },
      ),
    );

    register(
      listen<{ entries: MediaEntry[]; quality: string }>(
        "action://queue-media",
        (e) => {
          void mainActionHandlersRef.current.handleQueueMediaEntries(
            e.payload.entries,
            e.payload.quality,
          );
        },
      ),
    );

    register(
      listen<{ urls: string[] }>("action://queue-batch", (e) => {
        void mainActionHandlersRef.current.handleQueueBatchUrls(e.payload.urls);
      }),
    );

    register(
      listen<string>("action://pause-task", (e) => {
        void mainActionHandlersRef.current.handlePauseTask(e.payload);
      }),
    );

    register(
      listen<string>("action://resume-task", (e) => {
        void mainActionHandlersRef.current.handleResumeTask(e.payload);
      }),
    );

    register(
      listen<string>("action://remove-task", (e) => {
        mainActionHandlersRef.current.handleRemoveTask(e.payload);
      }),
    );

    return () => {
      disposed = true;
      unsubs.forEach((fn) => fn());
    };
  }, [isTauri, isMainWindow]);

  // Global keyboard shortcuts (main window)
  useEffect(() => {
    if (!isMainWindow) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey && e.key === "ArrowLeft") {
        e.preventDefault();
        goBack();
      } else if (e.altKey && e.key === "ArrowRight") {
        e.preventDefault();
        goForward();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "n") {
        e.preventDefault();
        if (isTauri) {
          void downloadClient.openSubwindow({
            label: "add-url",
            title: "Add New Download",
            width: 520,
            height: 238,
            minWidth: 460,
            minHeight: 225,
            resizable: false,
          });
        } else {
          setAddUrlOpen(true);
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key === "1") {
        e.preventDefault();
        setCategoryFilter("all");
        navigateTo("all");
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "b") {
        e.preventDefault();
        setSidebarCollapsed((c) => {
          const next = !c;
          window.localStorage.setItem(
            STORAGE_KEYS.sidebarCollapsed,
            JSON.stringify(next),
          );
          return next;
        });
      } else if ((e.ctrlKey || e.metaKey) && e.key === ",") {
        e.preventDefault();
        navigateTo("settings");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isMainWindow, isTauri, goBack, goForward, navigateTo]);

  const handleUpdateSettings = async (next: AppSettings) => {
    setSettings(next);
    window.localStorage.setItem(STORAGE_KEYS.settings, JSON.stringify(next));
    await downloadClient.saveSettings(next);
    if (isTauri) {
      await emit("settings://updated", next);
    }
  };

  const handleUpdateEngineConfig = (next: DownloadEngineConfig) => {
    const clamped: DownloadEngineConfig = {
      ...next,
      maxConcurrentDownloads: Math.max(1, Math.min(3, next.maxConcurrentDownloads || 3)),
    };
    setEngineConfig(clamped);
    void downloadClient.saveEngineConfig(clamped);
    if (isTauri) {
      void emit("engine://updated", clamped);
    }
  };

  const handleUpdateToolbarPrefs = (next: ToolbarPrefs) => {
    setToolbarPrefs(next);
    try {
      window.localStorage.setItem(TOOLBAR_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore
    }
    if (isTauri) {
      void emit("toolbar://updated", next);
    }
  };

  const handleBrowseDownloadDir = async () => {
    const folder = await downloadClient.browseFolder("Select Download Folder");
    if (folder) {
      handleUpdateEngineConfig({ ...engineConfig, downloadDir: folder });
    }
  };

  const handleOpenAddUrl = () => {
    if (isTauri) {
      void downloadClient.openSubwindow({
        label: "add-url",
        title: "Add New Download",
        width: 520,
        height: 238,
        minWidth: 460,
        minHeight: 225,
        resizable: false,
      });
    } else {
      setAddUrlOpen(true);
    }
  };

  const handleOpenDetails = (id: string) => {
    if (isTauri) {
      window.localStorage.setItem(STORAGE_KEYS.detailsTaskId, id);
      void emit("details://select", id);
      void emit("speed://synced", speedHistory);
      void downloadClient.openSubwindow({
        label: "details",
        title: "Live Transfer",
        width: 710,
        height: 580,
        minWidth: 560,
        minHeight: 490,
      });
    } else {
      setDetailsTaskId(id);
    }
  };

  const handlePauseAll = () => {
    for (const t of tasks) {
      if (t.status === "downloading") void handlePauseTask(t.id);
    }
    setTasks((prev) =>
      prev.map((t) =>
        t.status === "queued" ? { ...t, status: "paused", speedBps: 0 } : t,
      ),
    );
  };

  const handleResumeAll = () => {
    setTasks((prev) =>
      prev.map((t) =>
        t.status === "paused" ? { ...t, status: "queued", error: undefined } : t,
      ),
    );
  };

  const handleClearCompleted = () => {
    setTasks((prev) => prev.filter((t) => t.status !== "completed"));
  };

  const activeTasks = useMemo(
    () => tasks.filter((t) => t.status === "downloading"),
    [tasks],
  );
  const queuedCount = useMemo(
    () => tasks.filter((t) => t.status === "queued").length,
    [tasks],
  );
  const pausedOrQueuedCount = useMemo(
    () =>
      tasks.filter((t) => t.status === "paused" || t.status === "queued")
        .length,
    [tasks],
  );
  const completedCount = useMemo(
    () => tasks.filter((t) => t.status === "completed").length,
    [tasks],
  );
  const selectedTasksList = useMemo(() => {
    if (selectedTaskIds.length === 0) return [];
    const set = new Set(selectedTaskIds);
    return tasks.filter((t) => set.has(t.id));
  }, [tasks, selectedTaskIds]);
  const canResumeSelected = useMemo(
    () =>
      selectedTasksList.some(
        (t) => t.status !== "downloading" && t.status !== "completed",
      ),
    [selectedTasksList],
  );
  const canPauseSelected = useMemo(
    () =>
      selectedTasksList.some(
        (t) => t.status === "downloading" || t.status === "queued",
      ),
    [selectedTasksList],
  );

  const countForNav = (id: MainNavView): number | null => {
    if (id === "all") return tasks.length;
    return null;
  };

  const statusNavItems = NAV_ITEMS.filter((i) => i.id === "all");

  const detailsTask = useMemo(
    () => tasks.find((t) => t.id === detailsTaskId) ?? null,
    [tasks, detailsTaskId],
  );
  const selectedTask = useMemo(
    () =>
      tasks.find((t) => t.id === selectedTaskIds[0]) ?? null,
    [tasks, selectedTaskIds],
  );

  const handleSaveCategory = (cat: CategoryDef) => {
    const base = (engineConfig.downloadDir || "").replace(/[\\/]+$/, "");
    const defaultDir = `${base}\\${cat.label.trim().replace(/[<>:"/\\|?*]+/g, "") || "Category"}`;
    const targetDir = cat.saveDir?.trim() || defaultDir;
    const savedCat: CategoryDef = { ...cat, saveDir: targetDir };

    setCategories((prev) => {
      const idx = prev.findIndex((c) => c.id === savedCat.id);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = savedCat;
        return next;
      }
      return [...prev, savedCat];
    });

    // Immediately create the folder on disk when user clicks Create / OK
    void (async () => {
      try {
        const prep = await downloadClient.prepareSaveFolder(targetDir, defaultDir);
        if (prep.usedFallback) {
          setCategories((prev) =>
            prev.map((c) =>
              c.id === savedCat.id ? { ...c, saveDir: prep.resolvedDir } : c,
            ),
          );
          setFolderNotice({
            id: Date.now(),
            categoryId: savedCat.id,
            title: "Folder unavailable — created default location",
            detail: `Could not create "${targetDir}". Created "${prep.resolvedDir}" instead.`,
          });
        }
      } catch {
        // Ignore
      }
    })();
  };

  const handleDeleteCategory = (id: string) => {
    setCategories((prev) => prev.filter((c) => c.id !== id));
    if (categoryFilter === id) setCategoryFilter("all");
  };

  const handleMoveCategory = (id: string, delta: -1 | 1) => {
    setCategories((prev) => {
      const idx = prev.findIndex((c) => c.id === id);
      if (idx < 0) return prev;
      const targetIdx = idx + delta;
      if (targetIdx < 0 || targetIdx >= prev.length) return prev;
      const next = [...prev];
      const [moved] = next.splice(idx, 1);
      next.splice(targetIdx, 0, moved);
      return next;
    });
  };

  const handleReorderCategory = (
    dragId: string,
    overId: string,
    position: "before" | "after",
  ) => {
    if (dragId === overId) return;
    setCategories((prev) => {
      const fromIdx = prev.findIndex((c) => c.id === dragId);
      if (fromIdx < 0) return prev;
      const next = [...prev];
      const [moved] = next.splice(fromIdx, 1);
      const targetIdx = next.findIndex((c) => c.id === overId);
      if (targetIdx < 0) return prev;
      const insertAt = position === "after" ? targetIdx + 1 : targetIdx;
      next.splice(insertAt, 0, moved);
      return next;
    });
  };

  const handleCategoryMouseDown = (
    e: React.MouseEvent<HTMLButtonElement>,
    catId: string,
  ) => {
    if (e.button !== 0) return;
    const startY = e.clientY;
    let dragging = false;
    let latestOverId: string | null = null;
    let latestPos: "before" | "after" = "before";
    catDragMovedRef.current = false;

    const onMove = (ev: MouseEvent) => {
      if (!dragging && Math.abs(ev.clientY - startY) < 5) return;
      if (!dragging) {
        dragging = true;
        catDragMovedRef.current = true;
        setCategoryMenu(null);
      }

      const items = Array.from(
        document.querySelectorAll<HTMLElement>("[data-cat-id]"),
      );
      let foundId: string | null = null;
      let foundPos: "before" | "after" = "before";

      for (const el of items) {
        const rect = el.getBoundingClientRect();
        if (ev.clientY >= rect.top && ev.clientY <= rect.bottom) {
          foundId = el.dataset.catId ?? null;
          foundPos = ev.clientY < rect.top + rect.height / 2 ? "before" : "after";
          break;
        }
      }
      if (!foundId && items.length > 0) {
        const firstRect = items[0].getBoundingClientRect();
        const lastRect = items[items.length - 1].getBoundingClientRect();
        if (ev.clientY < firstRect.top) {
          foundId = items[0].dataset.catId ?? null;
          foundPos = "before";
        } else if (ev.clientY > lastRect.bottom) {
          foundId = items[items.length - 1].dataset.catId ?? null;
          foundPos = "after";
        }
      }

      latestOverId = foundId;
      latestPos = foundPos;
      setDragCatState({
        dragId: catId,
        overId: foundId,
        position: foundPos,
      });
    };

    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      if (dragging && latestOverId && latestOverId !== catId) {
        handleReorderCategory(catId, latestOverId, latestPos);
      }
      setDragCatState(null);
      if (dragging) {
        window.setTimeout(() => {
          catDragMovedRef.current = false;
        }, 0);
      }
    };

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const handleAutoCategorizeDownloads = () => {
    const plan: { task: DownloadTask; matchedCat: string }[] = [];
    for (const t of tasks) {
      const ext = t.fileName.split(".").pop()?.toLowerCase() ?? "";
      const matchedCat =
        categories.find((c) => c.extensions.includes(ext))?.id ??
        inferCategoryFromMime(t.mimeType) ??
        "other";
      plan.push({ task: t, matchedCat });
    }

    const catByTaskId = new Map(plan.map((p) => [p.task.id, p.matchedCat]));
    setTasks((prev) =>
      prev.map((t) => ({
        ...t,
        category: catByTaskId.get(t.id) ?? t.category,
      })),
    );

    if (!isTauri) return;
    void (async () => {
      const resolvedDirCache = new Map<string, string>();
      for (const { task, matchedCat } of plan) {
        if (task.status !== "completed" || !task.savePath) continue;
        let targetDir = resolvedDirCache.get(matchedCat);
        if (!targetDir) {
          targetDir = await resolveAndPrepareCategoryDir(
            matchedCat,
            undefined,
            false,
          );
          resolvedDirCache.set(matchedCat, targetDir);
        }
        try {
          const movedPath = await downloadClient.moveDownloadedFile(
            task.savePath,
            targetDir,
          );
          if (movedPath && movedPath !== task.savePath) {
            setTasks((prev) =>
              prev.map((t) =>
                t.id === task.id ? { ...t, savePath: movedPath } : t,
              ),
            );
          }
        } catch {
          // Ignore if source file is missing or locked
        }
      }
    })();
  };

  const handleRestoreDefaultCategories = () => {
    setCategories(DEFAULT_CATEGORIES);
    setCategoryFilter("all");
  };

  // --- Standalone Native Sub-Windows ---
  if (windowLabel === "options") {
    return (
      <SubWindowShell title="Thread Link Options" icon={<SettingsIcon />} padding={0}>
        <Suspense fallback={null}>
          <SettingsView
            settings={settings}
            engineConfig={engineConfig}
            onUpdateSettings={handleUpdateSettings}
            onUpdateEngineConfig={handleUpdateEngineConfig}
            onBrowseDownloadDir={() => void handleBrowseDownloadDir()}
          />
        </Suspense>
      </SubWindowShell>
    );
  }

  if (windowLabel === "add-url") {
    return (
      <SubWindowShell title="Add New Download" icon={<DownloadIcon />} padding={16}>
        <Suspense fallback={null}>
          <AddUrlForm
            downloadDir={engineConfig.downloadDir}
            categories={categories}
            onCancel={() => void getCurrentWindow().close()}
            onSubmitUrl={handleSmartUrlSubmit}
          />
        </Suspense>
      </SubWindowShell>
    );
  }

  if (windowLabel === "media-picker") {
    return (
      <SubWindowShell
        title="Download Video / Playlist"
        icon={<VideoFileIcon />}
        padding={14}
      >
        {mediaModalResult ? (
          <Suspense fallback={null}>
            <MediaDownloadPanel
              result={mediaModalResult}
              loading={mediaSwitching}
              onClose={() => void getCurrentWindow().close()}
              onSwitchScope={async (singleOnly) => {
                setMediaSwitching(true);
                try {
                  const next = await downloadClient.indexMediaUrl(
                    mediaModalResult.sourceUrl,
                    singleOnly,
                  );
                  window.localStorage.setItem(
                    STORAGE_KEYS.pendingMedia,
                    JSON.stringify(next),
                  );
                  setMediaModalResult(next);
                } finally {
                  setMediaSwitching(false);
                }
              }}
              onDownload={async (entries, quality) => {
                await emit("action://queue-media", { entries, quality });
                void downloadClient.closeSubwindow("media-picker");
                void downloadClient.closeSubwindow("add-url");
              }}
            />
          </Suspense>
        ) : (
          <div style={{ padding: 20, color: "var(--on-surface-variant)" }}>
            Loading media details...
          </div>
        )}
      </SubWindowShell>
    );
  }

  if (windowLabel === "confirm-download") {
    return (
      <SubWindowShell
        title="Download File Info"
        icon={<DownloadIcon />}
        padding={16}
        onBeforeClose={() => {
          if (confirmPayload?.prefetchTaskId) {
            void emit("action://cancel-confirm", {
              prefetchTaskId: confirmPayload.prefetchTaskId,
            });
          }
        }}
      >
        {confirmPayload ? (
          <Suspense fallback={null}>
            <ConfirmDownloadView
              pending={confirmPayload}
              downloadDir={engineConfig.downloadDir}
              categories={categories}
              onCancel={() => {
                void emit("action://cancel-confirm", {
                  prefetchTaskId: confirmPayload.prefetchTaskId,
                });
                void downloadClient.closeSubwindow("confirm-download");
              }}
              onConfirm={async (payload) => {
                await emit("action://confirm-download", payload);
                // When starting immediately, Rust closes confirm-download right AFTER Live Transfer is revealed
                // so Windows never switches focus back to the background main window over Chrome.
                if (!payload.startImmediately) {
                  void downloadClient.closeSubwindow("confirm-download");
                }
              }}
            />
          </Suspense>
        ) : (
          <div style={{ padding: 20, color: "var(--on-surface-variant)" }}>
            Loading download info...
          </div>
        )}
      </SubWindowShell>
    );
  }

  if (windowLabel === "download-complete") {
    return (
      <SubWindowShell
        title="Download complete"
        icon={<DownloadIcon />}
        padding={16}
      >
        {completedNotice ? (
          <Suspense fallback={null}>
            <DownloadCompleteView
              notice={completedNotice}
              onClose={() => void downloadClient.closeSubwindow("download-complete")}
              onMovedPath={async (taskId, newPath) => {
                await emit("action://task-moved", { taskId, newPath });
              }}
            />
          </Suspense>
        ) : (
          <div style={{ padding: 20, color: "var(--on-surface-variant)" }}>
            Loading completed download...
          </div>
        )}
      </SubWindowShell>
    );
  }

  if (windowLabel === "batch") {
    return (
      <SubWindowShell title="Batch Grabber" icon={<PasteIcon />} padding={14}>
        <Suspense fallback={null}>
          <BatchGrabberView
            onQueueUrls={async (urls) => {
              await emit("action://queue-batch", { urls });
              void getCurrentWindow().close();
            }}
          />
        </Suspense>
      </SubWindowShell>
    );
  }

  if (windowLabel === "devices") {
    return (
      <SubWindowShell
        title="Browser Extensions"
        icon={<ExternalLinkIcon />}
        padding={14}
      >
        <Suspense fallback={null}>
          <DevicesView engineConfig={engineConfig} />
        </Suspense>
      </SubWindowShell>
    );
  }

  if (windowLabel === "plugins") {
    return (
      <SubWindowShell
        title="Plugins"
        icon={<PuzzlePieceRegular />}
        padding={0}
      >
        <Suspense fallback={null}>
          <PluginsView />
        </Suspense>
      </SubWindowShell>
    );
  }

  if (windowLabel === "customize-toolbar") {
    return (
      <SubWindowShell
        title="Customize Toolbar"
        icon={<SettingsIcon />}
        padding={14}
      >
        <Suspense fallback={null}>
          <CustomizeToolbarView
            prefs={toolbarPrefs}
            onChange={handleUpdateToolbarPrefs}
            onClose={() => void getCurrentWindow().close()}
          />
        </Suspense>
      </SubWindowShell>
    );
  }

  if (windowLabel === "update-check") {
    return (
      <SubWindowShell
        title="Software Update"
        icon={<ArrowSyncRegular />}
        padding={16}
      >
        <Suspense fallback={null}>
          <UpdateCheckView
            betaEnabled={settings.betaUpdates !== false}
            onClose={() => void downloadClient.closeSubwindow("update-check")}
          />
        </Suspense>
      </SubWindowShell>
    );
  }

  if (windowLabel === "details") {
    return (
      <SubWindowShell
        title={APP_CONFIG.brandName}
        icon={<BrandLogo size={20} />}
        padding={14}
      >
        {detailsTask ? (
          <Suspense fallback={null}>
            <DownloadDetailsPanel
              task={detailsTask}
              speedHistory={speedHistory[detailsTask.id] ?? []}
              onClose={() => void getCurrentWindow().close()}
              onMinimizeToManager={() =>
                void downloadClient.minimizeToManager("details")
              }
              onPause={async (id) => {
                await emit("action://pause-task", id);
              }}
              onResume={async (id) => {
                await emit("action://resume-task", id);
              }}
              onRemove={(id) => {
                void emit("action://remove-task", id);
              }}
              onOpenFolder={(p) => downloadClient.openFolderPath(p)}
              onOpenFile={(p) => downloadClient.openFilePath(p)}
            />
          </Suspense>
        ) : (
          <div style={{ padding: 20, color: "var(--on-surface-variant)" }}>
            Download task not found.
          </div>
        )}
      </SubWindowShell>
    );
  }

  const isTableView =
    activeNav === "all" ||
    activeNav === "active" ||
    activeNav === "queued" ||
    activeNav === "completed";

  const handleStartSidebarResize = (e: React.MouseEvent) => {
    if (sidebarCollapsed) return;
    e.preventDefault();
    const startX = e.clientX;
    const startW = sidebarWidth;
    setResizingSidebar(true);

    const onMove = (ev: MouseEvent) => {
      const next = Math.max(150, Math.min(320, startW + (ev.clientX - startX)));
      setSidebarWidth(next);
      try {
        window.localStorage.setItem(STORAGE_KEYS.sidebarWidth, JSON.stringify(next));
      } catch {
        // Ignore
      }
    };
    const onUp = () => {
      setResizingSidebar(false);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  return (
    <div className="app-shell">
      <TitleBar
        alwaysOnTop={settings.alwaysOnTop}
        onToggleAlwaysOnTop={() =>
          void handleUpdateSettings({
            ...settings,
            alwaysOnTop: !settings.alwaysOnTop,
          })
        }
        canGoBack={navIndex > 0}
        canGoForward={navIndex < navHistory.length - 1}
        onBack={goBack}
        onForward={goForward}
      />

      <CommandRibbon
        activeNav={activeNav}
        selectedTask={selectedTask}
        selectedCount={selectedTasksList.length}
        canResumeSelected={canResumeSelected}
        canPauseSelected={canPauseSelected}
        activeCount={activeTasks.length}
        queuedCount={queuedCount}
        pausedOrQueuedCount={pausedOrQueuedCount}
        completedCount={completedCount}
        resolvedDark={resolvedDark}
        engineConfig={engineConfig}
        toolbarPrefs={toolbarPrefs}
        onUpdateToolbarPrefs={handleUpdateToolbarPrefs}
        onOpenCustomizeToolbar={() => {
          if (isTauri) {
            void downloadClient.openSubwindow({
              label: "customize-toolbar",
              title: "Customize Toolbar",
              width: 480,
              height: 600,
              minWidth: 430,
              minHeight: 540,
            });
          }
        }}
        onOpenAddUrl={handleOpenAddUrl}
        onOpenOptions={() => {
          if (isTauri) {
            void downloadClient.openOptionsWindow();
          } else {
            setOptionsModalOpen(true);
          }
        }}
        onNavigate={navigateTo}
        onResumeSelected={() => {
          if (selectedTaskIds.length > 0) void handleResumeTasks(selectedTaskIds);
        }}
        onPauseSelected={() => {
          if (selectedTaskIds.length > 0) void handlePauseTasks(selectedTaskIds);
        }}
        onDeleteSelected={() => {
          if (selectedTaskIds.length > 0) handleRemoveTasks(selectedTaskIds);
        }}
        onPauseAll={handlePauseAll}
        onResumeAll={handleResumeAll}
        onClearCompleted={handleClearCompleted}
        onOpenSelectedFolder={() => {
          if (selectedTask?.savePath) {
            void downloadClient.openFolderPath(selectedTask.savePath);
          }
        }}
        onToggleSidebar={() => {
          const next = !sidebarCollapsed;
          setSidebarCollapsed(next);
          window.localStorage.setItem(
            STORAGE_KEYS.sidebarCollapsed,
            JSON.stringify(next),
          );
        }}
        onToggleTheme={() =>
          void handleUpdateSettings({
            ...settings,
            theme: resolvedDark ? "light" : "dark",
          })
        }
        onUpdateEngineConfig={handleUpdateEngineConfig}
        onBrowseDownloadDir={() => void handleBrowseDownloadDir()}
      />

      <div className="shell-body">
        <aside
          className={`shell-sidebar ${sidebarCollapsed ? "is-collapsed" : ""} ${
            resizingSidebar ? "is-resizing" : ""
          }`}
          style={!sidebarCollapsed ? { width: sidebarWidth } : undefined}
        >
          <div className="sidebar-nav-group">
            {statusNavItems.map((item) => {
              const badge = countForNav(item.id);
              const isActive =
                activeNav === item.id && categoryFilter === "all";
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`sidebar-nav-btn ${isActive ? "is-active" : ""}`}
                  title={item.label}
                  onClick={() => {
                    setCategoryFilter("all");
                    navigateTo(item.id);
                  }}
                >
                  <span className="nav-indicator" aria-hidden="true" />
                  <span className="nav-icon">{renderNavIcon(item.icon)}</span>
                  {!sidebarCollapsed && (
                    <>
                      <span className="sidebar-label">{item.label}</span>
                      {badge !== null && (
                        <span
                          className={`sidebar-count-pill ${badge === 0 ? "is-zero" : ""}`}
                        >
                          {badge}
                        </span>
                      )}
                    </>
                  )}
                </button>
              );
            })}

            {!sidebarCollapsed && (
              <div className="sidebar-section-header">Categories</div>
            )}
            {categories.map((cat) => {
              const isActive = isTableView && categoryFilter === cat.id;
              const catCount = tasks.filter((t) => t.category === cat.id).length;
              const isDragging = dragCatState?.dragId === cat.id;
              const isDropBefore =
                dragCatState !== null &&
                dragCatState.dragId !== cat.id &&
                dragCatState.overId === cat.id &&
                dragCatState.position === "before";
              const isDropAfter =
                dragCatState !== null &&
                dragCatState.dragId !== cat.id &&
                dragCatState.overId === cat.id &&
                dragCatState.position === "after";
              return (
                <button
                  key={cat.id}
                  type="button"
                  data-cat-id={cat.id}
                  className={`sidebar-nav-btn sidebar-cat-btn ${isActive ? "is-active" : ""} ${
                    isDragging ? "is-cat-dragging" : ""
                  } ${isDropBefore ? "is-drop-before" : ""} ${
                    isDropAfter ? "is-drop-after" : ""
                  }`}
                  title={`${cat.label} (${catCount}) — Drag to reorder · Right-click for options`}
                  onMouseDown={(e) => handleCategoryMouseDown(e, cat.id)}
                  onClick={() => {
                    if (catDragMovedRef.current) return;
                    setCategoryFilter(cat.id);
                    if (!isTableView) navigateTo("all");
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setCategoryMenu({ cat, x: e.clientX, y: e.clientY });
                  }}
                >
                  <span className="nav-indicator" aria-hidden="true" />
                  <span className="nav-icon">
                    {renderCategoryIconById(cat.icon)}
                  </span>
                  {!sidebarCollapsed && (
                    <>
                      <span className="sidebar-label">{cat.label}</span>
                      {catCount > 0 && (
                        <span className="sidebar-count-pill">{catCount}</span>
                      )}
                    </>
                  )}
                </button>
              );
            })}
          </div>

          <div className="sidebar-bottom-group">
            <button
              type="button"
              className={`sidebar-nav-btn ${activeNav === "plugins" ? "is-active" : ""}`}
              title="Plugins"
              onClick={() => {
                setCategoryFilter("all");
                navigateTo("plugins");
              }}
            >
              <span className="nav-indicator" aria-hidden="true" />
              <span className="nav-icon">
                <PuzzlePieceRegular />
              </span>
              {!sidebarCollapsed && (
                <span className="sidebar-label">Plugins</span>
              )}
            </button>

            <button
              type="button"
              className="sidebar-nav-btn"
              title="Toggle Sidebar (Ctrl+B)"
              onClick={() => {
                const next = !sidebarCollapsed;
                setSidebarCollapsed(next);
                window.localStorage.setItem(
                  STORAGE_KEYS.sidebarCollapsed,
                  JSON.stringify(next),
                );
              }}
            >
              <span className="nav-indicator" aria-hidden="true" />
              <span className="nav-icon">
                {sidebarCollapsed ? (
                  <PanelLeftExpandRegular />
                ) : (
                  <PanelLeftContractRegular />
                )}
              </span>
              {!sidebarCollapsed && (
                <span className="sidebar-label">Collapse</span>
              )}
            </button>
          </div>
          {!sidebarCollapsed && (
            <div
              className={`sidebar-resizer ${resizingSidebar ? "is-dragging" : ""}`}
              onMouseDown={handleStartSidebarResize}
              title="Drag to resize sidebar"
            />
          )}
        </aside>

        <main className="shell-main">
          {isTableView && (
            <DownloadsView
              mode={
                activeNav as Extract<
                  MainNavView,
                  "all" | "active" | "queued" | "completed"
                >
              }
              categoryFilter={categoryFilter}
              categories={categories}
              tasks={tasks}
              speedHistory={speedHistory}
              selectedTaskIds={selectedTaskIds}
              onSelectTaskIds={setSelectedTaskIds}
              onOpenDetails={handleOpenDetails}
              onPauseTasks={handlePauseTasks}
              onResumeTasks={handleResumeTasks}
              onRedownloadTasks={handleRedownloadTasks}
              onRenameTask={handleRenameTask}
              onRefreshTaskUrl={handleRefreshTaskUrl}
              onQueueState={handleQueueState}
              onRemoveTasks={handleRemoveTasks}
              onMoveTasksCategory={handleMoveTasksCategory}
              onOpenFolder={(p) => downloadClient.openFolderPath(p)}
              onOpenFile={(p) => downloadClient.openFilePath(p)}
              onOpenWith={(p) => downloadClient.openWithDialog(p)}
              onClearCompleted={handleClearCompleted}
              onOpenAddUrl={handleOpenAddUrl}
              onOpenBatch={() => navigateTo("batch")}
              onResumeAll={handleResumeAll}
              onPauseAll={handlePauseAll}
              onOpenOptions={() => {
                if (isTauri) {
                  void downloadClient.openOptionsWindow();
                } else {
                  setOptionsModalOpen(true);
                }
              }}
            />
          )}

          {activeNav === "batch" && (
            <Suspense fallback={null}>
              <BatchGrabberView onQueueUrls={handleQueueBatchUrls} />
            </Suspense>
          )}

          {activeNav === "devices" && (
            <Suspense fallback={null}>
              <DevicesView engineConfig={engineConfig} />
            </Suspense>
          )}

          {activeNav === "plugins" && (
            <Suspense fallback={null}>
              <PluginsView />
            </Suspense>
          )}

          {activeNav === "settings" && (
            <Suspense fallback={null}>
              <SettingsView
                settings={settings}
                engineConfig={engineConfig}
                onUpdateSettings={handleUpdateSettings}
                onUpdateEngineConfig={handleUpdateEngineConfig}
                onBrowseDownloadDir={() => void handleBrowseDownloadDir()}
              />
            </Suspense>
          )}
        </main>
      </div>

      <Suspense fallback={null}>
        {/* Browser-preview fallback modals */}
        <AddUrlModal
          open={addUrlOpen}
          downloadDir={engineConfig.downloadDir}
          categories={categories}
          onClose={() => setAddUrlOpen(false)}
          onSubmitUrl={handleSmartUrlSubmit}
        />

        <MediaDownloadModal
          open={!isTauri && mediaModalResult !== null}
          result={mediaModalResult}
          loading={mediaSwitching}
          onClose={() => setMediaModalResult(null)}
          onSwitchScope={async (singleOnly) => {
            if (!mediaModalResult) return;
            setMediaSwitching(true);
            try {
              setMediaModalResult(
                await downloadClient.indexMediaUrl(
                  mediaModalResult.sourceUrl,
                  singleOnly,
                ),
              );
            } finally {
              setMediaSwitching(false);
            }
          }}
          onDownload={handleQueueMediaEntries}
        />

        <DownloadDetailsModal
          task={!isTauri ? detailsTask : null}
          speedHistory={detailsTask ? speedHistory[detailsTask.id] ?? [] : []}
          onClose={() => setDetailsTaskId(null)}
          onPause={handlePauseTask}
          onResume={handleResumeTask}
          onRemove={handleRemoveTask}
          onOpenFolder={(p) => downloadClient.openFolderPath(p)}
        />

        <DeleteConfirmModal
          tasks={tasks.filter((t) => deleteConfirmIds.includes(t.id))}
          onCancel={() => setDeleteConfirmIds([])}
          onConfirm={executeConfirmedDelete}
        />

        {optionsModalOpen && (
          <div
            className="tl-modal-backdrop"
            onMouseDown={() => setOptionsModalOpen(false)}
          >
            <div
              className="tl-idmdlg fluent-card"
              style={{
                width: 760,
                maxHeight: "82vh",
                display: "flex",
                flexDirection: "column",
              }}
              onMouseDown={(e) => e.stopPropagation()}
            >
              <div style={{ flex: 1, minHeight: 0, overflow: "auto", padding: 14 }}>
                <SettingsView
                  settings={settings}
                  engineConfig={engineConfig}
                  onUpdateSettings={handleUpdateSettings}
                  onUpdateEngineConfig={handleUpdateEngineConfig}
                  onBrowseDownloadDir={() => void handleBrowseDownloadDir()}
                />
              </div>
            </div>
          </div>
        )}
      </Suspense>

      {categoryMenu && (() => {
        const catIdx = categories.findIndex((c) => c.id === categoryMenu.cat.id);
        const canMoveUp = catIdx > 0;
        const canMoveDown = catIdx >= 0 && catIdx < categories.length - 1;
        return (
          <div
            ref={categoryMenuRef}
            className="col-context-menu cat-context-menu"
            style={{
              left:
                categoryMenuAdjustedPos?.left ??
                Math.max(8, Math.min(categoryMenu.x, window.innerWidth - 230)),
              top:
                categoryMenuAdjustedPos?.top ??
                Math.max(8, Math.min(categoryMenu.y, window.innerHeight - 310)),
            }}
            onMouseDown={(e) => e.stopPropagation()}
            role="menu"
          >
            <button
              type="button"
              className="dropdown-menu-item cat-menu-item"
              onClick={() => {
                const target = categoryMenu.cat;
                setCategoryMenu(null);
                setCategoryModalState({ open: true, editing: target });
              }}
            >
              <span className="cat-menu-ico" aria-hidden="true">
                <EditRegular />
              </span>
              <span>Edit Category</span>
            </button>
            <button
              type="button"
              className="dropdown-menu-item cat-menu-item"
              onClick={() => {
                const targetCat = categoryMenu.cat;
                setCategoryMenu(null);
                void (async () => {
                  const dir = await resolveAndPrepareCategoryDir(
                    targetCat.id,
                    targetCat.saveDir,
                    false,
                  );
                  await downloadClient.openFolderPath(dir);
                })();
              }}
            >
              <span className="cat-menu-ico" aria-hidden="true">
                <FolderOpenRegular />
              </span>
              <span>Open Folder</span>
            </button>
            <div className="dropdown-divider" />
            <button
              type="button"
              className="dropdown-menu-item cat-menu-item"
              disabled={!canMoveUp}
              onClick={() => {
                const id = categoryMenu.cat.id;
                setCategoryMenu(null);
                handleMoveCategory(id, -1);
              }}
            >
              <span className="cat-menu-ico" aria-hidden="true">
                <ArrowUpRegular />
              </span>
              <span>Move Up</span>
            </button>
            <button
              type="button"
              className="dropdown-menu-item cat-menu-item"
              disabled={!canMoveDown}
              onClick={() => {
                const id = categoryMenu.cat.id;
                setCategoryMenu(null);
                handleMoveCategory(id, 1);
              }}
            >
              <span className="cat-menu-ico" aria-hidden="true">
                <ArrowDownRegular />
              </span>
              <span>Move Down</span>
            </button>
            <div className="dropdown-divider" />
            <button
              type="button"
              className="dropdown-menu-item cat-menu-item"
              onClick={() => {
                setCategoryMenu(null);
                setCategoryModalState({ open: true, editing: null });
              }}
            >
              <span className="cat-menu-ico" aria-hidden="true">
                <AddRegular />
              </span>
              <span>Add Category</span>
            </button>
            <button
              type="button"
              className="dropdown-menu-item cat-menu-item"
              onClick={() => {
                setCategoryMenu(null);
                handleAutoCategorizeDownloads();
              }}
            >
              <span className="cat-menu-ico" aria-hidden="true">
                <ArrowSyncRegular />
              </span>
              <span>Auto Categorize Downloads</span>
            </button>
            <button
              type="button"
              className="dropdown-menu-item cat-menu-item"
              onClick={() => {
                setCategoryMenu(null);
                handleRestoreDefaultCategories();
              }}
            >
              <span className="cat-menu-ico" aria-hidden="true">
                <ArrowCounterclockwiseRegular />
              </span>
              <span>Restore Defaults</span>
            </button>
            <div className="dropdown-divider" />
            <button
              type="button"
              className="dropdown-menu-item cat-menu-item is-danger"
              disabled={categories.length <= 1}
              onClick={() => {
                const id = categoryMenu.cat.id;
                setCategoryMenu(null);
                handleDeleteCategory(id);
              }}
            >
              <span className="cat-menu-ico" aria-hidden="true">
                <DeleteRegular />
              </span>
              <span>Delete Category</span>
            </button>
          </div>
        );
      })()}

      {folderNotice && (
        <div className="tl-folder-toast" role="status" aria-live="polite">
          <div className="tl-folder-toast-ico" aria-hidden="true">
            <FolderOpenRegular />
          </div>
          <div className="tl-folder-toast-body">
            <div className="tl-folder-toast-title">{folderNotice.title}</div>
            <div className="tl-folder-toast-detail" title={folderNotice.detail}>
              {folderNotice.detail}
            </div>
          </div>
          <div className="tl-folder-toast-actions">
            {categories.some((c) => c.id === folderNotice.categoryId) && (
              <button
                type="button"
                className="tl-folder-toast-btn"
                onClick={() => {
                  const cat = categories.find(
                    (c) => c.id === folderNotice.categoryId,
                  );
                  setFolderNotice(null);
                  if (cat) {
                    setCategoryModalState({ open: true, editing: cat });
                  }
                }}
              >
                Modify
              </button>
            )}
            <button
              type="button"
              className="tl-folder-toast-close"
              aria-label="Dismiss notification"
              onClick={() => setFolderNotice(null)}
            >
              <DismissRegular />
            </button>
          </div>
        </div>
      )}

      {availableUpdate && !postUpdateNotice && (
        <div
          className="tl-modal-backdrop"
          onMouseDown={() => setAvailableUpdate(null)}
        >
          <div
            className="tl-idmdlg fluent-card"
            style={{ width: 480, maxWidth: "92vw", padding: 16 }}
            onMouseDown={(e) => e.stopPropagation()}
          >
            <Suspense fallback={null}>
              <UpdateCheckView
                betaEnabled={settings.betaUpdates !== false}
                initialInfo={availableUpdate}
                onClose={() => setAvailableUpdate(null)}
              />
            </Suspense>
          </div>
        </div>
      )}

      <Suspense fallback={null}>
        <PostUpdateModal
          notice={postUpdateNotice}
          onOpenExtensions={() => {
            if (isTauri) {
              void downloadClient.openSubwindow({
                label: "devices",
                title: "Browser Extensions",
                width: 580,
                height: 410,
                minWidth: 500,
                minHeight: 360,
                resizable: false,
              });
            } else {
              navigateTo("devices");
            }
          }}
          onClose={() => setPostUpdateNotice(null)}
        />

        <CategoryModal
          open={categoryModalState.open}
          initialCategory={categoryModalState.editing}
          defaultDownloadDir={engineConfig.downloadDir}
          onClose={() => setCategoryModalState({ open: false, editing: null })}
          onSave={handleSaveCategory}
        />
      </Suspense>
    </div>
  );
}
