import type { CategoryDef, FileCategory } from "../types";

const EMOJI_STRIP_REGEX =
  /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2300}-\u{23FF}\u{2B00}-\u{2BFF}\u{FE00}-\u{FE0F}\u{200B}-\u{200F}\u{20E3}\u{FEFF}]/gu;

/** Strips emoji & invisible variation codepoints without modifying path separators */
export function stripEmojis(input: string): string {
  if (!input) return "";
  return input.replace(EMOJI_STRIP_REGEX, "").replace(/ {2,}/g, " ").trim();
}

/** Removes emojis & extra whitespace from download titles/filenames while preserving extensions */
export function cleanDownloadName(input: string, maxStemChars = 90): string {
  if (!input) return "";
  const stripped = input
    .replace(EMOJI_STRIP_REGEX, "")
    .replace(/\s+/g, " ")
    .trim();

  const lastDot = stripped.lastIndexOf(".");
  if (
    lastDot > 0 &&
    lastDot >= stripped.length - 8 &&
    /^[a-zA-Z0-9]+$/.test(stripped.slice(lastDot + 1))
  ) {
    let stem = stripped.slice(0, lastDot).trim();
    const ext = stripped.slice(lastDot + 1);
    if (maxStemChars > 0 && stem.length > maxStemChars) {
      stem = stem.slice(0, maxStemChars).trim();
    }
    return `${stem || "download"}.${ext}`;
  }

  if (maxStemChars > 0 && stripped.length > maxStemChars) {
    return stripped.slice(0, maxStemChars).trim();
  }
  return stripped || "download";
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const idx = Math.min(
    units.length - 1,
    Math.floor(Math.log(bytes) / Math.log(1024)),
  );
  const val = bytes / Math.pow(1024, idx);
  return `${val >= 100 || idx === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}

export type SpeedUnit = "MB/s" | "Mbps";
const SPEED_UNIT_KEY = "threadlink_speed_unit_v1";
let cachedSpeedUnit: SpeedUnit | null = null;

export function getSpeedUnit(): SpeedUnit {
  if (cachedSpeedUnit) return cachedSpeedUnit;
  try {
    const raw = window.localStorage.getItem(SPEED_UNIT_KEY);
    if (raw === "Mbps" || raw === "MB/s") {
      cachedSpeedUnit = raw;
      return raw;
    }
  } catch {
    // Ignore
  }
  cachedSpeedUnit = "MB/s";
  return "MB/s";
}

export function setStoredSpeedUnit(unit: SpeedUnit): void {
  cachedSpeedUnit = unit;
  try {
    window.localStorage.setItem(SPEED_UNIT_KEY, unit);
  } catch {
    // Ignore
  }
}

export function formatSpeed(bytesPerSec: number, unitOverride?: SpeedUnit): string {
  const unit = unitOverride ?? getSpeedUnit();
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) {
    return unit === "Mbps" ? "0 Mbps" : "0 MB/s";
  }
  if (unit === "Mbps") {
    const bitsPerSec = bytesPerSec * 8;
    const mbps = bitsPerSec / 1_000_000;
    if (mbps >= 1) return `${mbps.toFixed(1)} Mbps`;
    const kbps = bitsPerSec / 1_000;
    return `${kbps.toFixed(0)} Kbps`;
  }
  const mbs = bytesPerSec / (1024 * 1024);
  if (mbs >= 1) return `${mbs.toFixed(1)} MB/s`;
  const kbs = bytesPerSec / 1024;
  return `${kbs.toFixed(0)} KB/s`;
}

export function formatEta(remainingBytes: number, bytesPerSec: number): string {
  if (bytesPerSec <= 0 || remainingBytes <= 0) return "—";
  const sec = Math.ceil(remainingBytes / bytesPerSec);
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  if (min < 60) return `${min}m ${rem}s`;
  const hr = Math.floor(min / 60);
  return `${hr}h ${min % 60}m`;
}

export function getCategoryLabel(
  cat: FileCategory,
  categories?: CategoryDef[],
): string {
  const found = categories?.find((c) => c.id === cat);
  if (found) return found.label;
  switch (cat) {
    case "programs":
      return "Programs";
    case "archive":
      return "Archive";
    case "documents":
      return "Documents";
    case "videos":
      return "Videos";
    case "pictures":
      return "Pictures";
    case "rhythm":
      return "Rhythm";
    case "other":
      return "Other";
    default:
      return cat ? cat.charAt(0).toUpperCase() + cat.slice(1) : "Other";
  }
}
