import { useEffect, useMemo, useState } from "react";
import {
  ArrowMinimizeRegular,
  DeleteRegular,
  DismissRegular,
  FolderRegular,
  OpenRegular,
  PauseRegular,
  PlayRegular,
} from "@fluentui/react-icons";
import { getExtensionFromName, useFileTypeIcons } from "../hooks/useFileTypeIcons";
import type { DownloadTask } from "../types";
import {
  cleanDownloadName,
  formatBytes,
  formatEta,
  formatSpeed,
  getCategoryLabel,
} from "../utils/formatters";
import { APP_CONFIG } from "../config/appConfig";
import BrandLogo from "./BrandLogo";
import ErrorBanner from "./ErrorBanner";
import { CloseIcon, DownloadIcon } from "./WinIcons";

interface DownloadDetailsPanelProps {
  task: DownloadTask;
  speedHistory: number[];
  onClose: () => void;
  onMinimizeToManager?: () => void;
  onPause: (id: string) => Promise<void>;
  onResume: (id: string) => Promise<void>;
  onRemove: (id: string) => void;
  onOpenFolder: (path: string) => Promise<void>;
  onOpenFile?: (path: string) => Promise<void>;
}

const WINDOW_SECONDS = 60;

/** Smooth quadratic midpoint SVG path matching Windows 11 Task Manager curves */
function buildSmoothPath(coords: { x: number; y: number }[]): string {
  if (coords.length === 0) return "";
  if (coords.length === 1) {
    return `M ${coords[0].x.toFixed(1)} ${coords[0].y.toFixed(1)}`;
  }
  let d = `M ${coords[0].x.toFixed(1)} ${coords[0].y.toFixed(1)}`;
  for (let i = 0; i < coords.length - 1; i++) {
    const curr = coords[i];
    const next = coords[i + 1];
    const midX = (curr.x + next.x) / 2;
    const midY = (curr.y + next.y) / 2;
    if (i === 0) {
      d += ` L ${midX.toFixed(1)} ${midY.toFixed(1)}`;
    } else {
      d += ` Q ${curr.x.toFixed(1)} ${curr.y.toFixed(1)}, ${midX.toFixed(1)} ${midY.toFixed(1)}`;
    }
  }
  const last = coords[coords.length - 1];
  d += ` L ${last.x.toFixed(1)} ${last.y.toFixed(1)}`;
  return d;
}

/** Orthogonal step path (System History telemetry style) */
function buildStepPath(coords: { x: number; y: number }[]): string {
  if (coords.length === 0) return "";
  let d = `M ${coords[0].x.toFixed(1)} ${coords[0].y.toFixed(1)}`;
  for (let i = 1; i < coords.length; i++) {
    const prev = coords[i - 1];
    const curr = coords[i];
    d += ` L ${curr.x.toFixed(1)} ${prev.y.toFixed(1)} L ${curr.x.toFixed(1)} ${curr.y.toFixed(1)}`;
  }
  return d;
}

