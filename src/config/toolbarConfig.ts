export type RibbonButtonId =
  | "addUrl"
  | "batch"
  | "resume"
  | "stop"
  | "stopAll"
  | "delete"
  | "clearDone"
  | "options"
  | "startQueue"
  | "stopQueue"
  | "devices";

export interface ToolbarPrefs {
  size: "small" | "large";
  showLabels: boolean;
  visible: Record<RibbonButtonId, boolean>;
}

export const DEFAULT_TOOLBAR_PREFS: ToolbarPrefs = {
  size: "small",
  showLabels: true,
  visible: {
    addUrl: true,
    batch: true,
    resume: true,
    stop: true,
    stopAll: true,
    delete: true,
    clearDone: true,
    options: true,
    startQueue: true,
    stopQueue: true,
    devices: true,
  },
};

export const TOOLBAR_STORAGE_KEY = "threadlink_toolbar_prefs_v1";

export const TOOLBAR_BUTTONS: { id: RibbonButtonId; label: string }[] = [
  { id: "addUrl", label: "Add URL" },
  { id: "batch", label: "Batch" },
  { id: "resume", label: "Resume" },
  { id: "stop", label: "Stop" },
  { id: "stopAll", label: "Stop All" },
  { id: "delete", label: "Delete" },
  { id: "clearDone", label: "Clear Done" },
  { id: "options", label: "Options" },
  { id: "startQueue", label: "Start Queue" },
  { id: "stopQueue", label: "Stop Queue" },
  { id: "devices", label: "Devices" },
];

export function loadToolbarPrefs(): ToolbarPrefs {
  try {
    const raw = window.localStorage.getItem(TOOLBAR_STORAGE_KEY);
    if (!raw) return DEFAULT_TOOLBAR_PREFS;
    const parsed = JSON.parse(raw) as Partial<ToolbarPrefs>;
    return {
      size: parsed.size === "large" ? "large" : "small",
      showLabels: parsed.showLabels ?? true,
      visible: {
        ...DEFAULT_TOOLBAR_PREFS.visible,
        ...(parsed.visible ?? {}),
      },
    };
  } catch {
    return DEFAULT_TOOLBAR_PREFS;
  }
}
