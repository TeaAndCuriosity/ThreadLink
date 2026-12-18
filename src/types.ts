export type ThemePreference = "dark" | "light" | "system";
export type CornerStyle = "rounded" | "sharp";
export type AccentColor =
  | "blue"
  | "orange"
  | "red"
  | "emerald"
  | "slate"
  | "violet";

export type MainNavView =
  | "all"
  | "active"
  | "queued"
  | "completed"
  | "batch"
  | "media"
  | "devices"
  | "plugins"
  | "settings";

export type NavIconId =
  | "all"
  | "active"
  | "queued"
  | "completed"
  | "batch"
  | "media"
  | "devices";

export interface NavItemMeta {
  id: MainNavView;
  label: string;
  subtitle: string;
  icon: NavIconId;
  keywords: string;
}

export interface AppSettings {
  theme: ThemePreference;
  cornerStyle: CornerStyle;
  accentColor: AccentColor;
  alwaysOnTop: boolean;
  sidebarDefaultCollapsed: boolean;
  fontFamily: string;
  iconPack: string;
  autoCheckUpdates?: boolean;
  betaUpdates?: boolean;
  clipboardPlaylistMonitor?: boolean;
}

export interface IconPackManifest {
  id: string;
  name: string;
  version: string;
  author: string;
  description: string;
  icons: Record<string, string>;
}

export interface IconPackListResponse {
  packsDir: string;
  packs: IconPackManifest[];
}

export interface DownloadEngineConfig {
  downloadDir: string;
  threadsPerFile: number;
  maxConcurrentDownloads: number;
  speedLimitKbps: number;
  organizeByCategory: boolean;
  autoVerifyChecksum: boolean;
  autoExtractArchives: boolean;
  skipExistingFiles: boolean;
  compactMode: boolean;
  showAnimations: boolean;
  bridgePort: number;
  mediaEngineMode?: "native" | "ytdlp";
}

export type CategoryIconId =
  | "bolt"
  | "archive"
  | "document"
  | "video"
  | "photo"
  | "audio"
  | "folder";

export interface CategoryDef {
  id: string;
  label: string;
  icon: CategoryIconId;
  extensions: string[];
  saveDir?: string;
}

export type FileCategory = string;

export type CategoryFilter = string;
export type OnCompleteAction = "none" | "open_folder" | "sleep";

export type DownloadStatus =
  | "queued"
  | "downloading"
  | "paused"
  | "completed"
  | "failed";

export interface DownloadTask {
  id: string;
  url: string;
  fileName: string;
  category: FileCategory;
  mimeType: string;
  totalBytes: number;
  downloadedBytes: number;
  speedBps: number;
  status: DownloadStatus;
  threads: number;
  supportsRanges: boolean;
  savePath: string;
  segmentProgress: number[];
  addedAt: string;
  mediaQuality?: string;
  referrer?: string;
  error?: string;
}

export interface UrlProbeResult {
  url: string;
  fileName: string;
  totalBytes: number;
  supportsRanges: boolean;
  mimeType: string;
  category: FileCategory;
}

export interface DownloadProgressEvent {
  taskId: string;
  downloadedBytes: number;
  totalBytes: number;
  speedBps: number;
  status: DownloadStatus;
  savePath: string;
  segmentProgress: number[];
  error?: string;
}

export interface MediaToolsStatus {
  ytdlpAvailable: boolean;
  ytdlpPath: string;
  ffmpegAvailable: boolean;
  ffmpegPath: string;
}

export interface MediaEntry {
  id: string;
  index: number;
  title: string;
  url: string;
  durationSecs: number;
  thumbnail: string;
}

export interface MediaIndexResult {
  kind: "video" | "playlist";
  title: string;
  uploader: string;
  sourceUrl: string;
  availableHeights: number[];
  entries: MediaEntry[];
}


export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  author: string;
  description: string;
  kind: "resolver" | "metadata" | "post_process" | string;
  domains: string[];
  entry: string;
  source?: string;
  enabled: boolean;
}

export interface PluginListResponse {
  pluginsDir: string;
  plugins: PluginManifest[];
}

export interface PluginIndexResult {
  sourceLabel: string;
  plugins: PluginManifest[];
}

export interface AppRuntimeInfo {
  version: string;
  releaseChannel: string;
  isPortable: boolean;
  isStore: boolean;
  edition: string;
  exeDir: string;
  dataDir: string;
  osLabel: string;
  isLegacyWindows: boolean;
  repoUrl: string;
  storeUrl: string;
}

export interface UpdateCheckResult {
  currentVersion: string;
  updateAvailable: boolean;
  latestVersion: StringOrEmpty;
  releaseName: string;
  tagName: string;
  isPrerelease: boolean;
  publishedAt: string;
  releaseNotes: string;
  htmlUrl: string;
  assetName?: string | null;
  assetSize: number;
  downloadUrl?: string | null;
  edition: string;
  isStore: boolean;
  storeUrl: string;
  requiresReinstall?: boolean;
  extensionUpdated?: boolean;
}

export interface PostUpdateNotice {
  previousVersion: string;
  version: string;
  releaseName: string;
  releaseNotes: string;
  extensionUpdated: boolean;
  requiresReinstall: boolean;
}

type StringOrEmpty = string;

export interface UpdateProgressPayload {
  stage: "downloading" | "extracting" | "verifying" | "applying" | string;
  downloadedBytes: number;
  totalBytes: number;
  message: string;
}
