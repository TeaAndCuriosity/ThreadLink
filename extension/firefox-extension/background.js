const DEFAULT_SETTINGS = {
  autoCapture: true,
  showMediaOverlay: true,
  bridgePort: 47321,
  extensions: [
    "exe", "msi", "msix", "msixbundle", "appx", "apk", "dmg", "deb", "rpm", "appimage", "pkg", "bin", "run",
    "zip", "7z", "rar", "tar", "gz", "tgz", "bz2", "xz", "zst", "iso", "img", "cab",
    "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "csv", "epub", "torrent",
    "mp4", "mkv", "webm", "mov", "avi", "flv", "wmv", "m4v", "ts",
    "mp3", "flac", "wav", "aac", "ogg", "opus", "m4a"
  ]
};

const MIME_EXT_MAP = {
  "application/x-msdownload": "exe",
  "application/vnd.microsoft.portable-executable": "exe",
  "application/x-dosexec": "exe",
  "application/x-msi": "msi",
  "application/x-msix": "msix",
  "application/vnd.android.package-archive": "apk",
  "application/x-apple-diskimage": "dmg",
  "application/vnd.debian.binary-package": "deb",
  "application/x-rpm": "rpm",
  "application/zip": "zip",
  "application/x-zip-compressed": "zip",
  "application/x-7z-compressed": "7z",
  "application/x-rar-compressed": "rar",
  "application/vnd.rar": "rar",
  "application/x-tar": "tar",
  "application/gzip": "gz",
  "application/x-gzip": "gz",
  "application/x-bzip2": "bz2",
  "application/x-xz": "xz",
  "application/zstd": "zst",
  "application/x-iso9660-image": "iso",
  "application/pdf": "pdf",
  "application/x-bittorrent": "torrent",
  "application/octet-stream": "bin"
};

const SKIP_DOWNLOAD_MIMES = new Set([
  "text/html",
  "application/xhtml+xml",
  "application/json",
  "text/plain",
  "text/css",
  "application/javascript",
  "text/javascript"
]);

const handledDownloadIds = new Set();

// Track detected direct media streams per tabId and cached format probes per URL
const tabStreams = new Map();
const formatProbeCache = new Map();
const inFlightProbes = new Map();

function normalizeProbeKey(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (u.hostname.includes("youtube.com") && u.pathname === "/watch") {
      const v = u.searchParams.get("v");
      if (v) return `https://www.youtube.com/watch?v=${v}`;
    }
    if (u.hostname === "youtu.be" && u.pathname.length > 1) {
      return `https://www.youtube.com/watch?v=${u.pathname.slice(1).split("/")[0]}`;
    }
    return rawUrl;
  } catch {
    return rawUrl;
  }
}

async function getConfig() {
  const data = await chrome.storage.local.get(DEFAULT_SETTINGS);
  const storedExts = Array.isArray(data.extensions) ? data.extensions : DEFAULT_SETTINGS.extensions;
  const mergedExts = Array.from(new Set([...storedExts, ...DEFAULT_SETTINGS.extensions]));
  return {
    autoCapture: Boolean(data.autoCapture),
    showMediaOverlay: Boolean(data.showMediaOverlay),
    bridgePort: Number(data.bridgePort) || 47321,
    extensions: mergedExts
  };
}

function getExtFromName(name) {
  if (!name) return "";
  const base = String(name).split(/[\\/]/).pop().split("?")[0].split("#")[0].trim();
  const dotIdx = base.lastIndexOf(".");
  if (dotIdx <= 0 || dotIdx === base.length - 1) return "";
  const ext = base.slice(dotIdx + 1).toLowerCase();
  return /^[a-z0-9]{1,10}$/.test(ext) ? ext : "";
}

