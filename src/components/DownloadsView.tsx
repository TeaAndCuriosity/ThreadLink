import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  AddRegular,
  AppsRegular,
  ArrowClockwiseRegular,
  ArrowCounterclockwiseRegular,
  BroomRegular,
  CheckmarkRegular,
  ChevronRightRegular,
  CopyRegular,
  CursorClickRegular,
  DeleteRegular,
  DismissCircleRegular,
  DocumentCopyRegular,
  EditRegular,
  FolderArrowRightRegular,
  FolderOpenRegular,
  FolderRegular,
  HandLeftRegular,
  InfoRegular,
  LinkEditRegular,
  ListRegular,
  OpenRegular,
  PauseRegular,
  PlayRegular,
  PulseRegular,
  SettingsRegular,
} from "@fluentui/react-icons";
import type {
  CategoryDef,
  CategoryFilter,
  CategoryIconId,
  DownloadTask,
  MainNavView,
} from "../types";
import {
  cleanDownloadName,
  formatBytes,
  formatEta,
  formatSpeed,
  stripEmojis,
} from "../utils/formatters";
import { getExtensionFromName, useFileTypeIcons } from "../hooks/useFileTypeIcons";
import { downloadClient } from "../services/downloadClient";
import { renderCategoryIconById } from "./CategoryModal";
import FluentCheckbox from "./FluentCheckbox";

interface DownloadsViewProps {
  mode: Extract<MainNavView, "all" | "active" | "queued" | "completed">;
  categoryFilter: CategoryFilter;
  categories: CategoryDef[];
  tasks: DownloadTask[];
  speedHistory: Record<string, number[]>;
  selectedTaskIds: string[];
  onSelectTaskIds: (ids: string[]) => void;
  onOpenDetails: (id: string) => void;
  onPauseTasks: (ids: string[]) => Promise<void>;
  onResumeTasks: (ids: string[]) => Promise<void>;
  onRedownloadTasks: (ids: string[]) => Promise<void>;
  onRenameTask: (id: string, newName: string) => Promise<void>;
  onRefreshTaskUrl: (id: string, newUrl: string) => void;
  onQueueState: (ids: string[], action: "enqueue" | "dequeue") => Promise<void>;
  onRemoveTasks: (ids: string[]) => void;
  onMoveTasksCategory: (ids: string[], categoryId: string) => void;
  onOpenFolder: (path: string) => Promise<void>;
  onOpenFile: (path: string) => Promise<void>;
  onOpenWith: (path: string) => Promise<void>;
  onClearCompleted: () => void;
  onOpenAddUrl?: () => void;
  onOpenBatch?: () => void;
  onResumeAll?: () => void;
  onPauseAll?: () => void;
  onOpenOptions?: () => void;
}

type DoubleClickAction = "details" | "open_file" | "open_folder";
const DOUBLE_CLICK_KEY = "threadlink_double_click_v1";

function loadDoubleClickAction(): DoubleClickAction {
  try {
    const raw = window.localStorage.getItem(DOUBLE_CLICK_KEY);
    if (raw === "open_file" || raw === "open_folder" || raw === "details") {
      return raw;
    }
  } catch {
    // Ignore
  }
  return "open_file";
}

type ColumnKey =
  | "fileName"
  | "size"
  | "status"
  | "trend"
  | "speed"
  | "eta"
  | "thr"
  | "added"
  | "url"
  | "savePath"
  | "actions";

interface ColumnDef {
  key: ColumnKey;
  label: string;
  defaultWidth: number;
  defaultVisible: boolean;
  locked?: boolean;
  alignRight?: boolean;
}

const ALL_COLUMNS: ColumnDef[] = [
  { key: "fileName", label: "File Name", defaultWidth: 225, defaultVisible: true, locked: true },
  { key: "size", label: "Size", defaultWidth: 78, defaultVisible: true },
  { key: "status", label: "Status", defaultWidth: 148, defaultVisible: true },
  { key: "trend", label: "Trend", defaultWidth: 112, defaultVisible: true },
  { key: "speed", label: "Speed", defaultWidth: 92, defaultVisible: true },
  { key: "eta", label: "ETA", defaultWidth: 70, defaultVisible: true },
  { key: "thr", label: "Thr", defaultWidth: 52, defaultVisible: true },
  { key: "added", label: "Added", defaultWidth: 102, defaultVisible: false },
  { key: "url", label: "Source URL", defaultWidth: 190, defaultVisible: false },
  { key: "savePath", label: "Save Path", defaultWidth: 155, defaultVisible: false },
  { key: "actions", label: "Actions", defaultWidth: 136, defaultVisible: true, alignRight: true },
];

const COLS_STORAGE_KEY = "threadlink_visible_cols_v1";
const COL_WIDTHS_STORAGE_KEY = "threadlink_col_widths_v1";
const COL_ORDER_STORAGE_KEY = "threadlink_col_order_v1";

