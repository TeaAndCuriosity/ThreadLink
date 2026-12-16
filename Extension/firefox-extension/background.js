const DEFAULT_SETTINGS = {
  autoCapture: true,
  showMediaOverlay: true,
  bridgePort: 47321,
  extensions: [
    "exe", "msi", "msix", "dmg", "deb", "rpm", "appimage",
    "zip", "7z", "rar", "tar", "gz", "xz", "iso",
    "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx",
    "mp4", "mkv", "webm", "mov", "avi",
    "mp3", "flac", "wav", "aac", "ogg", "m4a"
  ]
};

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
  return {
    autoCapture: Boolean(data.autoCapture),
    showMediaOverlay: Boolean(data.showMediaOverlay),
    bridgePort: Number(data.bridgePort) || 47321,
    extensions: Array.isArray(data.extensions) ? data.extensions : DEFAULT_SETTINGS.extensions
  };
}

function getFileExtension(url, filename) {
  const source = (filename || url || "").split("?")[0].split("#")[0];
  const lastSegment = source.split("/").pop() || "";
  const dotIdx = lastSegment.lastIndexOf(".");
  if (dotIdx < 0) return "";
  return lastSegment.slice(dotIdx + 1).toLowerCase();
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

async function sendToThreadLink(payload) {
  const cfg = await getConfig();
  const resp = await fetch(`http://127.0.0.1:${cfg.bridgePort}/api/queue`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...payload, source: "firefox-extension" })
  });
  if (!resp.ok) {
    throw new Error(`Bridge returned HTTP ${resp.status}`);
  }
  return resp.json();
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
  const targetUrl = item.finalUrl || item.url;
  if (!targetUrl || (!targetUrl.startsWith("http://") && !targetUrl.startsWith("https://"))) {
    if (suggest) suggest();
    return;
  }

  const cfg = await getConfig();
  if (!cfg.autoCapture) {
    if (suggest) suggest();
    return;
  }

  const ext = getFileExtension(targetUrl, item.filename);
  if (!ext || !cfg.extensions.includes(ext)) {
    if (suggest) suggest();
    return;
  }

  const online = await checkBridgeOnline(cfg.bridgePort);
  if (!online) {
    if (suggest) suggest();
    void updateBadge();
    return;
  }

  try {
    await sendToThreadLink({
      url: targetUrl,
      fileName: item.filename || undefined,
      sizeBytes: item.fileSize > 0 ? item.fileSize : undefined,
      referrer: item.referrer || undefined,
      mode: "confirm_download",
      isMedia: false
    });
    await chrome.downloads.cancel(item.id);
    await chrome.downloads.erase({ id: item.id });
  } catch {
    if (suggest) suggest();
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