function extractNameFromUrl(rawUrl) {
  if (!rawUrl) return "";
  try {
    const u = new URL(rawUrl);
    const dispKeys = [
      "response-content-disposition",
      "rscd",
      "content-disposition",
      "filename",
      "attname",
      "file",
      "download"
    ];
    for (const key of dispKeys) {
      for (const [k, v] of u.searchParams.entries()) {
        if (k.toLowerCase() !== key || !v) continue;
        const utf8Match = v.match(/filename\*\s*=\s*(?:UTF-8''|utf-8'')?([^;\r\n]+)/i);
        if (utf8Match?.[1]) {
          try {
            const decoded = decodeURIComponent(utf8Match[1].trim().replace(/^["']|["']$/g, ""));
            if (getExtFromName(decoded)) return decoded.split(/[\\/]/).pop();
          } catch {
            // fallback below
          }
        }
        const quotedMatch = v.match(/filename\s*=\s*"([^"]+)"/i) || v.match(/filename\s*=\s*([^;\r\n]+)/i);
        if (quotedMatch?.[1]) {
          const clean = quotedMatch[1].trim().replace(/^["']|["']$/g, "");
          if (getExtFromName(clean)) return clean.split(/[\\/]/).pop();
        }
        if (getExtFromName(v)) {
          return v.trim().split(/[\\/]/).pop();
        }
      }
    }
    const seg = decodeURIComponent(u.pathname.split("/").pop() || "");
    if (getExtFromName(seg)) return seg;
  } catch {
    const clean = String(rawUrl).split("?")[0].split("#")[0].split("/").pop() || "";
    if (getExtFromName(clean)) return clean;
  }
  return "";
}

function resolveDownloadMeta(item) {
  const itemBase = item.filename ? String(item.filename).split(/[\\/]/).pop() : "";
  const finalUrlName = extractNameFromUrl(item.finalUrl);
  const origUrlName = extractNameFromUrl(item.url);

  const resolvedFileName =
    (getExtFromName(itemBase) && itemBase) ||
    finalUrlName ||
    origUrlName ||
    itemBase ||
    "";

  const mimeClean = (item.mime || "").split(";")[0].trim().toLowerCase();
  let ext =
    getExtFromName(itemBase) ||
    getExtFromName(finalUrlName) ||
    getExtFromName(origUrlName) ||
    MIME_EXT_MAP[mimeClean] ||
    "";

  if (!ext && (mimeClean.startsWith("video/") || mimeClean.startsWith("audio/"))) {
    ext = mimeClean.split("/")[1]?.replace(/^x-/, "").toLowerCase() || "";
  }

  return { ext, fileName: resolvedFileName || undefined, mimeClean };
}

function formatSize(bytes) {
  if (!bytes || bytes <= 0) return "";
  const mb = bytes / (1024 * 1024);
  if (mb >= 1) return `${mb.toFixed(1)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

async function checkBridgeOnline(port) {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1200);
    const resp = await fetch(`http://127.0.0.1:${port}/api/health`, {
      signal: controller.signal
    });
    clearTimeout(timer);
    if (!resp.ok) return false;
    const data = await resp.json();
    return data.firefoxEnabled !== false;
  } catch {
    return false;
  }
}

async function sendToThreadLink(payload, timeoutMs = 2500) {
  const cfg = await getConfig();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(`http://127.0.0.1:${cfg.bridgePort}/api/queue`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...payload, source: "firefox-extension" }),
      signal: controller.signal
    });
    if (!resp.ok) {
      throw new Error(`Bridge returned HTTP ${resp.status}`);
    }
    return resp.json();
  } finally {
    clearTimeout(timer);
  }
}

async function updateBadge() {
  const cfg = await getConfig();
  if (!cfg.autoCapture) {
    await chrome.action.setBadgeText({ text: "X" });
    await chrome.action.setBadgeBackgroundColor({ color: "#52525b" });
    await chrome.action.setTitle({ title: "Thread Link (Disabled â€” click to enable)" });
    return;
  }
  const online = await checkBridgeOnline(cfg.bridgePort);
  if (online) {
    await chrome.action.setBadgeText({ text: "" });
    await chrome.action.setTitle({ title: "Thread Link (Active â€” click to disable)" });
  } else {
    await chrome.action.setBadgeText({ text: "!" });
    await chrome.action.setBadgeBackgroundColor({ color: "#d97706" });
    await chrome.action.setTitle({ title: "Thread Link (Desktop app offline â€” click to disable)" });
  }
}