export function DownloadDetailsPanel({
  task,
  speedHistory,
  onClose,
  onMinimizeToManager,
  onPause,
  onResume,
  onRemove,
  onOpenFolder,
  onOpenFile,
}: DownloadDetailsPanelProps) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [focusedThread, setFocusedThread] = useState<number | "all">("all");
  const [graphMode, setGraphMode] = useState<"smooth" | "step">("smooth");
  const osIcons = useFileTypeIcons([task.fileName]);
  const ext = getExtensionFromName(task.fileName);
  const osIcon = ext ? osIcons[ext] : "";

  const segments = useMemo(
    () =>
      task.segmentProgress.length > 0
        ? task.segmentProgress
        : Array.from({ length: Math.max(1, task.threads) }, () =>
            task.status === "completed" ? 100 : 0,
          ),
    [task.segmentProgress, task.threads, task.status],
  );

  // Per-connection slice rows (N., Downloaded, Speed share, Info)
  const connectionRows = useMemo(() => {
    const n = Math.max(1, segments.length);
    const sliceTotal = task.totalBytes > 0 ? Math.round(task.totalBytes / n) : 0;
    const activeSlots = segments.filter((p) => p > 0 && p < 100).length || n;
    const perSlotSpeed =
      task.status === "downloading"
        ? Math.round(task.speedBps / Math.max(1, activeSlots))
        : 0;

    return segments.map((segPct, idx) => {
      const clamped = Math.min(100, Math.max(0, segPct));
      const dlBytes =
        sliceTotal > 0
          ? Math.round((clamped / 100) * sliceTotal)
          : idx === 0
            ? task.downloadedBytes
            : 0;
      let info = "Idle";
      if (task.status === "completed" || clamped >= 100) {
        info = "Completed";
      } else if (task.status === "failed") {
        info = task.error ? "Connection error" : "Stopped";
      } else if (task.status === "paused") {
        info = clamped > 0 ? `Paused at ${clamped}%` : "Paused";
      } else if (task.status === "queued") {
        info = "Queued";
      } else if (clamped === 0) {
        info = "Send GET...";
      } else {
        info = "Receiving data...";
      }
      return {
        num: idx + 1,
        pct: clamped,
        downloadedBytes: dlBytes,
        sliceTotal,
        speedBps: clamped < 100 && task.status === "downloading" ? perSlotSpeed : 0,
        info,
      };
    });
  }, [segments, task.totalBytes, task.downloadedBytes, task.speedBps, task.status, task.error]);

  const activeThreadCount =
    focusedThread === "all" ? segments.length : 1;

  const windowSamples = useMemo(() => {
    const raw = speedHistory.length > 0 ? speedHistory : [task.speedBps ?? 0];
    const scaled =
      focusedThread === "all"
        ? raw
        : raw.map((v) => Math.round(v / Math.max(1, segments.length)));
    const sliced = scaled.slice(-WINDOW_SECONDS);
    if (sliced.length >= WINDOW_SECONDS) return sliced;
    const pad = new Array<number>(WINDOW_SECONDS - sliced.length).fill(0);
    return [...pad, ...sliced];
  }, [speedHistory, task.speedBps, focusedThread, segments.length]);

  const rawMax = useMemo(() => Math.max(0, ...windowSamples), [windowSamples]);
  const ceilingSpeed = useMemo(
    () => Math.max(512 * 1024, rawMax * 1.18),
    [rawMax],
  );

  const avgSpeed = useMemo(() => {
    const nonZero = windowSamples.filter((s) => s > 0);
    if (nonZero.length === 0) return 0;
    return nonZero.reduce((a, b) => a + b, 0) / nonZero.length;
  }, [windowSamples]);

  const pct =
    task.totalBytes > 0
      ? Math.min(100, (task.downloadedBytes / task.totalBytes) * 100)
      : task.status === "completed"
        ? 100
        : 0;

  const graphW = 620;
  const graphH = 132;

  const coords = useMemo(
    () =>
      windowSamples.map((val, idx) => {
        const x = (idx / (WINDOW_SECONDS - 1)) * graphW;
        const y = graphH - (val / ceilingSpeed) * (graphH - 14) - 4;
        return { x, y, val };
      }),
    [windowSamples, ceilingSpeed],
  );

  const chartLinePath = useMemo(
    () => (graphMode === "step" ? buildStepPath(coords) : buildSmoothPath(coords)),
    [coords, graphMode],
  );
  const chartAreaPath = useMemo(() => {
    if (!chartLinePath) return "";
    return `${chartLinePath} L ${graphW} ${graphH} L 0 ${graphH} Z`;
  }, [chartLinePath]);

  const activeConnectionsNow = useMemo(() => {
    if (task.status !== "downloading") return 0;
    if (focusedThread !== "all") {
      const seg = segments[focusedThread];
      return typeof seg === "number" && seg < 100 ? 1 : 0;
    }
    const live = segments.filter((p) => p < 100).length;
    return live > 0 ? live : segments.length;
  }, [segments, task.status, focusedThread]);

  const hoverPoint = hoverIdx !== null ? coords[hoverIdx] : null;
  const hoverSecondsAgo =
    hoverIdx !== null ? WINDOW_SECONDS - 1 - hoverIdx : 0;

  const handleGraphMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    setHoverIdx(Math.round(ratio * (WINDOW_SECONDS - 1)));
  };

  return (
    <div className="tm-single-shell">
      <div className="tm-main-col">
        {/* Compact Minimal File Header */}
        <div className="tm-header-row">
          <div className="tm-file-ident">
            {osIcon ? (
              <img src={osIcon} alt="" className="tm-app-icon" />
            ) : (
              <DownloadIcon className="tm-app-icon-svg" />
            )}
            <div className="tm-file-titles">
              <div className="tm-file-name" title={cleanDownloadName(task.fileName)}>
                {cleanDownloadName(task.fileName)}
              </div>
              <div className="tm-file-meta" title={task.savePath || undefined}>
                {ext ? ext.toUpperCase() : "File"} · {getCategoryLabel(task.category)}
              </div>
            </div>
          </div>

          <div className="tm-header-stat">
            <span className="tm-header-stat-thin">
              {task.totalBytes > 0
                ? `${formatBytes(task.downloadedBytes)} / ${formatBytes(task.totalBytes)}`
                : task.status === "failed"
                  ? "Failed"
                  : task.status === "paused"
                    ? "Paused"
                    : "Pending"}
              {task.status === "downloading" ? ` · ${pct.toFixed(0)}%` : ""}
            </span>
          </div>
        </div>

        {/* Compact Metric Ribbon + Smooth / Step Switcher */}
        <div className="tm-telemetry-bar">
          <div className="tm-metric-ribbon">
            <div className="tm-metric-cell">
              <span className="tm-metric-lbl">
                {task.status === "downloading" && (
                  <span className="tm-live-dot" aria-hidden="true" />
                )}
                Speed
              </span>
              <span className="tm-metric-val">
                {task.status === "downloading"
                  ? formatSpeed(
                      focusedThread === "all"
                        ? task.speedBps
                        : Math.round(task.speedBps / Math.max(1, segments.length)),
                    )
                  : "0 KB/s"}
              </span>
            </div>
            <div className="tm-metric-cell">
              <span className="tm-metric-lbl">Avg</span>
              <span className="tm-metric-val">{formatSpeed(avgSpeed)}</span>
            </div>
            <div className="tm-metric-cell">
              <span className="tm-metric-lbl">Peak</span>
              <span className="tm-metric-val">{formatSpeed(rawMax)}</span>
            </div>
            <div className="tm-metric-cell">
              <span className="tm-metric-lbl">Connections</span>
              <span className="tm-metric-val">
                {task.status === "downloading"
                  ? `${activeConnectionsNow} / ${activeThreadCount}`
                  : `${activeThreadCount}x`}
              </span>
            </div>
            <div className="tm-metric-cell">
              <span className="tm-metric-lbl">ETA</span>
              <span className="tm-metric-val">
                {task.status === "downloading"
                  ? formatEta(task.totalBytes - task.downloadedBytes, task.speedBps)
                  : task.status === "completed"
                    ? "Done"
                    : "—"}
              </span>
            </div>
          </div>

          <div className="tm-graph-toggle" role="group" aria-label="Graph style">
            <button
              type="button"
              className={`tm-graph-toggle-btn ${graphMode === "smooth" ? "is-active" : ""}`}
              onClick={() => setGraphMode("smooth")}
            >
              Smooth
            </button>
            <button
              type="button"
              className={`tm-graph-toggle-btn ${graphMode === "step" ? "is-active" : ""}`}
              onClick={() => setGraphMode("step")}
            >
              Step
            </button>
          </div>
        </div>

        {/* Live Speed Grid Graph */}
        <div className="tm-graph-box">
          <div className="tm-graph-body-row">
            <div className="tm-y-axis tm-y-axis-tight">
              <span>{formatSpeed(ceilingSpeed)}</span>
              <span>{formatSpeed(ceilingSpeed * 0.5)}</span>
              <span>0</span>
            </div>

            <div className="tm-graph-stack">
              <div className="tm-graph-canvas-wrap" style={{ height: 132 }}>
                <svg
                  viewBox={`0 0 ${graphW} ${graphH}`}
                  preserveAspectRatio="none"
                  className="tm-graph-svg"
                  onMouseMove={handleGraphMouseMove}
                  onMouseLeave={() => setHoverIdx(null)}
                >
                  {[0.25, 0.5, 0.75].map((f) => (
                    <line
                      key={`h-${f}`}
                      x1="0"
                      y1={graphH * f}
                      x2={graphW}
                      y2={graphH * f}
                      className="tm-grid-line"
                    />
                  ))}
                  {[1 / 6, 2 / 6, 3 / 6, 4 / 6, 5 / 6].map((f) => (
                    <line
                      key={`v-${f}`}
                      x1={graphW * f}
                      y1="0"
                      x2={graphW * f}
                      y2={graphH}
                      className="tm-grid-line"
                    />
                  ))}

                  {chartAreaPath && <path d={chartAreaPath} className="tm-graph-area" />}
                  {chartLinePath && <path d={chartLinePath} className="tm-graph-line" />}

                  {hoverPoint && (
                    <>
                      <line
                        x1={hoverPoint.x}
                        y1="0"
                        x2={hoverPoint.x}
                        y2={graphH}
                        className="tm-crosshair"
                      />
                      <circle
                        cx={hoverPoint.x}
                        cy={hoverPoint.y}
                        r="4"
                        className="tm-hover-dot"
                      />
                    </>
                  )}
                </svg>

                {hoverPoint && (
                  <div
                    className="tm-hover-tooltip"
                    style={{
                      left: `${Math.min(72, Math.max(4, (hoverPoint.x / graphW) * 100 - 8))}%`,
                    }}
                  >
                    <div className="tm-tooltip-time">
                      {hoverSecondsAgo === 0 ? "Now" : `${hoverSecondsAgo} s ago`}
                    </div>
                    <div className="tm-tooltip-val">
                      <span className="tm-dot-swatch" />
                      <span>{formatSpeed(hoverPoint.val)}</span>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Middle Action Bar (Compact Controls between Graph & Connections) */}
        <div className="tm-mid-actions-row">
          <div className="tm-footer-left">
            {onMinimizeToManager && (
              <button
                type="button"
                className="shell-pill-secondary kv-rect-btn tm-action-btn"
                title="Hide this window and view transfer inside ThreadLink Manager"
                onClick={onMinimizeToManager}
              >
                <ArrowMinimizeRegular />
                <span>Minimize to Manager</span>
              </button>
            )}
            {task.error && (
              <ErrorBanner message={task.error} compact />
            )}
          </div>

          <div className="tm-footer-actions">
            {task.status === "downloading" ? (
              <button
                type="button"
                className="shell-pill-secondary kv-rect-btn tm-action-btn"
                onClick={() => void onPause(task.id)}
              >
                <PauseRegular />
                <span>Pause</span>
              </button>
            ) : task.status !== "completed" ? (
              <button
                type="button"
                className="primary-btn compact-btn tm-action-btn"
                onClick={() => void onResume(task.id)}
              >
                <PlayRegular />
                <span>Resume</span>
              </button>
            ) : task.savePath && onOpenFile ? (
              <button
                type="button"
                className="primary-btn compact-btn tm-action-btn"
                onClick={() => void onOpenFile(task.savePath)}
              >
                <OpenRegular />
                <span>Open File</span>
              </button>
            ) : null}

            {task.savePath && (
              <button
                type="button"
                className="shell-pill-secondary kv-rect-btn tm-action-btn"
                onClick={() => void onOpenFolder(task.savePath)}
              >
                <FolderRegular />
                <span>Open Folder</span>
              </button>
            )}

            <button
              type="button"
              className="shell-pill-secondary tm-icon-danger-btn"
              title="Remove from list"
              aria-label="Remove from list"
              onClick={() => {
                onRemove(task.id);
                onClose();
              }}
            >
              <DeleteRegular />
            </button>

            <button
              type="button"
              className="shell-pill-secondary kv-rect-btn tm-action-btn"
              onClick={onClose}
            >
              <DismissRegular />
              <span>Close</span>
            </button>
          </div>
        </div>

        {/* Segmented Connection Progress Bar */}
        <div className="tm-comp-bar">
          {segments.map((segPct, idx) => {
            const clamped = Math.min(100, Math.max(0, segPct));
            const isHighlighted = focusedThread === "all" || focusedThread === idx;
            const hasActiveEdge =
              task.status === "downloading" && clamped > 0 && clamped < 100;
            return (
              <div
                key={idx}
                className={`tm-comp-slot ${isHighlighted ? "" : "is-dimmed"}`}
                style={{ width: `${100 / segments.length}%` }}
                title={`Connection ${idx + 1}: ${clamped}%`}
                onClick={() =>
                  setFocusedThread((prev) => (prev === idx ? "all" : idx))
                }
              >
                <div
                  className="tm-comp-fill"
                  style={{
                    width: `${clamped}%`,
                    opacity: idx % 2 === 0 ? 1 : 0.82,
                  }}
                />
                {hasActiveEdge && <div className="tm-comp-inflight" />}
              </div>
            );
          })}
        </div>

        {/* Live Connections Table (N. | Downloaded | Progress | Rate | Info) */}
        <div className="tm-conn-card">
          <table className="tm-conn-table">
            <thead>
              <tr>
                <th style={{ width: 42 }}>N.</th>
                <th style={{ width: 120 }}>Downloaded</th>
                <th style={{ width: 128 }}>Progress</th>
                <th style={{ width: 90 }}>Rate</th>
                <th>Info</th>
              </tr>
            </thead>
            <tbody>
              {connectionRows.map((row) => {
                const isSelected = focusedThread === row.num - 1;
                return (
                  <tr
                    key={row.num}
                    className={isSelected ? "is-active" : ""}
                    onClick={() =>
                      setFocusedThread((prev) =>
                        prev === row.num - 1 ? "all" : row.num - 1,
                      )
                    }
                  >
                    <td className="mono-sm">{row.num}</td>
                    <td className="mono-sm">
                      {row.sliceTotal > 0
                        ? formatBytes(row.downloadedBytes)
                        : row.num === 1
                          ? formatBytes(task.downloadedBytes)
                          : "—"}
                    </td>
                    <td>
                      <div className="tm-conn-prog-cell">
                        <div className="tm-conn-mini-bar">
                          <div
                            className="tm-conn-mini-fill"
                            style={{ width: `${row.pct}%` }}
                          />
                        </div>
                        <span className="mono-sm" style={{ width: 34, textAlign: "right" }}>
                          {row.pct}%
                        </span>
                      </div>
                    </td>
                    <td className="mono-sm">
                      {row.speedBps > 0 ? (
                        <span className="dl-speed-chip">{formatSpeed(row.speedBps)}</span>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td className="tm-conn-info">{row.info}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

interface DownloadDetailsModalProps {
  task: DownloadTask | null;
  speedHistory: number[];
  onClose: () => void;
  onMinimizeToManager?: () => void;
  onPause: (id: string) => Promise<void>;
  onResume: (id: string) => Promise<void>;
  onRemove: (id: string) => void;
  onOpenFolder: (path: string) => Promise<void>;
  onOpenFile?: (path: string) => Promise<void>;
}

export default function DownloadDetailsModal({
  task,
  speedHistory,
  onClose,
  onMinimizeToManager,
  onPause,
  onResume,
  onRemove,
  onOpenFolder,
  onOpenFile,
}: DownloadDetailsModalProps) {
  useEffect(() => {
    if (!task) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [task, onClose]);

  if (!task) return null;

  return (
    <div className="tl-modal-backdrop" onMouseDown={onClose}>
      <div
        className="tl-modal fluent-card"
        style={{ width: 700, maxWidth: "95vw" }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="tl-modal-header">
          <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
            <BrandLogo size={20} />
            <span
              style={{
                fontWeight: 500,
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {APP_CONFIG.brandName}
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

        <DownloadDetailsPanel
          task={task}
          speedHistory={speedHistory}
          onClose={onClose}
          onMinimizeToManager={onMinimizeToManager}
          onPause={onPause}
          onResume={onResume}
          onRemove={onRemove}
          onOpenFolder={onOpenFolder}
          onOpenFile={onOpenFile}
        />
      </div>
    </div>
  );
}
