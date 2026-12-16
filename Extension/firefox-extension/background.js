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
    await chrome.action.setTitle({ title: "Thread Link (Disabled — click to enable)" });
    return;
  }
  const online = await checkBridgeOnline(cfg.bridgePort);
  if (online) {
    await chrome.action.setBadgeText({ text: "" });
    await chrome.action.setTitle({ title: "Thread Link (Active — click to disable)" });
  } else {
    await chrome.action.setBadgeText({ text: "!" });
    await chrome.action.setBadgeBackgroundColor({ color: "#d97706" });
    await chrome.action.setTitle({ title: "Thread Link (Desktop app offline — click to disable)" });
  }
}

chrome.action.onClicked.addListener(async () => {
  const cfg = await getConfig();
  const next = !cfg.autoCapture;
  await chrome.storage.local.set({ autoCapture: next, showMediaOverlay: next });
  await updateBadge();
});

function setupContextMenus() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: "tl-download-link",
      title: "Download with ThreadLink",
      contexts: ["link", "image", "video", "audio"]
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
        .executeScript({ target: { tabId: tab.id }, files: ["content.js"] })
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

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.url) {
    tabStreams.delete(tabId);
  }
});

// Passive media stream listener (captures direct video/* and audio/* streams for the floating overlay)
chrome.webRequest.onHeadersReceived.addListener(
  (details) => {
    if (details.tabId < 0 || details.statusCode < 200 || details.statusCode >= 300) {
      return;
    }
    const headers = details.responseHeaders || [];
    const ctHeader = headers.find((h) => h.name.toLowerCase() === "content-type");
    const clHeader = headers.find((h) => h.name.toLowerCase() === "content-length");
    const mime = (ctHeader?.value || "").split(";")[0].trim().toLowerCase();
    const sizeBytes = Number(clHeader?.value || 0);

    const isMediaMime =
      mime.startsWith("video/") ||
      mime.startsWith("audio/");

    if (!isMediaMime) return;
    // Skip segmented DASH/HLS chunks (e.g. googlevideo chunks / byte ranges) to prevent broken 1-2 MB partial downloads
    const lowerUrl = details.url.toLowerCase();
    if (
      lowerUrl.includes("googlevideo.com") ||
      lowerUrl.includes("range=") ||
      lowerUrl.includes(".m4s") ||
      lowerUrl.includes("/seg") ||
      (sizeBytes > 0 && sizeBytes < 262144)
    ) {
      return;
    }

    const cleanUrl = details.url;
    const ext = mime.split("/")[1]?.replace("x-", "").toUpperCase() || "MEDIA";
    const list = tabStreams.get(details.tabId) || [];
    if (!list.some((s) => s.url === cleanUrl)) {
      list.push({
        url: cleanUrl,
        mime,
        label: `${ext}${sizeBytes > 0 ? ` · ${formatSize(sizeBytes)}` : ""}`,
        sizeBytes
      });
      if (list.length > 20) list.shift();
      tabStreams.set(details.tabId, list);
    }
  },
  { urls: ["*://*/*"], types: ["media", "xmlhttprequest", "other"] },
  ["responseHeaders"]
);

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
        referrer: info.pageUrl || tab?.url
      });
    } catch {
      chrome.downloads.download({ url });
    }
    return;
  }

  if (info.menuItemId === "tl-index-media") {
    const url = info.linkUrl || info.pageUrl || tab?.url;
    if (!url || (!url.startsWith("http://") && !url.startsWith("https://"))) return;
    try {
      await sendToThreadLink({ url, mode: "media_index" });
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
  if (msg?.type === "checkStatus") {
    (async () => {
      const cfg = await getConfig();
      const online = await checkBridgeOnline(cfg.bridgePort);
      await updateBadge();
      sendResponse({ online, cfg });
    })();
    return true;
  }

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
      const cacheKey = normalizeProbeKey(msg.url);
      const cached = formatProbeCache.get(cacheKey);
      if (cached && Date.now() - cached.at < 15 * 60 * 1000) {
        sendResponse({ ok: true, data: cached.data });
        return;
      }
      try {
        let promise = inFlightProbes.get(cacheKey);
        if (!promise) {
          promise = (async () => {
            const cfg = await getConfig();
            const resp = await fetch(`http://127.0.0.1:${cfg.bridgePort}/api/media-formats`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ url: cacheKey })
            });
            if (!resp.ok) return null;
            const data = await resp.json();
            if (data && Array.isArray(data.formats) && data.formats.length > 0) {
              formatProbeCache.set(cacheKey, { at: Date.now(), data });
              return data;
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
      } catch (err) {
        sendResponse({ ok: false, error: "Open ThreadLink desktop app first" });
      }
    })();
    return true;
  }

  if (msg?.type === "queueUrlFromOverlay" && msg.url) {
    (async () => {
      try {
        await sendToThreadLink({
          url: msg.url,
          fileName: msg.fileName || undefined,
          referrer: sender.tab?.url
        });
        sendResponse({ ok: true });
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
    })();
    return true;
  }

  if (msg?.type === "indexActiveTabMedia") {
    (async () => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab?.url || (!tab.url.startsWith("http://") && !tab.url.startsWith("https://"))) {
        sendResponse({ ok: false, error: "No valid page URL" });
        return;
      }
      try {
        await sendToThreadLink({ url: tab.url, mode: "media_index" });
        sendResponse({ ok: true });
      } catch (err) {
        sendResponse({ ok: false, error: "Open Thread Link desktop app first" });
      }
    })();
    return true;
  }

  if (msg?.type === "grabActiveTabLinks") {
    (async () => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id) {
        sendResponse({ ok: false, error: "No active tab" });
        return;
      }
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
        if (urls.length === 0) {
          sendResponse({ ok: false, error: "No HTTP/HTTPS links found on this page" });
          return;
        }
        await sendToThreadLink({ urls, referrer: tab.url });
        sendResponse({ ok: true, count: urls.length });
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
    })();
    return true;
  }
});