chrome.action.onClicked.addListener(async () => {
  const cfg = await getConfig();
  const next = !cfg.autoCapture;
  await chrome.storage.local.set({ autoCapture: next, showMediaOverlay: next });
  await updateBadge();
});

function isCollectionMediaUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.toLowerCase();
    const path = u.pathname;
    if (host === "youtube.com" || host.endsWith(".youtube.com") || host === "youtu.be") {
      if (u.searchParams.has("list")) return true;
      if (/^\/(@[^/]+|channel\/[^/]+|c\/[^/]+|user\/[^/]+|playlist)/i.test(path)) return true;
    }
    if ((host === "soundcloud.com" || host.endsWith(".soundcloud.com")) && /\/sets\//i.test(path)) {
      return true;
    }
  } catch {}
  return false;
}

function setupContextMenus() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: "tl-download-link",
      title: "Download with ThreadLink",
      contexts: ["link", "image", "video", "audio"]
    });
    chrome.contextMenus.create({
      id: "tl-download-playlist-page",
      title: "Download Playlist / Channel with ThreadLink",
      contexts: ["page"],
      documentUrlPatterns: [
        "*://*.youtube.com/playlist*",
        "*://*.youtube.com/watch*list=*",
        "*://*.youtube.com/@*",
        "*://*.youtube.com/channel/*",
        "*://*.youtube.com/c/*",
        "*://*.youtube.com/user/*",
        "*://*.soundcloud.com/*/sets/*"
      ]
    });
    chrome.contextMenus.create({
      id: "tl-grab-page-links",
      title: "Send all page links to ThreadLink",
      contexts: ["page"]
    });
  });
}

async function reinjectOpenMediaTabs() {
  try {
    const tabs = await chrome.tabs.query({ url: ["http://*/*", "https://*/*"] });
    for (const tab of tabs) {
      if (!tab.id) continue;
      chrome.scripting
        .executeScript({ target: { tabId: tab.id, allFrames: true }, files: ["content.js"] })
        .catch(() => {});
    }
  } catch {
    // Ignore if scripting permission unavailable
  }
}

chrome.runtime.onInstalled.addListener(() => {
  setupContextMenus();
  void updateBadge();
  void reinjectOpenMediaTabs();
});

chrome.runtime.onStartup.addListener(() => {
  setupContextMenus();
  void updateBadge();
});

chrome.storage.onChanged.addListener(() => {
  void updateBadge();
});

chrome.tabs.onRemoved.addListener((tabId) => {
  tabStreams.delete(tabId);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === "loading" || changeInfo.url) {
    tabStreams.delete(tabId);
    const pageUrl = changeInfo.url || tab?.url;
    if (pageUrl) {
      formatProbeCache.delete(normalizeProbeKey(pageUrl));
    }
  }
});