function loadColumnOrder(): ColumnKey[] {
  const defaults = ALL_COLUMNS.map((c) => c.key);
  try {
    const raw = window.localStorage.getItem(COL_ORDER_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as ColumnKey[];
    if (!Array.isArray(parsed)) return defaults;
    const validSet = new Set(defaults);
    const cleaned = parsed.filter((k) => validSet.has(k));
    for (const k of defaults) {
      if (!cleaned.includes(k)) cleaned.push(k);
    }
    return cleaned;
  } catch {
    return defaults;
  }
}

function formatShortLocation(fullPath: string): string {
  const clean = stripEmojis(fullPath);
  if (!clean) return "Pending";
  const parts = clean.split(/[\\/]+/).filter(Boolean);
  if (parts.length <= 1) return clean;
  // Drop filename if the last segment looks like a file (has an extension)
  const last = parts[parts.length - 1];
  const dirParts = /\.[a-zA-Z0-9]{1,8}$/.test(last)
    ? parts.slice(0, -1)
    : parts;
  if (dirParts.length === 0) return clean;
  if (dirParts.length === 1) return dirParts[0];
  return dirParts.slice(-2).join(" \\ ");
}

function loadColumnWidths(): Record<ColumnKey, number> {
  const defaults = Object.fromEntries(
    ALL_COLUMNS.map((c) => [c.key, c.defaultWidth]),
  ) as Record<ColumnKey, number>;
  try {
    const raw = window.localStorage.getItem(COL_WIDTHS_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<Record<ColumnKey, number>>;
    const merged = { ...defaults };
    for (const col of ALL_COLUMNS) {
      const val = parsed[col.key];
      if (typeof val === "number" && Number.isFinite(val) && val >= 48) {
        merged[col.key] = val;
      }
    }
    return merged;
  } catch {
    return defaults;
  }
}

function loadVisibleColumns(): Record<ColumnKey, boolean> {
  const defaults = Object.fromEntries(
    ALL_COLUMNS.map((c) => [c.key, c.defaultVisible]),
  ) as Record<ColumnKey, boolean>;
  try {
    const raw = window.localStorage.getItem(COLS_STORAGE_KEY);
    if (!raw) return defaults;
    return { ...defaults, ...(JSON.parse(raw) as Partial<Record<ColumnKey, boolean>>) };
  } catch {
    return defaults;
  }
}

export default function DownloadsView({
  mode,
  categoryFilter,
  categories,
  tasks,
  speedHistory,
  selectedTaskIds,
  onSelectTaskIds,
  onOpenDetails,
  onPauseTasks,
  onResumeTasks,
  onRedownloadTasks,
  onRenameTask,
  onRefreshTaskUrl,
  onQueueState,
  onRemoveTasks,
  onMoveTasksCategory,
  onOpenFolder,
  onOpenFile,
  onOpenWith,
  onClearCompleted,
  onOpenAddUrl,
  onOpenBatch,
  onResumeAll,
  onPauseAll,
  onOpenOptions,
}: DownloadsViewProps) {
  const [colWidths, setColWidths] = useState<Record<ColumnKey, number>>(
    loadColumnWidths,
  );
  const [hasCustomWidths, setHasCustomWidths] = useState<boolean>(() => {
    try {
      return Boolean(window.localStorage.getItem(COL_WIDTHS_STORAGE_KEY));
    } catch {
      return false;
    }
  });
  const [containerWidth, setContainerWidth] = useState<number>(0);
  const [colOrder, setColOrder] = useState<ColumnKey[]>(loadColumnOrder);
  const [dragColKey, setDragColKey] = useState<ColumnKey | null>(null);
  const [dragOverColKey, setDragOverColKey] = useState<ColumnKey | null>(null);
  const [visibleCols, setVisibleCols] = useState<Record<ColumnKey, boolean>>(
    loadVisibleColumns,
  );
  const [colMenuPos, setColMenuPos] = useState<{ x: number; y: number } | null>(
    null,
  );
  const [rowMenuPos, setRowMenuPos] = useState<{ x: number; y: number } | null>(
    null,
  );
  const [rowSubmenu, setRowSubmenu] = useState<
    "move" | "queue" | "dblclick" | null
  >(null);
  const [doubleClickAction, setDoubleClickAction] = useState<DoubleClickAction>(
    loadDoubleClickAction,
  );
  const [renameTarget, setRenameTarget] = useState<{
    id: string;
    value: string;
  } | null>(null);
  const [refreshUrlTarget, setRefreshUrlTarget] = useState<{
    id: string;
    value: string;
  } | null>(null);
  const [marquee, setMarquee] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);
  const osIcons = useFileTypeIcons(tasks.map((t) => t.fileName));

  const colMenuRef = useRef<HTMLDivElement>(null);
  const rowMenuRef = useRef<HTMLDivElement>(null);
  const [rowMenuAdjustedPos, setRowMenuAdjustedPos] = useState<{
    left: number;
    top: number;
    flipSubmenuUp: boolean;
    flipSubmenuLeft: boolean;
  } | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const lastAnchorIdRef = useRef<string | null>(null);

  const resizingRef = useRef<{
    key: ColumnKey;
    startX: number;
    startWidth: number;
  } | null>(null);

  useLayoutEffect(() => {
    if (!rowMenuPos || !rowMenuRef.current) {
      setRowMenuAdjustedPos(null);
      return;
    }
    const rect = rowMenuRef.current.getBoundingClientRect();
    const pad = 8;
    const left = Math.max(
      pad,
      Math.min(rowMenuPos.x, window.innerWidth - rect.width - pad),
    );
    let top = rowMenuPos.y;
    if (top + rect.height > window.innerHeight - pad) {
      top = Math.max(pad, window.innerHeight - rect.height - pad);
    }
    const flipSubmenuLeft = left + rect.width + 200 > window.innerWidth - pad;
    const flipSubmenuUp = top + rect.height > window.innerHeight - 130;
    setRowMenuAdjustedPos({ left, top, flipSubmenuUp, flipSubmenuLeft });
  }, [rowMenuPos, selectedTaskIds.length]);

  useEffect(() => {
    if (!colMenuPos && !rowMenuPos) return;
    const onDown = (e: MouseEvent) => {
      if (
        colMenuPos &&
        colMenuRef.current &&
        !colMenuRef.current.contains(e.target as Node)
      ) {
        setColMenuPos(null);
      }
      if (
        rowMenuPos &&
        rowMenuRef.current &&
        !rowMenuRef.current.contains(e.target as Node)
      ) {
        setRowMenuPos(null);
        setRowSubmenu(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setColMenuPos(null);
        setRowMenuPos(null);
        setRowSubmenu(null);
      }
    };
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [colMenuPos, rowMenuPos]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = () => setContainerWidth(el.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const activeColumns = useMemo(() => {
    const byKey = new Map(ALL_COLUMNS.map((c) => [c.key, c]));
    return colOrder
      .map((k) => byKey.get(k))
      .filter((c): c is ColumnDef => Boolean(c && (c.locked || visibleCols[c.key])));
  }, [colOrder, visibleCols]);

  // Auto-organize columns to fill 100% of available table width when smaller than container
  // (eliminates right-side empty strip in both windowed and maximized states), while keeping
  // exact user-resized pixel widths and horizontal scroll when total widths exceed the viewport.
  const effectiveColWidths = useMemo(() => {
    const rawTotal = activeColumns.reduce((sum, col) => sum + colWidths[col.key], 0);
    if (containerWidth <= 0 || rawTotal >= containerWidth || activeColumns.length === 0) {
      return colWidths;
    }
    const extra = containerWidth - rawTotal;
    const next = { ...colWidths };
    if (!hasCustomWidths) {
      // Distribute extra space proportionally with extra weight on flexible text columns
      const weights = activeColumns.map((c) =>
        c.key === "fileName" ? 2.4 : c.key === "savePath" || c.key === "url" ? 1.8 : c.key === "trend" ? 1.2 : 0.6,
      );
      const totalWeight = weights.reduce((a, b) => a + b, 0);
      let distributed = 0;
      activeColumns.forEach((col, idx) => {
        const add =
          idx === activeColumns.length - 1
            ? extra - distributed
            : Math.floor((extra * weights[idx]) / totalWeight);
        next[col.key] = colWidths[col.key] + add;
        distributed += add;
      });
    } else {
      // User customized widths: keep all earlier columns exact and expand the rightmost column cleanly to edge
      const lastKey = activeColumns[activeColumns.length - 1].key;
      next[lastKey] = colWidths[lastKey] + extra;
    }
    return next;
  }, [activeColumns, colWidths, containerWidth, hasCustomWidths]);

  const totalTableWidth = useMemo(
    () => activeColumns.reduce((sum, col) => sum + effectiveColWidths[col.key], 0),
    [activeColumns, effectiveColWidths],
  );

  const filteredTasks = useMemo(() => {
    return tasks.filter((t) => {
      if (mode === "active" && t.status !== "downloading") return false;
      if (mode === "queued" && t.status !== "queued" && t.status !== "paused") {
        return false;
      }
      if (mode === "completed" && t.status !== "completed") return false;
      if (categoryFilter !== "all" && t.category !== categoryFilter) {
        return false;
      }
      return true;
    });
  }, [tasks, mode, categoryFilter]);

  const selectedSet = useMemo(() => new Set(selectedTaskIds), [selectedTaskIds]);
  const selectedTasks = useMemo(
    () => filteredTasks.filter((t) => selectedSet.has(t.id)),
    [filteredTasks, selectedSet],
  );

  // Ctrl+A selects all visible rows
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) {
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
        e.preventDefault();
        onSelectTaskIds(filteredTasks.map((t) => t.id));
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "m") {
        if (selectedTasks.length === 1) {
          e.preventDefault();
          setRenameTarget({
            id: selectedTasks[0].id,
            value: selectedTasks[0].fileName,
          });
        }
      } else if (e.key === "Delete" && selectedTaskIds.length > 0) {
        e.preventDefault();
        onRemoveTasks(selectedTaskIds);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [filteredTasks, selectedTaskIds, selectedTasks, onSelectTaskIds, onRemoveTasks]);

  const toggleColumn = (key: ColumnKey) => {
    setVisibleCols((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      try {
        window.localStorage.setItem(COLS_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Ignore
      }
      return next;
    });
  };

  const resetColumns = () => {
    const defaults = Object.fromEntries(
      ALL_COLUMNS.map((c) => [c.key, c.defaultVisible]),
    ) as Record<ColumnKey, boolean>;
    const defaultOrder = ALL_COLUMNS.map((c) => c.key);
    setVisibleCols(defaults);
    setColOrder(defaultOrder);
    setHasCustomWidths(false);
    setColWidths(
      Object.fromEntries(
        ALL_COLUMNS.map((c) => [c.key, c.defaultWidth]),
      ) as Record<ColumnKey, number>,
    );
    try {
      window.localStorage.setItem(COLS_STORAGE_KEY, JSON.stringify(defaults));
      window.localStorage.removeItem(COL_WIDTHS_STORAGE_KEY);
      window.localStorage.removeItem(COL_ORDER_STORAGE_KEY);
    } catch {
      // Ignore
    }
    setColMenuPos(null);
  };

  const reorderColumns = (sourceKey: ColumnKey, targetKey: ColumnKey) => {
    if (sourceKey === targetKey) return;
    setColOrder((prev) => {
      const next = prev.filter((k) => k !== sourceKey);
      const targetIdx = next.indexOf(targetKey);
      if (targetIdx < 0) return prev;
      next.splice(targetIdx, 0, sourceKey);
      try {
        window.localStorage.setItem(COL_ORDER_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Ignore
      }
      return next;
    });
  };

  const startResize = (key: ColumnKey, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    resizingRef.current = {
      key,
      startX: e.clientX,
      startWidth: effectiveColWidths[key],
    };

    const onMouseMove = (moveEvent: MouseEvent) => {
      const current = resizingRef.current;
      if (!current) return;
      const delta = moveEvent.clientX - current.startX;
      const minW = current.key === "fileName" ? 120 : 48;
      const nextWidth = Math.max(minW, current.startWidth + delta);
      setHasCustomWidths(true);
      setColWidths((prev) => {
        const updated = { ...prev, [current.key]: nextWidth };
        try {
          window.localStorage.setItem(
            COL_WIDTHS_STORAGE_KEY,
            JSON.stringify(updated),
          );
        } catch {
          // Ignore
        }
        return updated;
      });
    };

    const onMouseUp = () => {
      resizingRef.current = null;
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
    };

    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
  };

  const handleTableMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    const el = e.target as HTMLElement;
    if (el.closest("thead") || el.closest("button")) return;

    const rowEl = el.closest("tr[data-task-id]") as HTMLElement | null;
    const clickedId = rowEl?.dataset.taskId || null;
    const startX = e.clientX;
    const startY = e.clientY;
    const container = scrollRef.current;
    if (!container) return;

    let didDrag = false;
    const initialSelection = new Set(selectedTaskIds);

    const onMove = (moveEvt: MouseEvent) => {
      const dx = moveEvt.clientX - startX;
      const dy = moveEvt.clientY - startY;
      if (!didDrag && Math.hypot(dx, dy) < 5) return;
      didDrag = true;

      const contRect = container.getBoundingClientRect();
      const left = Math.min(startX, moveEvt.clientX);
      const top = Math.min(startY, moveEvt.clientY);
      const right = Math.max(startX, moveEvt.clientX);
      const bottom = Math.max(startY, moveEvt.clientY);

      setMarquee({
        left: Math.max(0, left - contRect.left + container.scrollLeft),
        top: Math.max(0, top - contRect.top + container.scrollTop),
        width: right - left,
        height: bottom - top,
      });

      const hits: string[] = [];
      const rows = container.querySelectorAll("tr[data-task-id]");
      rows.forEach((r) => {
        const rect = r.getBoundingClientRect();
        const overlaps =
          rect.bottom >= top &&
          rect.top <= bottom &&
          rect.right >= left &&
          rect.left <= right;
        if (overlaps) {
          const tid = (r as HTMLElement).dataset.taskId;
          if (tid) hits.push(tid);
        }
      });

      if (moveEvt.ctrlKey || moveEvt.metaKey) {
        onSelectTaskIds(Array.from(new Set([...initialSelection, ...hits])));
      } else {
        onSelectTaskIds(hits);
      }
    };

    const onUp = (upEvt: MouseEvent) => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      setMarquee(null);

      if (didDrag) return;

      if (!clickedId) {
        onSelectTaskIds([]);
        return;
      }

      if (upEvt.shiftKey && lastAnchorIdRef.current) {
        const aIdx = filteredTasks.findIndex((t) => t.id === lastAnchorIdRef.current);
        const bIdx = filteredTasks.findIndex((t) => t.id === clickedId);
        if (aIdx >= 0 && bIdx >= 0) {
          const [lo, hi] = aIdx <= bIdx ? [aIdx, bIdx] : [bIdx, aIdx];
          onSelectTaskIds(filteredTasks.slice(lo, hi + 1).map((t) => t.id));
          return;
        }
      }

      if (upEvt.ctrlKey || upEvt.metaKey) {
        const next = new Set(selectedTaskIds);
        if (next.has(clickedId)) next.delete(clickedId);
        else next.add(clickedId);
        lastAnchorIdRef.current = clickedId;
        onSelectTaskIds(Array.from(next));
        return;
      }

      lastAnchorIdRef.current = clickedId;
      onSelectTaskIds([clickedId]);
    };

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const getIconForTask = (catId: string): CategoryIconId => {
    const found = categories.find((c) => c.id === catId);
    if (found) return found.icon;
    if (catId === "videos") return "video";
    if (catId === "rhythm") return "audio";
    if (catId === "pictures") return "photo";
    if (catId === "archive") return "archive";
    if (catId === "documents") return "document";
    if (catId === "programs") return "bolt";
    return "folder";
  };

  const allSelected =
    filteredTasks.length > 0 &&
    filteredTasks.every((t) => selectedSet.has(t.id));

  const toggleSelectAll = () => {
    if (allSelected) {
      onSelectTaskIds([]);
    } else {
      onSelectTaskIds(filteredTasks.map((t) => t.id));
    }
  };

  const singleSelected = selectedTasks.length === 1 ? selectedTasks[0] : null;
  const canOpenSingleFile = Boolean(
    singleSelected &&
      singleSelected.status === "completed" &&
      singleSelected.savePath,
  );
  const canResumeAny = selectedTasks.some(
    (t) => t.status !== "downloading" && t.status !== "completed",
  );
  const canPauseAny = selectedTasks.some((t) => t.status === "downloading");
  const canDequeueAny = selectedTasks.some(
    (t) => t.status === "downloading" || t.status === "queued",
  );
  const canEnqueueAny = selectedTasks.some((t) => t.status !== "completed");
  const firstFolderPath = selectedTasks.find((t) => t.savePath)?.savePath ?? "";

  const setAndSaveDoubleClick = (action: DoubleClickAction) => {
    setDoubleClickAction(action);
    try {
      window.localStorage.setItem(DOUBLE_CLICK_KEY, action);
    } catch {
      // Ignore
    }
    setRowMenuPos(null);
    setRowSubmenu(null);
  };

  const hasAnyActive = tasks.some((t) => t.status === "downloading");
  const hasAnyResumable = tasks.some(
    (t) => t.status === "paused" || t.status === "queued",
  );
  const hasAnyCompleted = tasks.some((t) => t.status === "completed");

  const openEntryContextMenu = (
    _targets: DownloadTask[],
    clientX: number,
    clientY: number,
  ) => {
    setColMenuPos(null);
    setRowSubmenu(null);
    setRowMenuPos({ x: clientX, y: clientY });
  };

  const handleRowDoubleClick = (task: DownloadTask) => {
    if (
      doubleClickAction === "open_file" &&
      task.status === "completed" &&
      task.savePath
    ) {
      void onOpenFile(task.savePath);
    } else if (doubleClickAction === "open_folder" && task.savePath) {
      void onOpenFolder(task.savePath);
    } else {
      onOpenDetails(task.id);
    }
  };

  return (
    <section className="shell-view dl-full-view">
      {/* Full-Space Resizable & Drag-Selectable Table */}
      <div className="dl-table-card dl-table-full">
        <div
          className="dl-table-scroll"
          ref={scrollRef}
          onMouseDown={handleTableMouseDown}
          onContextMenu={(e) => {
            const targetEl = e.target as HTMLElement | null;
            if (targetEl?.closest("thead")) return;
            e.preventDefault();
            e.stopPropagation();
            if (selectedTaskIds.length > 0) {
              onSelectTaskIds([]);
            }
            openEntryContextMenu([], e.clientX, e.clientY);
          }}
        >
          <table
            className={`dl-table dl-table-fixed${selectedTaskIds.length > 0 ? " has-selection" : ""}`}
            style={{ width: totalTableWidth, minWidth: "100%" }}
          >
            <colgroup>
              {activeColumns.map((col) => (
                <col key={col.key} style={{ width: effectiveColWidths[col.key] }} />
              ))}
            </colgroup>
            <thead
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setRowMenuPos(null);
                setColMenuPos({ x: e.clientX, y: e.clientY });
              }}
            >
              <tr>
                {activeColumns.map((col, idx) => (
                  <th
                    key={col.key}
                    draggable
                    onDragStart={(e) => {
                      if (
                        (e.target as HTMLElement).closest(
                          ".col-resizer, .tl-check-cell-btn",
                        )
                      ) {
                        e.preventDefault();
                        return;
                      }
                      setDragColKey(col.key);
                      e.dataTransfer.effectAllowed = "move";
                      e.dataTransfer.setData("text/plain", col.key);
                    }}
                    onDragOver={(e) => {
                      if (!dragColKey || dragColKey === col.key) return;
                      e.preventDefault();
                      e.dataTransfer.dropEffect = "move";
                      if (dragOverColKey !== col.key) {
                        setDragOverColKey(col.key);
                      }
                    }}
                    onDragLeave={() => {
                      if (dragOverColKey === col.key) setDragOverColKey(null);
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      const src = (dragColKey ||
                        e.dataTransfer.getData("text/plain")) as ColumnKey;
                      if (src && src !== col.key) {
                        reorderColumns(src, col.key);
                      }
                      setDragColKey(null);
                      setDragOverColKey(null);
                    }}
                    onDragEnd={() => {
                      setDragColKey(null);
                      setDragOverColKey(null);
                    }}
                    className={`${dragOverColKey === col.key ? "is-col-drop-target" : ""}${
                      dragColKey === col.key ? " is-col-dragging" : ""
                    }`}
                    style={col.alignRight ? { textAlign: "right" } : undefined}
                  >
                    {col.key === "fileName" ? (
                      <span className="dl-th-name-wrap">
                        <span className="dl-head-check-slot">
                          <button
                            type="button"
                            className="tl-check-cell-btn"
                            title={allSelected ? "Uncheck all" : "Check all"}
                            aria-label={allSelected ? "Uncheck all" : "Check all"}
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleSelectAll();
                            }}
                          >
                            <FluentCheckbox checked={allSelected} size="sm" />
                          </button>
                        </span>
                        <span className="th-label">{col.label}</span>
                      </span>
                    ) : (
                      <span className="th-label">{col.label}</span>
                    )}
                    {idx < activeColumns.length - 1 && (
                      <span
                        className="col-resizer"
                        onMouseDown={(e) => startResize(col.key, e)}
                      />
                    )}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {filteredTasks.map((task) => {
                const pct =
                  task.totalBytes > 0
                    ? Math.min(
                        100,
                        Math.round(
                          (task.downloadedBytes / task.totalBytes) * 100,
                        ),
                      )
                    : task.status === "completed"
                      ? 100
                      : 0;
                const isSelected = selectedSet.has(task.id);
                return (
                  <tr
                    key={task.id}
                    data-task-id={task.id}
                    className={isSelected ? "is-selected" : ""}
                    onDoubleClick={() => handleRowDoubleClick(task)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      const targets = selectedSet.has(task.id)
                        ? selectedTasks
                        : [task];
                      if (!selectedSet.has(task.id)) {
                        lastAnchorIdRef.current = task.id;
                        onSelectTaskIds([task.id]);
                      }
                      openEntryContextMenu(targets, e.clientX, e.clientY);
                    }}
                  >
                    {activeColumns.map((col) => {
                      if (col.key === "fileName") {
                        const displayName = cleanDownloadName(task.fileName);
                        const ext = getExtensionFromName(displayName);
                        const osIcon = ext ? osIcons[ext] : "";
                        return (
                          <td key={col.key}>
                            <div className="dl-name-cell">
                              <div className="dl-name-left-zone">
                                <span
                                  className="dl-row-check-slot"
                                  onClick={(e) => e.stopPropagation()}
                                  onDoubleClick={(e) => e.stopPropagation()}
                                >
                                  <button
                                    type="button"
                                    className="tl-check-cell-btn"
                                    aria-label={`Select ${displayName}`}
                                    onClick={() => {
                                      const next = new Set(selectedTaskIds);
                                      if (next.has(task.id)) next.delete(task.id);
                                      else next.add(task.id);
                                      lastAnchorIdRef.current = task.id;
                                      onSelectTaskIds(Array.from(next));
                                    }}
                                  >
                                    <FluentCheckbox checked={isSelected} size="sm" />
                                  </button>
                                </span>
                                <span className="dl-row-icon" aria-hidden="true">
                                  {osIcon ? (
                                    <img src={osIcon} alt="" className="dl-os-icon" />
                                  ) : (
                                    renderCategoryIconById(
                                      getIconForTask(task.category),
                                    )
                                  )}
                                </span>
                              </div>
                              <span className="dl-file-name" title={displayName}>
                                {displayName}
                              </span>
                            </div>
                          </td>
                        );
                      }
                      if (col.key === "size") {
                        return (
                          <td key={col.key} className="mono-sm">
                            {task.totalBytes > 0
                              ? formatBytes(task.totalBytes)
                              : "—"}
                          </td>
                        );
                      }
                      if (col.key === "status") {
                        const segs =
                          task.segmentProgress.length > 0
                            ? task.segmentProgress
                            : Array.from(
                                { length: Math.max(1, task.threads) },
                                () => pct,
                              );
                        const activeCh =
                          segs.filter((s) => s < 100).length || segs.length;
                        const telemetryTag =
                          pct >= 99
                            ? "MUX · IO"
                            : pct === 0
                              ? `LINK · ${activeCh}CH`
                              : `RX · ${activeCh}CH`;
                        const telemetryTitle =
                          task.totalBytes > 0
                            ? `${formatBytes(task.downloadedBytes)} / ${formatBytes(task.totalBytes)} · ${activeCh} active stream${activeCh === 1 ? "" : "s"}`
                            : `${activeCh} active stream${activeCh === 1 ? "" : "s"}`;
                        return (
                          <td key={col.key}>
                            {task.status === "downloading" ? (
                              <div
                                className="dl-sci-status"
                                title={telemetryTitle}
                              >
                                <span
                                  className="dl-sci-dot"
                                  aria-hidden="true"
                                />
                                <span className="dl-sci-pct">{pct}%</span>
                                <span className="dl-sci-meta">
                                  {telemetryTag}
                                </span>
                              </div>
                            ) : task.status === "completed" ? (
                              <span className="dl-status-text">Completed</span>
                            ) : task.status === "failed" ? (
                              <span
                                className="dl-status-text"
                                title={task.error}
                              >
                                Failed
                              </span>
                            ) : (
                              <span className="dl-status-text">
                                {task.status === "paused"
                                  ? pct > 0
                                    ? `Paused · ${pct}%`
                                    : "Paused"
                                  : "Queued"}
                              </span>
                            )}
                          </td>
                        );
                      }
                      if (col.key === "trend") {
                        const hist = speedHistory[task.id] ?? [];
                        const samples =
                          hist.length >= 2
                            ? hist.slice(-48)
                            : task.status === "downloading"
                              ? [0, task.speedBps || 0]
                              : [];
                        const peak = Math.max(1024 * 256, ...samples);
                        const w = Math.max(
                          48,
                          Math.round(effectiveColWidths.trend - 18),
                        );
                        const h = 20;
                        const vCols = Math.max(3, Math.min(12, Math.round(w / 24)));
                        const pts =
                          samples.length > 0
                            ? samples
                                .map((v, idx) => {
                                  const x =
                                    (idx / Math.max(1, samples.length - 1)) * w;
                                  const y =
                                    h - (v / peak) * (h - 4) - 2;
                                  return `${x.toFixed(1)},${y.toFixed(1)}`;
                                })
                                .join(" ")
                            : "";
                        return (
                          <td key={col.key} className="dl-trend-cell">
                            {samples.length >= 2 ? (
                              <div className="dl-trend-wrap">
                                <svg
                                  viewBox={`0 0 ${w} ${h}`}
                                  preserveAspectRatio="none"
                                  className="dl-trend-svg"
                                  aria-hidden="true"
                                >
                                  <line
                                    x1="0"
                                    y1={h * 0.5}
                                    x2={w}
                                    y2={h * 0.5}
                                    className="dl-trend-grid"
                                  />
                                  {Array.from({ length: vCols - 1 }, (_, gi) => {
                                    const gx = ((gi + 1) / vCols) * w;
                                    return (
                                      <line
                                        key={gi}
                                        x1={gx}
                                        y1="0"
                                        x2={gx}
                                        y2={h}
                                        className="dl-trend-grid"
                                      />
                                    );
                                  })}
                                  <polygon
                                    points={`0,${h} ${pts} ${w},${h}`}
                                    className="dl-trend-area"
                                  />
                                  <polyline
                                    points={pts}
                                    className="dl-trend-line"
                                    vectorEffect="non-scaling-stroke"
                                  />
                                </svg>
                              </div>
                            ) : (
                              <span
                                className="mono-sm"
                                style={{ color: "var(--on-surface-variant)" }}
                              >
                                —
                              </span>
                            )}
                          </td>
                        );
                      }
                      if (col.key === "speed") {
                        const isFast =
                          task.status === "downloading" && task.speedBps > 0;
                        return (
                          <td key={col.key} className="mono-sm">
                            {isFast ? (
                              <span className="dl-speed-chip">
                                {formatSpeed(task.speedBps)}
                              </span>
                            ) : (
                              "—"
                            )}
                          </td>
                        );
                      }
                      if (col.key === "eta") {
                        return (
                          <td key={col.key} className="mono-sm">
                            {task.status === "downloading"
                              ? formatEta(
                                  task.totalBytes - task.downloadedBytes,
                                  task.speedBps,
                                )
                              : "—"}
                          </td>
                        );
                      }
                      if (col.key === "thr") {
                        return (
                          <td key={col.key} className="mono-sm">
                            {task.threads}x
                          </td>
                        );
                      }
                      if (col.key === "added") {
                        return (
                          <td key={col.key} className="mono-sm">
                            {task.addedAt}
                          </td>
                        );
                      }
                      if (col.key === "url") {
                        return (
                          <td key={col.key} className="mono-sm" title={task.url}>
                            {task.url}
                          </td>
                        );
                      }
                      if (col.key === "savePath") {
                        const cleanPath = task.savePath
                          ? stripEmojis(task.savePath)
                          : "Pending";
                        const shortLoc = formatShortLocation(task.savePath);
                        return (
                          <td
                            key={col.key}
                            className="mono-sm"
                            title={cleanPath}
                          >
                            {task.savePath ? (
                              <button
                                type="button"
                                className="dl-loc-pill"
                                title={cleanPath}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void onOpenFolder(task.savePath);
                                }}
                              >
                                <FolderRegular className="dl-win-folder-icon" />
                                <span>{shortLoc}</span>
                              </button>
                            ) : (
                              <span style={{ color: "var(--on-surface-variant)" }}>
                                Pending
                              </span>
                            )}
                          </td>
                        );
                      }
                      return (
                        <td
                          key={col.key}
                          style={{ textAlign: "right" }}
                          onClick={(e) => e.stopPropagation()}
                          onDoubleClick={(e) => e.stopPropagation()}
                        >
                          <div className="dl-row-actions">
                            {task.status === "downloading" ? (
                              <button
                                type="button"
                                className="dl-icon-btn"
                                title="Pause download"
                                aria-label="Pause download"
                                onClick={() => void onPauseTasks([task.id])}
                              >
                                <PauseRegular />
                              </button>
                            ) : task.status === "completed" && task.savePath ? (
                              <button
                                type="button"
                                className="dl-icon-btn"
                                title="Open downloaded file"
                                aria-label="Open downloaded file"
                                onClick={() => void onOpenFile(task.savePath)}
                              >
                                <OpenRegular />
                              </button>
                            ) : task.status !== "completed" ? (
                              <button
                                type="button"
                                className="dl-icon-btn"
                                title="Resume download"
                                aria-label="Resume download"
                                onClick={() => void onResumeTasks([task.id])}
                              >
                                <PlayRegular />
                              </button>
                            ) : null}

                            <button
                              type="button"
                              className="dl-icon-btn"
                              title="Show live transfer & connections"
                              aria-label="Show live transfer"
                              onClick={() => onOpenDetails(task.id)}
                            >
                              <PulseRegular />
                            </button>

                            {task.savePath && (
                              <button
                                type="button"
                                className="dl-icon-btn"
                                title="Show in Explorer"
                                aria-label="Show in Explorer"
                                onClick={() => void onOpenFolder(task.savePath)}
                              >
                                <FolderRegular />
                              </button>
                            )}

                            <button
                              type="button"
                              className="dl-icon-btn is-danger"
                              title="Remove from list"
                              aria-label="Remove from list"
                              onClick={() => onRemoveTasks([task.id])}
                            >
                              <DeleteRegular />
                            </button>
                          </div>
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
              <tr className="dl-filler-row" aria-hidden="true">
                {activeColumns.map((col) => (
                  <td key={col.key} />
                ))}
              </tr>
            </tbody>
          </table>

          {marquee && (
            <div
              className="dl-marquee-box"
              style={{
                left: marquee.left,
                top: marquee.top,
                width: marquee.width,
                height: marquee.height,
              }}
            />
          )}
        </div>
      </div>

      {/* Header Right-Click Column Menu */}
      {colMenuPos && (
        <div
          ref={colMenuRef}
          className="col-context-menu"
          style={{
            left: Math.min(colMenuPos.x, window.innerWidth - 210),
            top: Math.min(colMenuPos.y, window.innerHeight - 320),
          }}
          role="menu"
        >
          <div className="dropdown-section-label">Columns</div>
          {ALL_COLUMNS.map((col) => {
            const checked = col.locked || visibleCols[col.key];
            return (
              <button
                key={col.key}
                type="button"
                className="dropdown-menu-item"
                disabled={col.locked}
                onClick={() => toggleColumn(col.key)}
              >
                <span className="tl-menu-icon-row">
                  <span className="tl-menu-mark">
                    {checked ? <CheckmarkRegular /> : null}
                  </span>
                  <span>{col.label}</span>
                </span>
              </button>
            );
          })}
          <div className="dropdown-divider" />
          <button
            type="button"
            className="dropdown-menu-item"
            onClick={resetColumns}
          >
            <span className="tl-menu-icon-row">
              <span className="tl-menu-mark">
                <ArrowCounterclockwiseRegular />
              </span>
              <span>Reset Default Columns</span>
            </span>
          </button>
        </div>
      )}

      {/* Thread Link Fluent Context Menu (Entry & Empty Area) */}
      {rowMenuPos && (
        <div
          ref={rowMenuRef}
          className="col-context-menu tl-entry-menu"
          style={{
            left:
              rowMenuAdjustedPos?.left ??
              Math.max(8, Math.min(rowMenuPos.x, window.innerWidth - 252)),
            top:
              rowMenuAdjustedPos?.top ??
              Math.max(8, Math.min(rowMenuPos.y, window.innerHeight - 440)),
          }}
          role="menu"
        >
          {selectedTasks.length === 0 ? (
            <>
              <button
                type="button"
                className="dropdown-menu-item tl-menu-split-item"
                onClick={() => {
                  setRowMenuPos(null);
                  onOpenAddUrl?.();
                }}
              >
                <span className="tl-menu-item-main">
                  <span className="tl-menu-ico" aria-hidden="true">
                    <AddRegular />
                  </span>
                  <span>Add New Download</span>
                </span>
                <span className="tl-menu-shortcut">Ctrl+N</span>
              </button>

              <button
                type="button"
                className="dropdown-menu-item"
                onClick={() => {
                  setRowMenuPos(null);
                  onOpenBatch?.();
                }}
              >
                <span className="tl-menu-item-main">
                  <span className="tl-menu-ico" aria-hidden="true">
                    <DocumentCopyRegular />
                  </span>
                  <span>Batch Grabber</span>
                </span>
              </button>

              <div className="dropdown-divider" />

              <button
                type="button"
                className="dropdown-menu-item"
                disabled={!hasAnyResumable}
                onClick={() => {
                  setRowMenuPos(null);
                  onResumeAll?.();
                }}
              >
                <span className="tl-menu-item-main">
                  <span className="tl-menu-ico" aria-hidden="true">
                    <PlayRegular />
                  </span>
                  <span>Resume All</span>
                </span>
              </button>

              <button
                type="button"
                className="dropdown-menu-item"
                disabled={!hasAnyActive}
                onClick={() => {
                  setRowMenuPos(null);
                  onPauseAll?.();
                }}
              >
                <span className="tl-menu-item-main">
                  <span className="tl-menu-ico" aria-hidden="true">
                    <HandLeftRegular />
                  </span>
                  <span>Stop All</span>
                </span>
              </button>

              <button
                type="button"
                className="dropdown-menu-item"
                disabled={!hasAnyCompleted}
                onClick={() => {
                  setRowMenuPos(null);
                  onClearCompleted();
                }}
              >
                <span className="tl-menu-item-main">
                  <span className="tl-menu-ico" aria-hidden="true">
                    <BroomRegular />
                  </span>
                  <span>Clear Completed</span>
                </span>
              </button>

              <div className="dropdown-divider" />

              {/* On Double click submenu */}
              <div
                className="submenu-row-wrap"
                onMouseEnter={() => setRowSubmenu("dblclick")}
                onMouseLeave={() => setRowSubmenu(null)}
              >
                <button
                  type="button"
                  className={`dropdown-menu-item tl-menu-split-item ${rowSubmenu === "dblclick" ? "is-sub-open" : ""}`}
                  onClick={() =>
                    setRowSubmenu((s) => (s === "dblclick" ? null : "dblclick"))
                  }
                >
                  <span className="tl-menu-item-main">
                    <span className="tl-menu-ico" aria-hidden="true">
                      <CursorClickRegular />
                    </span>
                    <span>On Double click</span>
                  </span>
                  <span className="submenu-arrow" aria-hidden="true">
                    <ChevronRightRegular />
                  </span>
                </button>

                {rowSubmenu === "dblclick" && (
                  <div
                    className={`submenu-panel ${rowMenuAdjustedPos?.flipSubmenuLeft ? "is-left" : ""} ${rowMenuAdjustedPos?.flipSubmenuUp ? "is-up" : ""}`}
                    role="menu"
                  >
                    <button
                      type="button"
                      className="dropdown-menu-item"
                      onClick={() => setAndSaveDoubleClick("details")}
                    >
                      <span className="tl-menu-icon-row">
                        <span className="tl-menu-mark">
                          {doubleClickAction === "details" ? <CheckmarkRegular /> : null}
                        </span>
                        <span>Show Live Transfer</span>
                      </span>
                    </button>
                    <button
                      type="button"
                      className="dropdown-menu-item"
                      onClick={() => setAndSaveDoubleClick("open_file")}
                    >
                      <span className="tl-menu-icon-row">
                        <span className="tl-menu-mark">
                          {doubleClickAction === "open_file" ? <CheckmarkRegular /> : null}
                        </span>
                        <span>Open File</span>
                      </span>
                    </button>
                    <button
                      type="button"
                      className="dropdown-menu-item"
                      onClick={() => setAndSaveDoubleClick("open_folder")}
                    >
                      <span className="tl-menu-icon-row">
                        <span className="tl-menu-mark">
                          {doubleClickAction === "open_folder" ? <CheckmarkRegular /> : null}
                        </span>
                        <span>Open Folder</span>
                      </span>
                    </button>
                  </div>
                )}
              </div>

              <div className="dropdown-divider" />

              <button
                type="button"
                className="dropdown-menu-item tl-menu-split-item"
                onClick={() => {
                  setRowMenuPos(null);
                  onOpenOptions?.();
                }}
              >
                <span className="tl-menu-item-main">
                  <span className="tl-menu-ico" aria-hidden="true">
                    <SettingsRegular />
                  </span>
                  <span>Options</span>
                </span>
                <span className="tl-menu-shortcut">Ctrl+,</span>
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="dropdown-menu-item"
                disabled={!canOpenSingleFile}
                onClick={() => {
                  if (!singleSelected?.savePath) return;
                  setRowMenuPos(null);
                  void onOpenFile(singleSelected.savePath);
                }}
              >
                <span className="tl-menu-item-main">
                  <span className="tl-menu-ico" aria-hidden="true">
                    <OpenRegular />
                  </span>
                  <span>Open</span>
                </span>
              </button>

              <button
                type="button"
                className="dropdown-menu-item"
                disabled={!canOpenSingleFile}
                onClick={() => {
                  if (!singleSelected?.savePath) return;
                  setRowMenuPos(null);
                  void onOpenWith(singleSelected.savePath);
                }}
              >
                <span className="tl-menu-item-main">
                  <span className="tl-menu-ico" aria-hidden="true">
                    <AppsRegular />
                  </span>
                  <span>Open with...</span>
                </span>
              </button>

              <button
                type="button"
                className="dropdown-menu-item"
                disabled={!firstFolderPath}
                onClick={() => {
                  if (!firstFolderPath) return;
                  setRowMenuPos(null);
                  void onOpenFolder(firstFolderPath);
                }}
              >
                <span className="tl-menu-item-main">
                  <span className="tl-menu-ico" aria-hidden="true">
                    <FolderOpenRegular />
                  </span>
                  <span>Open folder</span>
                </span>
              </button>

              <div className="dropdown-divider" />

              <button
                type="button"
                className="dropdown-menu-item tl-menu-split-item"
                disabled={!singleSelected}
                onClick={() => {
                  if (!singleSelected) return;
                  setRowMenuPos(null);
                  setRenameTarget({
                    id: singleSelected.id,
                    value: singleSelected.fileName,
                  });
                }}
              >
                <span className="tl-menu-item-main">
                  <span className="tl-menu-ico" aria-hidden="true">
                    <EditRegular />
                  </span>
                  <span>Move / Rename</span>
                </span>
                <span className="tl-menu-shortcut">Ctrl+M</span>
              </button>

              {/* Move to Category Submenu */}
              <div
                className="submenu-row-wrap"
                onMouseEnter={() => setRowSubmenu("move")}
                onMouseLeave={() => setRowSubmenu(null)}
              >
                <button
                  type="button"
                  className={`dropdown-menu-item tl-menu-split-item ${rowSubmenu === "move" ? "is-sub-open" : ""}`}
                  onClick={() =>
                    setRowSubmenu((s) => (s === "move" ? null : "move"))
                  }
                >
                  <span className="tl-menu-item-main">
                    <span className="tl-menu-ico" aria-hidden="true">
                      <FolderArrowRightRegular />
                    </span>
                    <span>Move to category</span>
                  </span>
                  <span className="submenu-arrow" aria-hidden="true">
                    <ChevronRightRegular />
                  </span>
                </button>

                {rowSubmenu === "move" && (
                  <div
                    className={`submenu-panel ${rowMenuAdjustedPos?.flipSubmenuLeft ? "is-left" : ""}`}
                    role="menu"
                  >
                    {categories.map((cat) => (
                      <button
                        key={cat.id}
                        type="button"
                        className="dropdown-menu-item"
                        onClick={() => {
                          const ids = selectedTasks.map((t) => t.id);
                          setRowMenuPos(null);
                          setRowSubmenu(null);
                          onMoveTasksCategory(ids, cat.id);
                        }}
                      >
                        <span className="tl-menu-ico" aria-hidden="true">
                          {renderCategoryIconById(cat.icon)}
                        </span>
                        <span>{cat.label}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="dropdown-divider" />

              <button
                type="button"
                className="dropdown-menu-item"
                onClick={() => {
                  const ids = selectedTasks.map((t) => t.id);
                  setRowMenuPos(null);
                  void onRedownloadTasks(ids);
                }}
              >
                <span className="tl-menu-item-main">
                  <span className="tl-menu-ico" aria-hidden="true">
                    <ArrowClockwiseRegular />
                  </span>
                  <span>Redownload</span>
                </span>
              </button>

              <button
                type="button"
                className="dropdown-menu-item"
                disabled={!canResumeAny}
                onClick={() => {
                  const ids = selectedTasks.map((t) => t.id);
                  setRowMenuPos(null);
                  void onResumeTasks(ids);
                }}
              >
                <span className="tl-menu-item-main">
                  <span className="tl-menu-ico" aria-hidden="true">
                    <PlayRegular />
                  </span>
                  <span>Resume Download</span>
                </span>
              </button>

              <button
                type="button"
                className="dropdown-menu-item"
                disabled={!canPauseAny}
                onClick={() => {
                  const ids = selectedTasks.map((t) => t.id);
                  setRowMenuPos(null);
                  void onPauseTasks(ids);
                }}
              >
                <span className="tl-menu-item-main">
                  <span className="tl-menu-ico" aria-hidden="true">
                    <PauseRegular />
                  </span>
                  <span>Stop Download</span>
                </span>
              </button>

              <div className="dropdown-divider" />

              <button
                type="button"
                className="dropdown-menu-item"
                disabled={!singleSelected}
                onClick={() => {
                  if (!singleSelected) return;
                  setRowMenuPos(null);
                  setRefreshUrlTarget({
                    id: singleSelected.id,
                    value: singleSelected.url,
                  });
                }}
              >
                <span className="tl-menu-item-main">
                  <span className="tl-menu-ico" aria-hidden="true">
                    <LinkEditRegular />
                  </span>
                  <span>Refresh address</span>
                </span>
              </button>

              <button
                type="button"
                className="dropdown-menu-item"
                onClick={() => {
                  const urls = selectedTasks.map((t) => t.url).join("\n");
                  void downloadClient.writeClipboardText(urls);
                  setRowMenuPos(null);
                }}
              >
                <span className="tl-menu-item-main">
                  <span className="tl-menu-ico" aria-hidden="true">
                    <CopyRegular />
                  </span>
                  <span>Copy link{selectedTasks.length > 1 ? "s" : ""}</span>
                </span>
              </button>

              <div className="dropdown-divider" />

              {/* Add to queue submenu */}
              <div
                className="submenu-row-wrap"
                onMouseEnter={() => setRowSubmenu("queue")}
                onMouseLeave={() => setRowSubmenu(null)}
              >
                <button
                  type="button"
                  className={`dropdown-menu-item tl-menu-split-item ${rowSubmenu === "queue" ? "is-sub-open" : ""}`}
                  disabled={!canEnqueueAny}
                  onClick={() =>
                    setRowSubmenu((s) => (s === "queue" ? null : "queue"))
                  }
                >
                  <span className="tl-menu-item-main">
                    <span className="tl-menu-ico" aria-hidden="true">
                      <ListRegular />
                    </span>
                    <span>Add to queue</span>
                  </span>
                  <span className="submenu-arrow" aria-hidden="true">
                    <ChevronRightRegular />
                  </span>
                </button>

                {rowSubmenu === "queue" && canEnqueueAny && (
                  <div
                    className={`submenu-panel ${rowMenuAdjustedPos?.flipSubmenuLeft ? "is-left" : ""} ${rowMenuAdjustedPos?.flipSubmenuUp ? "is-up" : ""}`}
                    role="menu"
                  >
                    <button
                      type="button"
                      className="dropdown-menu-item"
                      onClick={() => {
                        const ids = selectedTasks.map((t) => t.id);
                        setRowMenuPos(null);
                        setRowSubmenu(null);
                        void onQueueState(ids, "enqueue");
                      }}
                    >
                      <span>Main Queue</span>
                    </button>
                    <button
                      type="button"
                      className="dropdown-menu-item"
                      onClick={() => {
                        const ids = selectedTasks.map((t) => t.id);
                        setRowMenuPos(null);
                        setRowSubmenu(null);
                        void onResumeTasks(ids);
                      }}
                    >
                      <span>Start Immediately</span>
                    </button>
                  </div>
                )}
              </div>

              <button
                type="button"
                className="dropdown-menu-item"
                disabled={!canDequeueAny}
                onClick={() => {
                  const ids = selectedTasks.map((t) => t.id);
                  setRowMenuPos(null);
                  void onQueueState(ids, "dequeue");
                }}
              >
                <span className="tl-menu-item-main">
                  <span className="tl-menu-ico" aria-hidden="true">
                    <DismissCircleRegular />
                  </span>
                  <span>Remove from queue</span>
                </span>
              </button>

              {/* On Double click submenu */}
              <div
                className="submenu-row-wrap"
                onMouseEnter={() => setRowSubmenu("dblclick")}
                onMouseLeave={() => setRowSubmenu(null)}
              >
                <button
                  type="button"
                  className={`dropdown-menu-item tl-menu-split-item ${rowSubmenu === "dblclick" ? "is-sub-open" : ""}`}
                  onClick={() =>
                    setRowSubmenu((s) => (s === "dblclick" ? null : "dblclick"))
                  }
                >
                  <span className="tl-menu-item-main">
                    <span className="tl-menu-ico" aria-hidden="true">
                      <CursorClickRegular />
                    </span>
                    <span>On Double click</span>
                  </span>
                  <span className="submenu-arrow" aria-hidden="true">
                    <ChevronRightRegular />
                  </span>
                </button>

                {rowSubmenu === "dblclick" && (
                  <div
                    className={`submenu-panel ${rowMenuAdjustedPos?.flipSubmenuLeft ? "is-left" : ""} ${rowMenuAdjustedPos?.flipSubmenuUp ? "is-up" : ""}`}
                    role="menu"
                  >
                    <button
                      type="button"
                      className="dropdown-menu-item"
                      onClick={() => setAndSaveDoubleClick("details")}
                    >
                      <span className="tl-menu-icon-row">
                        <span className="tl-menu-mark">
                          {doubleClickAction === "details" ? <CheckmarkRegular /> : null}
                        </span>
                        <span>Show Live Transfer</span>
                      </span>
                    </button>
                    <button
                      type="button"
                      className="dropdown-menu-item"
                      onClick={() => setAndSaveDoubleClick("open_file")}
                    >
                      <span className="tl-menu-icon-row">
                        <span className="tl-menu-mark">
                          {doubleClickAction === "open_file" ? <CheckmarkRegular /> : null}
                        </span>
                        <span>Open File</span>
                      </span>
                    </button>
                    <button
                      type="button"
                      className="dropdown-menu-item"
                      onClick={() => setAndSaveDoubleClick("open_folder")}
                    >
                      <span className="tl-menu-icon-row">
                        <span className="tl-menu-mark">
                          {doubleClickAction === "open_folder" ? <CheckmarkRegular /> : null}
                        </span>
                        <span>Open Folder</span>
                      </span>
                    </button>
                  </div>
                )}
              </div>

              <button
                type="button"
                className="dropdown-menu-item"
                disabled={!singleSelected}
                onClick={() => {
                  if (!singleSelected) return;
                  setRowMenuPos(null);
                  onOpenDetails(singleSelected.id);
                }}
              >
                <span className="tl-menu-item-main">
                  <span className="tl-menu-ico" aria-hidden="true">
                    <InfoRegular />
                  </span>
                  <span>Properties</span>
                </span>
              </button>

              <div className="dropdown-divider" />

              <button
                type="button"
                className="dropdown-menu-item is-danger"
                onClick={() => {
                  const ids = selectedTasks.map((t) => t.id);
                  setRowMenuPos(null);
                  onRemoveTasks(ids);
                }}
              >
                <span className="tl-menu-item-main">
                  <span className="tl-menu-ico" aria-hidden="true">
                    <DeleteRegular />
                  </span>
                  <span>
                    Remove{selectedTasks.length > 1 ? ` (${selectedTasks.length})` : ""}
                  </span>
                </span>
              </button>
            </>
          )}
        </div>
      )}

      {/* Move / Rename Modal */}
      {renameTarget && (
        <div
          className="tl-modal-backdrop"
          onMouseDown={() => setRenameTarget(null)}
        >
          <form
            autoComplete="off"
            className="tl-modal fluent-card"
            style={{ width: 420, maxWidth: "92vw" }}
            onMouseDown={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              e.preventDefault();
              void onRenameTask(renameTarget.id, renameTarget.value);
              setRenameTarget(null);
            }}
          >
            <div className="tl-modal-header">
              <span style={{ fontWeight: 500 }}>Move / Rename</span>
            </div>
            <div className="win-field">
              <label htmlFor="tl-rename-input" className="win-field-label">
                File name or destination path
              </label>
              <input
                id="tl-rename-input"
                type="text"
                autoComplete="off"
                spellCheck={false}
                className="fluent-input"
                autoFocus
                value={renameTarget.value}
                onChange={(e) =>
                  setRenameTarget({ ...renameTarget, value: e.target.value })
                }
              />
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <button
                type="button"
                className="shell-pill-secondary kv-rect-btn"
                onClick={() => setRenameTarget(null)}
              >
                Cancel
              </button>
              <button type="submit" className="primary-btn compact-btn">
                Save
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Refresh Download Address Modal */}
      {refreshUrlTarget && (
        <div
          className="tl-modal-backdrop"
          onMouseDown={() => setRefreshUrlTarget(null)}
        >
          <form
            autoComplete="off"
            className="tl-modal fluent-card"
            style={{ width: 460, maxWidth: "92vw" }}
            onMouseDown={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              e.preventDefault();
              onRefreshTaskUrl(refreshUrlTarget.id, refreshUrlTarget.value);
              setRefreshUrlTarget(null);
            }}
          >
            <div className="tl-modal-header">
              <span style={{ fontWeight: 500 }}>Refresh Download Address</span>
            </div>
            <div className="win-field">
              <label htmlFor="tl-refresh-url" className="win-field-label">
                New Download URL
              </label>
              <input
                id="tl-refresh-url"
                type="url"
                autoComplete="off"
                spellCheck={false}
                className="fluent-input"
                autoFocus
                required
                value={refreshUrlTarget.value}
                onChange={(e) =>
                  setRefreshUrlTarget({
                    ...refreshUrlTarget,
                    value: e.target.value,
                  })
                }
              />
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <button
                type="button"
                className="shell-pill-secondary kv-rect-btn"
                onClick={() => setRefreshUrlTarget(null)}
              >
                Cancel
              </button>
              <button type="submit" className="primary-btn compact-btn">
                Update Address
              </button>
            </div>
          </form>
        </div>
      )}
    </section>
  );
}
