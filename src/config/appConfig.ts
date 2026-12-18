import type { CategoryDef, DownloadEngineConfig, NavItemMeta } from "../types";

export const APP_CONFIG = {
  brandName: "Thread Link",
  version: "0.1.0-beta.5",
  versionLabel: "0.1.0-beta.5",
  tagline: "Smart Multi-Threaded Download Manager — Windows & Browser Extensions",
  githubRepoUrl: "https://github.com/TeaAndCuriosity/ThreadLink",
  msStoreUrl: "https://apps.microsoft.com/detail/9PFF8G3PQ4C0",
  defaultDownloadDir: "~/Downloads/ThreadLink",
  searchPlaceholder: "Search downloads, URLs, or file types...",
} as const;

export const DEFAULT_ENGINE_CONFIG: DownloadEngineConfig = {
  downloadDir: "~/Downloads/ThreadLink",
  threadsPerFile: 8,
  maxConcurrentDownloads: 3,
  speedLimitKbps: 0,
  organizeByCategory: true,
  autoVerifyChecksum: true,
  autoExtractArchives: false,
  skipExistingFiles: false,
  compactMode: false,
  showAnimations: true,
  bridgePort: 47321,
  mediaEngineMode: "native",
};

export const NAV_ITEMS: NavItemMeta[] = [
  {
    id: "all",
    label: "All Downloads",
    subtitle: "View all active, queued, paused, and completed downloads.",
    icon: "all",
    keywords: "all downloads files urls history",
  },
  {
    id: "active",
    label: "Active",
    subtitle: "Live multi-threaded transfers and per-segment progress.",
    icon: "active",
    keywords: "active downloading speed threads segments",
  },
  {
    id: "queued",
    label: "Queued",
    subtitle: "Scheduled and waiting downloads in your queue.",
    icon: "queued",
    keywords: "queued waiting scheduled paused",
  },
  {
    id: "completed",
    label: "Completed",
    subtitle: "Finished downloads ready to open or verify.",
    icon: "completed",
    keywords: "completed finished folder open",
  },
  {
    id: "batch",
    label: "Batch Grabber",
    subtitle: "Queue URL lists or expand number patterns like [01-20].",
    icon: "batch",
    keywords: "batch grabber pattern urls bulk import",
  },
  {
    id: "devices",
    label: "Connected Devices",
    subtitle: "Link Chrome Extension and Android companion app.",
    icon: "devices",
    keywords: "devices chrome extension android remote bridge sync",
  },
];

export const DEFAULT_CATEGORIES: CategoryDef[] = [
  {
    id: "programs",
    label: "Programs",
    icon: "bolt",
    extensions: [
      "exe", "msi", "msix", "msixbundle", "appx", "appxbundle", "msp", "msu",
      "dmg", "pkg", "app", "deb", "rpm", "appimage", "snap", "flatpak",
      "apk", "xapk", "apks", "ipa", "bat", "cmd", "ps1", "vbs", "sh", "run",
      "bin", "jar", "com", "scr", "sys", "dll", "inf", "reg", "vsix", "crx", "xpi",
    ],
  },
  {
    id: "archive",
    label: "Archive",
    icon: "archive",
    extensions: [
      "zip", "7z", "rar", "tar", "gz", "tgz", "bz2", "tbz2", "xz", "txz",
      "zst", "lz", "lz4", "lzma", "cab", "arj", "lzh", "lha", "ace", "z",
      "iso", "img", "nrg", "mdf", "cue", "vhd", "vhdx", "vmdk", "wim", "esd",
      "swm", "cpio", "xar", "sit", "sitx", "egg", "alz",
    ],
  },
  {
    id: "documents",
    label: "Documents",
    icon: "document",
    extensions: [
      "pdf", "doc", "docx", "docm", "dot", "dotx", "rtf", "odt", "ott", "wps", "pages",
      "xls", "xlsx", "xlsm", "xlsb", "ods", "numbers", "csv", "tsv",
      "ppt", "pptx", "pptm", "pps", "ppsx", "odp", "key",
      "txt", "md", "markdown", "log", "tex", "epub", "mobi", "azw", "azw3", "fb2", "djvu",
      "cbr", "cbz", "chm", "xps", "oxps", "json", "xml", "yaml", "yml", "ini", "cfg", "toml",
      "sql", "html", "htm", "mhtml", "srt", "vtt", "ass", "sub", "ics", "vcf",
    ],
  },
  {
    id: "videos",
    label: "Videos",
    icon: "video",
    extensions: [
      "mp4", "m4v", "mkv", "webm", "mov", "avi", "wmv", "flv", "f4v",
      "mpg", "mpeg", "m2v", "m2ts", "mts", "ts", "vob", "ogv", "3gp", "3g2",
      "asf", "rm", "rmvb", "divx", "xvid", "mxf", "dv", "hevc", "h264", "h265",
      "av1", "y4m", "nut", "wtv", "dvr-ms",
    ],
  },
  {
    id: "pictures",
    label: "Pictures",
    icon: "photo",
    extensions: [
      "png", "jpg", "jpeg", "jpe", "jfif", "webp", "gif", "svg", "svgz",
      "bmp", "dib", "ico", "icns", "cur", "tif", "tiff", "heic", "heif", "avif", "jxl",
      "psd", "psb", "ai", "eps", "cdr", "xcf",
      "raw", "cr2", "cr3", "nef", "arw", "dng", "orf", "rw2", "pef", "raf", "srw",
      "hdr", "exr", "tga", "dds", "pcx", "ppm", "pgm", "pbm", "qoi",
    ],
  },
  {
    id: "rhythm",
    label: "Rhythm",
    icon: "audio",
    extensions: [
      "mp3", "flac", "wav", "wave", "aac", "m4a", "m4b", "m4r", "ogg", "oga", "opus",
      "wma", "aiff", "aif", "aifc", "alac", "ape", "wv", "mpc", "ac3", "dts", "eac3",
      "amr", "awb", "mid", "midi", "kar", "mod", "xm", "it", "s3m", "dsf", "dff",
      "ra", "ram", "spx", "caf", "au", "snd", "mka", "m3u", "m3u8", "pls",
    ],
  },
];

export const CATEGORY_FILTERS: { id: string; label: string }[] = [
  { id: "all", label: "All Types" },
  ...DEFAULT_CATEGORIES.map((c) => ({ id: c.id, label: c.label })),
  { id: "other", label: "Other" },
];