// Passive media stream listener (captures direct video/*, audio/*, and HLS .m3u8 streams for the floating overlay)
chrome.webRequest.onHeadersReceived.addListener(
  (details) => {
    if (details.tabId < 0 || details.statusCode < 200 || details.statusCode >= 300) {
      return;
    }
    const headers = details.responseHeaders || [];
    const ctHeader = headers.find((h) => h.name.toLowerCase() === "content-type");
    const clHeader = headers.find((h) => h.name.toLowerCase() === "content-length");
    const cdHeader = headers.find((h) => h.name.toLowerCase() === "content-disposition");
    const mime = (ctHeader?.value || "").split(";")[0].trim().toLowerCase();
    const sizeBytes = Number(clHeader?.value || 0);
    const lowerUrl = details.url.toLowerCase();

    const cdNameMatch =
      cdHeader?.value?.match(/filename\*\s*=\s*(?:UTF-8''|utf-8'')?([^;\r\n]+)/i) ||
      cdHeader?.value?.match(/filename\s*=\s*"([^"]+)"/i) ||
      cdHeader?.value?.match(/filename\s*=\s*([^;\r\n]+)/i);
    let cdFileName = "";
    if (cdNameMatch?.[1]) {
      try {
        cdFileName = decodeURIComponent(cdNameMatch[1].trim().replace(/^["']|["']$/g, ""));
      } catch {
        cdFileName = cdNameMatch[1].trim().replace(/^["']|["']$/g, "");
      }
    }
    const cdExt = getExtFromName(cdFileName);

    const isHlsManifest =
      lowerUrl.includes(".m3u8") ||
      mime.includes("mpegurl") ||
      mime === "application/x-mpegurl" ||
      mime === "application/vnd.apple.mpegurl";

    const cleanPathUrl = lowerUrl.split("?")[0].split("#")[0];
    const extMatch = cleanPathUrl.match(/\.(mp3|m4a|wav|flac|ogg|opus|aac|mp4|m4v|webm)$/);
    const urlExt = extMatch ? extMatch[1] : "";
    const resolvedPathExt = urlExt || cdExt;
    const isAudioUrl = ["mp3", "m4a", "wav", "flac", "ogg", "opus", "aac"].includes(resolvedPathExt);
    const isVideoUrl = ["mp4", "m4v", "webm"].includes(resolvedPathExt);

    const isMediaMime =
      isHlsManifest ||
      mime.startsWith("video/") ||
      mime.startsWith("audio/") ||
      isAudioUrl ||
      isVideoUrl;

    if (!isMediaMime) return;
    const isAudioStream = mime.startsWith("audio/") || isAudioUrl;
    const minStreamBytes = isAudioStream ? 65536 : 262144;
    // Skip segmented chunks (e.g. googlevideo chunks / byte ranges / .ts / .m4s), keeping HLS .m3u8 manifests
    if (
      !isHlsManifest &&
      (lowerUrl.includes("googlevideo.com") ||
        lowerUrl.includes("range=") ||
        lowerUrl.includes(".m4s") ||
        lowerUrl.includes(".ts") ||
        lowerUrl.includes("/seg") ||
        (sizeBytes > 0 && sizeBytes < minStreamBytes))
    ) {
      return;
    }

    const cleanUrl = details.url;
    const mimeSub = mime.split("/")[1]?.replace(/^x-/, "").toLowerCase() || "";
    const mimeMappedExt =
      mime === "audio/mpeg" || mime === "audio/mp3"
        ? "MP3"
        : mime === "audio/mp4" || mime === "audio/m4a"
          ? "M4A"
          : mime === "audio/aac"
            ? "AAC"
            : mime === "audio/wav" || mime === "audio/wave" || mime === "audio/x-wav"
              ? "WAV"
              : mime === "audio/ogg"
                ? "OGG"
                : mime === "audio/flac"
                  ? "FLAC"
                  : mime === "audio/webm"
                    ? "WEBM"
                    : mimeSub.toUpperCase();
    const ext = isHlsManifest
      ? "HLS"
      : resolvedPathExt
        ? resolvedPathExt.toUpperCase()
        : mimeMappedExt || (isAudioStream ? "MP3" : "MP4");
    const resolvedMime = isHlsManifest
      ? "application/vnd.apple.mpegurl"
      : mime.startsWith("video/") || mime.startsWith("audio/")
        ? mime
        : isAudioUrl
          ? `audio/${resolvedPathExt === "mp3" ? "mpeg" : resolvedPathExt}`
          : "video/mp4";
    const list = (tabStreams.get(details.tabId) || []).filter((s) => s.url !== cleanUrl);
    list.push({
      url: cleanUrl,
      mime: resolvedMime,
      ext: ext === "HLS" ? "mp4" : ext.toLowerCase(),
      isHls: isHlsManifest,
      dispTitle: cdFileName ? cdFileName.replace(/\.[^.]+$/, "") : "",
      label: isHlsManifest
        ? "HLS Stream"
        : `${ext}${sizeBytes > 0 ? ` Â· ${formatSize(sizeBytes)}` : ""}`,
      sizeBytes
    });
    if (list.length > 20) list.shift();
    tabStreams.set(details.tabId, list);
  },
  { urls: ["*://*/*"], types: ["media", "xmlhttprequest", "other"] },
  ["responseHeaders"]
);

function inferHeightFromMeta(rawText) {
  const mRes = String(rawText || "").match(/RESOLUTION\s*=\s*\d+x(\d+)/i);
  if (mRes?.[1]) {
    const h = Number(mRes[1]);
    return h >= 2000 ? 2160 : h >= 1350 ? 1440 : h >= 1000 ? 1080 : h >= 680 ? 720 : h >= 440 ? 480 : h >= 320 ? 360 : 240;
  }
  const mP = String(rawText || "").match(/(?:NAME=["']?|[_/\-])(2160|1440|1080|720|480|360|240)[pP]?(?:["'_\-/.,]|$)/);
  if (mP?.[1]) return Number(mP[1]);
  const mBw = String(rawText || "").match(/BANDWIDTH\s*=\s*(\d+)/i);
  if (mBw?.[1]) {
    const bw = Number(mBw[1]);
    if (bw >= 4500000) return 1080;
    if (bw >= 2000000) return 720;
    if (bw >= 900000) return 480;
    return 360;
  }
  return 0;
}

function qualityLabelForHeight(h) {
  if (h >= 2160) return "4K Ultra HD (2160p)";
  if (h >= 1440) return "QHD (1440p)";
  if (h >= 1080) return "Full HD (1080p)";
  if (h >= 720) return "HD (720p)";
  if (h >= 480) return "SD (480p)";
  return `${h}p`;
}

function extractVariantsFromM3u8Text(text, baseUrl, pageTitle, durationSecs) {
  const lines = String(text || "").split(/\r?\n/);
  const seenHeights = new Set();
  const formats = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line.startsWith("#EXT-X-STREAM-INF:")) continue;
    let variantUrl = "";
    for (let j = i + 1; j < lines.length; j++) {
      const next = lines[j].trim();
      if (next && !next.startsWith("#")) {
        variantUrl = new URL(next, baseUrl).href;
        break;
      }
    }
    const normH = inferHeightFromMeta(line) || inferHeightFromMeta(variantUrl);
    if (!normH || seenHeights.has(normH)) continue;
    seenHeights.add(normH);
    const bwMatch = line.match(/BANDWIDTH\s*=\s*(\d+)/i);
    const bw = bwMatch?.[1] ? Number(bwMatch[1]) : 0;
    const estBytes = durationSecs > 0 && bw > 0 ? Math.round((bw / 8) * durationSecs) : 0;
    formats.push({
      label: qualityLabelForHeight(normH),
      quality: `${normH}p`,
      ext: "mp4",
      sizeBytes: estBytes,
      height: normH,
      streamUrl: variantUrl || baseUrl
    });
  }
  if (formats.length === 0) return null;
  formats.sort((a, b) => b.height - a.height);
  formats.push({
    label: "Audio Only (MP3)",
    quality: "mp3",
    ext: "mp3",
    sizeBytes: 0,
    height: 0,
    streamUrl: baseUrl
  });
  return { title: pageTitle || "Video", formats };
}

async function probeHeadSize(url) {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 2200);
    const resp = await fetch(url, { method: "HEAD", signal: ctrl.signal });
    clearTimeout(timer);
    if (!resp.ok) return 0;
    const cl = Number(resp.headers.get("content-length") || 0);
    return Number.isFinite(cl) && cl > 0 ? cl : 0;
  } catch {
    return 0;
  }
}

async function parseHlsMasterVariants(streams, pageTitle, durationSecs = 0, inlineM3u8s = []) {
  const byHeight = new Map();
  let bestAudioUrl = "";

  const mergeFormat = (fmt) => {
    if (!fmt || !fmt.height) return;
    const prev = byHeight.get(fmt.height);
    const fmtIsMp4 = fmt.ext === "mp4" && !String(fmt.streamUrl).toLowerCase().includes(".m3u8");
    const prevIsMp4 = prev && prev.ext === "mp4" && !String(prev.streamUrl).toLowerCase().includes(".m3u8");
    if (!prev || (fmtIsMp4 && !prevIsMp4) || (fmt.sizeBytes > (prev.sizeBytes || 0))) {
      byHeight.set(fmt.height, {
        ...prev,
        ...fmt,
        sizeBytes: Math.max(fmt.sizeBytes || 0, prev?.sizeBytes || 0)
      });
    }
  };

  // 1. Parse all pre-fetched inline .m3u8 manifests cleanly (never stop at the first single-resolution manifest)
  const inlineMap = new Map();
  for (const item of Array.isArray(inlineM3u8s) ? inlineM3u8s : []) {
    if (!item?.url || !item?.text) continue;
    inlineMap.set(item.url, item.text);
    if (!bestAudioUrl) bestAudioUrl = item.url;
    const parsed = extractVariantsFromM3u8Text(item.text, item.url, pageTitle, durationSecs);
    if (parsed?.formats) {
      for (const f of parsed.formats) {
        if (f.height > 0) mergeFormat(f);
      }
    }
  }

  // 2. Fetch any remaining .m3u8 manifests captured by webRequest / page hints not yet parsed
  const hlsList = [...streams]
    .filter((s) => (s.isHls || String(s.url).toLowerCase().includes(".m3u8")) && !inlineMap.has(s.url))
    .sort((a, b) => (/master|playlist|multi/i.test(a.url) ? 0 : 1) - (/master|playlist|multi/i.test(b.url) ? 0 : 1))
    .slice(0, 5);

  await Promise.all(
    hlsList.map(async (hls) => {
      try {
        const ctrl = new AbortController();
        const tmr = setTimeout(() => ctrl.abort(), 2400);
        const resp = await fetch(hls.url, { signal: ctrl.signal });
        clearTimeout(tmr);
        if (!resp.ok) return;
        const text = await resp.text();
        if (!bestAudioUrl) bestAudioUrl = hls.url;
        const parsed = extractVariantsFromM3u8Text(text, hls.url, pageTitle, durationSecs);
        if (parsed?.formats) {
          for (const f of parsed.formats) {
            if (f.height > 0) mergeFormat(f);
          }
        }
      } catch {}
    })
  );

  // 3. Merge direct .mp4 / hinted streams from page scripts, get_media endpoints, or webRequest
  const headCheckTargets = [];
  for (const s of streams) {
    const h = Number(s.qualityHint) || inferHeightFromMeta(s.url);
    if (!h) continue;
    const isMp4 = /\.(mp4|m4v)(\?|$)/i.test(s.url) || (!s.isHls && String(s.mime || "").includes("mp4"));
    mergeFormat({
      label: qualityLabelForHeight(h),
      quality: `${h}p`,
      ext: "mp4",
      sizeBytes: s.sizeBytes || 0,
      height: h,
      streamUrl: s.url
    });
    if (isMp4 && (!s.sizeBytes || s.sizeBytes === 0)) {
      headCheckTargets.push({ height: h, url: s.url });
    }
    if (!bestAudioUrl) bestAudioUrl = s.url;
  }

  if (headCheckTargets.length > 0) {
    await Promise.all(
      headCheckTargets.slice(0, 6).map(async ({ height, url }) => {
        const sz = await probeHeadSize(url);
        const cur = byHeight.get(height);
        if (sz > 0 && cur && cur.streamUrl === url) {
          cur.sizeBytes = sz;
        }
      })
    );
  }

  const formats = Array.from(byHeight.values()).sort((a, b) => b.height - a.height);
  if (formats.length === 0) return null;
  if (bestAudioUrl) {
    formats.push({
      label: "Audio Only (MP3)",
      quality: "mp3",
      ext: "mp3",
      sizeBytes: 0,
      height: 0,
      streamUrl: bestAudioUrl
    });
  }
  return { title: pageTitle || "Video", formats };
}

// Intercept browser downloads when autoCapture is enabled & Thread Link is reachable
async function handleInterceptedDownload(item, suggest) {
  const releaseSuggest = () => {
    if (!suggest) return;
    try {
      suggest();
    } catch {
      // Ignore if already called
    }
  };

  if (!item || item.byExtensionId === chrome.runtime.id || handledDownloadIds.has(item.id)) {
    releaseSuggest();
    return;
  }

  const targetUrl = item.finalUrl || item.url;
  if (
    !targetUrl ||
    (!targetUrl.startsWith("http://") && !targetUrl.startsWith("https://")) ||
    targetUrl.startsWith("http://127.0.0.1:") ||
    targetUrl.startsWith("http://localhost:")
  ) {
    releaseSuggest();
    return;
  }

  const cfg = await getConfig();
  if (!cfg.autoCapture) {
    releaseSuggest();
    return;
  }

  const { ext, fileName, mimeClean } = resolveDownloadMeta(item);
  if (SKIP_DOWNLOAD_MIMES.has(mimeClean) && (!ext || !cfg.extensions.includes(ext))) {
    releaseSuggest();
    return;
  }

  const matchesExt = Boolean(ext && cfg.extensions.includes(ext));
  const matchesBinaryMime = Boolean(MIME_EXT_MAP[mimeClean]) || mimeClean.startsWith("video/") || mimeClean.startsWith("audio/");
  if (!matchesExt && !matchesBinaryMime) {
    releaseSuggest();
    return;
  }

  handledDownloadIds.add(item.id);
  setTimeout(() => handledDownloadIds.delete(item.id), 15000);

  try {
    await chrome.downloads.pause(item.id).catch(() => {});
    const res = await sendToThreadLink(
      {
        url: targetUrl,
        fileName,
        sizeBytes: item.fileSize > 0 ? item.fileSize : undefined,
        referrer: item.referrer || undefined,
        mode: "confirm_download",
        isMedia: false
      },
      2000
    );
    if (!res || res.queued !== true) {
      throw new Error("Bridge declined or offline");
    }
    releaseSuggest();
    await chrome.downloads.cancel(item.id).catch(() => {});
    await chrome.downloads.erase({ id: item.id }).catch(() => {});
  } catch {
    void updateBadge();
    await chrome.downloads.resume(item.id).catch(() => {});
    releaseSuggest();
  }
}

if (chrome.downloads.onDeterminingFilename) {
  chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
    void handleInterceptedDownload(item, suggest);
    return true;
  });
} else if (chrome.downloads.onCreated) {
  chrome.downloads.onCreated.addListener((item) => {
    void handleInterceptedDownload(item, null);
  });
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === "tl-download-link") {
    const url = info.linkUrl || info.srcUrl;
    if (!url || (!url.startsWith("http://") && !url.startsWith("https://"))) return;
    try {
      await sendToThreadLink({
        url,
        referrer: info.pageUrl || tab?.url,
        mode: isCollectionMediaUrl(url) ? "media_index" : undefined
      });
    } catch {
      chrome.downloads.download({ url });
    }
    return;
  }

  if (info.menuItemId === "tl-download-playlist-page") {
    const pageUrl = info.pageUrl || tab?.url;
    if (!pageUrl || (!pageUrl.startsWith("http://") && !pageUrl.startsWith("https://"))) return;
    try {
      await sendToThreadLink({
        url: pageUrl,
        title: tab?.title,
        isMedia: true,
        referrer: pageUrl,
        mode: "media_index"
      });
    } catch {
      // Desktop app offline
    }
    return;
  }

  if (info.menuItemId === "tl-grab-page-links" && tab?.id) {
    try {
      const results = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: () => {
          const anchors = Array.from(document.querySelectorAll("a[href]"));
          const urls = anchors
            .map((a) => a.href)
            .filter((u) => u.startsWith("http://") || u.startsWith("https://"));
          return Array.from(new Set(urls)).slice(0, 100);
        }
      });
      const urls = results?.[0]?.result ?? [];
      if (urls.length > 0) {
        await sendToThreadLink({ urls, referrer: tab.url });
      }
    } catch {
      // Ignore restricted pages
    }
  }
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === "getMediaStreams") {
    (async () => {
      const cfg = await getConfig();
      const tabId = sender.tab?.id;
      const streams = tabId ? (tabStreams.get(tabId) || []) : [];
      sendResponse({ showMediaOverlay: cfg.autoCapture && cfg.showMediaOverlay, streams });
    })();
    return true;
  }

  if (msg?.type === "fetchMediaFormats" && msg.url) {
    (async () => {
      const tabId = sender.tab?.id;
      const netStreamsNow = tabId ? (tabStreams.get(tabId) || []) : [];
      const pageStreamsNow = Array.isArray(msg.pageStreams) ? msg.pageStreams : [];
      const totalStreamSig = netStreamsNow.length + pageStreamsNow.length;
      const cacheKey = normalizeProbeKey(msg.url);
      const cached = formatProbeCache.get(cacheKey);
      if (
        cached &&
        Date.now() - cached.at < 15 * 60 * 1000 &&
        totalStreamSig <= (cached.streamCount || 0) &&
        !(msg.force && !/(?:youtube\.com|youtu\.be)/i.test(cacheKey))
      ) {
        sendResponse({ ok: true, data: cached.data });
        return;
      }
      try {
        let promise = inFlightProbes.get(cacheKey);
        if (!promise) {
          promise = (async () => {
            const cfg = await getConfig();
            const mergedMap = new Map();
            for (const s of [...netStreamsNow, ...pageStreamsNow]) {
              if (s?.url && !mergedMap.has(s.url)) mergedMap.set(s.url, s);
            }
            const mergedStreams = Array.from(mergedMap.values());
            const isYt = /(?:youtube\.com|youtu\.be)/i.test(cacheKey);
            const durationSecs = Number(msg.duration) || 0;
            const inlineM3u8s = Array.isArray(msg.inlineM3u8s) ? msg.inlineM3u8s : [];

            if (!isYt && (mergedStreams.length > 0 || inlineM3u8s.length > 0)) {
              const parsed = await parseHlsMasterVariants(
                mergedStreams,
                msg.title,
                durationSecs,
                inlineM3u8s
              );
              if (parsed && parsed.formats?.length > 0) {
                formatProbeCache.set(cacheKey, {
                  at: Date.now(),
                  data: parsed,
                  streamCount: totalStreamSig
                });
                return parsed;
              }
            }

            try {
              const resp = await fetch(`http://127.0.0.1:${cfg.bridgePort}/api/media-formats`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ url: cacheKey })
              });
              if (resp.ok) {
                const data = await resp.json();
                if (data && Array.isArray(data.formats) && data.formats.length > 0) {
                  formatProbeCache.set(cacheKey, {
                    at: Date.now(),
                    data,
                    streamCount: totalStreamSig
                  });
                  return data;
                }
              }
            } catch {
              // Desktop bridge probe failed or offline; continue to browser HLS fallback
            }

            if (mergedStreams.length > 0 || inlineM3u8s.length > 0) {
              const parsed = await parseHlsMasterVariants(
                mergedStreams,
                msg.title,
                durationSecs,
                inlineM3u8s
              );
              if (parsed && parsed.formats?.length > 0) {
                formatProbeCache.set(cacheKey, {
                  at: Date.now(),
                  data: parsed,
                  streamCount: totalStreamSig
                });
                return parsed;
              }
            }
            return null;
          })().finally(() => {
            inFlightProbes.delete(cacheKey);
          });
          inFlightProbes.set(cacheKey, promise);
        }
        const data = await promise;
        if (data) {
          sendResponse({ ok: true, data });
        } else {
          sendResponse({ ok: false });
        }
      } catch {
        sendResponse({ ok: false });
      }
    })();
    return true;
  }

  if (msg?.type === "openMediaIndexFromOverlay" && msg.url) {
    (async () => {
      try {
        await sendToThreadLink({
          url: msg.url,
          title: msg.title || undefined,
          isMedia: true,
          referrer: sender.tab?.url,
          mode: "media_index"
        });
        sendResponse({ ok: true });
      } catch {
        sendResponse({ ok: false, error: "Open ThreadLink desktop app first" });
      }
    })();
    return true;
  }

  if (msg?.type === "confirmDownloadFromOverlay" && msg.url) {
    (async () => {
      try {
        await sendToThreadLink({
          url: msg.url,
          fileName: msg.fileName || undefined,
          title: msg.title || undefined,
          quality: msg.quality || undefined,
          sizeBytes: msg.sizeBytes || undefined,
          isMedia: Boolean(msg.isMedia),
          referrer: sender.tab?.url,
          mode: "confirm_download"
        });
        sendResponse({ ok: true });
      } catch {
        sendResponse({ ok: false, error: "Open ThreadLink desktop app first" });
      }
    })();
    return true;
  }
});
