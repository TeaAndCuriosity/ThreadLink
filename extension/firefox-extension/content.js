(() => {
  if (typeof window.__threadLinkTeardown === "function") {
    try {
      window.__threadLinkTeardown();
    } catch {}
  }
  const staleHost = document.getElementById("thread-link-media-overlay-host");
  if (staleHost) staleHost.remove();
  window.__threadLinkOverlayInit = true;

  const OVERLAY_ID = "thread-link-media-overlay-host";
  const EMOJI_RE =
    /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2300}-\u{23FF}\u{2B00}-\u{2BFF}\u{FE00}-\u{FE0F}\u{200B}-\u{200F}\u{20E3}\u{FEFF}]/gu;

  let currentMedia = null;
  let currentKind = "video";
  let floatingAudioAnchor = false;
  let floatingCollectionCtx = null;
  let hostEl = null;
  let shadow = null;
  let menuOpen = false;
  let dismissedForUrl = null;
  let cachedNetStreams = [];
  let feedbackTimer = null;
  let probedForUrl = null;
  let probedData = null;
  let probingNow = false;
  let probeFailedForUrl = null;
  let probedHlsCount = 0;
  let contextDead = false;
  let observer = null;
  let scanTimer = null;

  function isContextValid() {
    if (contextDead) return false;
    try {
      return typeof chrome !== "undefined" && Boolean(chrome.runtime?.id);
    } catch {
      return false;
    }
  }

  function teardownDeadContext() {
    if (contextDead) return;
    contextDead = true;
    window.__threadLinkOverlayInit = false;
    try {
      if (observer) observer.disconnect();
    } catch {}
    if (scanTimer) {
      clearTimeout(scanTimer);
      scanTimer = null;
    }
    if (feedbackTimer) {
      clearTimeout(feedbackTimer);
      feedbackTimer = null;
    }
    window.removeEventListener("scroll", onViewportChange);
    window.removeEventListener("resize", onViewportChange);
    window.removeEventListener("yt-navigate-finish", onYtNavigate);
    document.removeEventListener("play", onMediaActivity, true);
    document.removeEventListener("loadedmetadata", onMediaActivity, true);
    document.removeEventListener("emptied", onMediaActivity, true);
    if (hostEl) {
      hostEl.remove();
      hostEl = null;
      shadow = null;
    }
  }
  window.__threadLinkTeardown = teardownDeadContext;

  function safeSendMessage(payload, callback) {
    if (!isContextValid()) {
      teardownDeadContext();
      return false;
    }
    try {
      chrome.runtime.sendMessage(payload, (resp) => {
        if (!isContextValid()) {
          teardownDeadContext();
          return;
        }
        let lastErr = null;
        try {
          lastErr = chrome.runtime.lastError;
        } catch {
          teardownDeadContext();
          return;
        }
        if (callback) callback(resp, lastErr);
      });
      return true;
    } catch {
      teardownDeadContext();
      return false;
    }
  }

  function formatSizeShort(bytes) {
    if (!bytes || bytes <= 0) return "";
    const mb = bytes / (1024 * 1024);
    if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
    if (mb >= 1) return `${mb.toFixed(1)} MB`;
    return `${Math.round(bytes / 1024)} KB`;
  }

  async function collectPageStreamHints(allowRemoteConfig = true) {
    const out = [];
    const seen = new Set();
    const pushHint = (raw, qualityHint = 0) => {
      if (!raw || typeof raw !== "string") return;
      const clean = raw.replace(/\\\//g, "/").replace(/\\u0026/gi, "&").trim();
      if (!clean.startsWith("http://") && !clean.startsWith("https://")) return;
      const lower = clean.toLowerCase();
      if (
        lower.includes("googlevideo.com") ||
        lower.includes("/seg") ||
        lower.includes(".ts?") ||
        lower.endsWith(".ts") ||
        lower.includes(".m4s") ||
        lower.includes(".jpg") ||
        lower.includes(".webp") ||
        lower.includes(".gif") ||
        lower.includes("preview")
      ) {
        return;
      }
      const isHls = lower.includes(".m3u8");
      const isDirectVideo = /\.(mp4|m4v|webm)(\?|$)/i.test(clean);
      const isDirectAudio = /\.(mp3|m4a|wav|flac|ogg|opus|aac)(\?|$)/i.test(clean);
      if (!isHls && !isDirectVideo && !isDirectAudio) return;
      if (seen.has(clean)) return;
      seen.add(clean);
      out.push({
        url: clean,
        isHls,
        isAudio: isDirectAudio,
        mime: isHls
          ? "application/vnd.apple.mpegurl"
          : isDirectAudio
            ? "audio/mpeg"
            : "video/mp4",
        sizeBytes: 0,
        qualityHint: Number(qualityHint) || 0
      });
    };

    try {
      for (const entry of performance.getEntriesByType("resource")) {
        if (entry?.name) pushHint(entry.name);
      }
    } catch {}

    if (currentMedia && currentMedia !== document.documentElement) {
      pushHint(currentMedia.currentSrc || currentMedia.src);
      for (const s of currentMedia.querySelectorAll("source[src]")) {
        pushHint(s.src);
      }
    }
    for (const a of document.querySelectorAll("audio")) {
      pushHint(a.currentSrc || a.src);
      for (const s of a.querySelectorAll("source[src]")) {
        pushHint(s.src);
      }
    }

    const remoteConfigUrls = [];
    try {
      const urlRe = /https?:\\?\/\\?\/[^"'\s<>\\]+\.(?:m3u8|mp4)(?:\?[^"'\s<>\\]*)?/gi;
      const jsonDefRe = /"videoUrl"\s*:\s*"([^"]+)"/gi;
      const remoteApiRe = /https?:\\?\/\\?\/[^"'\s<>\\]+\/video\/get_media[^"'\s<>\\]*/gi;
      for (const sc of document.querySelectorAll("script:not([src])")) {
        const txt = sc.textContent || "";
        if (!txt || txt.length > 520000) continue;
        if (txt.includes(".m3u8") || txt.includes(".mp4")) {
          const matches = txt.match(urlRe);
          if (matches) {
            for (const m of matches.slice(0, 48)) pushHint(m);
          }
        }
        if (txt.includes("videoUrl")) {
          let m;
          while ((m = jsonDefRe.exec(txt)) !== null) {
            const u = m[1].replace(/\\\//g, "/").replace(/\\u0026/gi, "&").trim();
            pushHint(u);
          }
        }
        if (allowRemoteConfig && txt.includes("get_media")) {
          const apis = txt.match(remoteApiRe);
          if (apis) {
            for (const a of apis) {
              const cleanApi = a.replace(/\\\//g, "/").replace(/\\u0026/gi, "&").trim();
              if (!remoteConfigUrls.includes(cleanApi)) remoteConfigUrls.push(cleanApi);
            }
          }
        }
      }
    } catch {}

    // Fetch same-origin media JSON definitions (e.g., player get_media endpoints returning all 1080p/720p/480p/240p MP4 links)
    if (allowRemoteConfig && remoteConfigUrls.length > 0) {
      await Promise.all(
        remoteConfigUrls.slice(0, 2).map(async (apiUrl) => {
          try {
            const ctrl = new AbortController();
            const tmr = setTimeout(() => ctrl.abort(), 2200);
            const resp = await fetch(apiUrl, { signal: ctrl.signal, credentials: "include" });
            clearTimeout(tmr);
            if (!resp.ok) return;
            const data = await resp.json();
            if (Array.isArray(data)) {
              for (const item of data) {
                if (item?.videoUrl) {
                  const q = Array.isArray(item.quality) ? item.quality[0] : item.quality;
                  const cleanU = String(item.videoUrl).replace(/\\\//g, "/");
                  const isHls = item.format === "hls" || cleanU.toLowerCase().includes(".m3u8");
                  if (!seen.has(cleanU) && cleanU.startsWith("http")) {
                    seen.add(cleanU);
                    out.push({
                      url: cleanU,
                      isHls,
                      mime: isHls ? "application/vnd.apple.mpegurl" : "video/mp4",
                      sizeBytes: 0,
                      qualityHint: parseInt(String(q || 0), 10) || 0
                    });
                  }
                }
              }
            }
          } catch {}
        })
      );
    }

    return out;
  }

  function getCanonicalMediaPageUrl() {
    try {
      const u = new URL(location.href);
      const h = u.hostname.toLowerCase();
      if (/^(?:[a-z0-9-]+\.)*youtube(?:-nocookie)?\.com$/.test(h)) {
        const m = u.pathname.match(/^\/(?:embed|shorts|live)\/([^/?#]+)/i);
        if (m?.[1]) {
          return `https://www.youtube.com/watch?v=${m[1]}`;
        }
      }
    } catch {}
    return location.href;
  }

  async function requestLiveFormats(forceRetry = false) {
    if ((!isMediaHostPage() && cachedNetStreams.length === 0) || !isContextValid()) return;
    const targetUrl = getCanonicalMediaPageUrl();
    const pageStreams = await collectPageStreamHints(true);
    if (probedForUrl !== targetUrl && probedForUrl !== null && !forceRetry) {
      // keep going for new url
    }
    const hlsCount =
      cachedNetStreams.filter((s) => s.isHls).length + pageStreams.length;
    if (probedForUrl === targetUrl) {
      if (probingNow) return;
      if (!forceRetry && probedData && hlsCount <= probedHlsCount) return;
      if (!forceRetry && probeFailedForUrl === targetUrl && hlsCount <= probedHlsCount) return;
      if (forceRetry && probedData && hlsCount <= probedHlsCount && pageStreams.length === 0) {
        return;
      }
    }
    probedForUrl = targetUrl;
    if (!probedData || forceRetry) {
      probedData = null;
    }
    probeFailedForUrl = null;
    probedHlsCount = hlsCount;
    probingNow = true;
    if (menuOpen) renderMenuItems();

    const duration =
      currentMedia && Number.isFinite(currentMedia.duration) && currentMedia.duration > 0
        ? Math.round(currentMedia.duration)
        : 0;

    // Pre-fetch up to 5 distinct .m3u8 manifests in page context so Referer, cookies, and Chrome DoH apply cleanly
    const inlineM3u8s = [];
    const isYt = /(^|\.)youtube(?:-nocookie)?\.com$|(^|\.)youtu\.be$/i.test(location.hostname);
    if (!isYt) {
      const seenM3 = new Set();
      const m3u8Candidates = [...cachedNetStreams, ...pageStreams]
        .filter((s) => {
          const u = String(s.url || "");
          if (!s.isHls && !u.toLowerCase().includes(".m3u8")) return false;
          if (seenM3.has(u)) return false;
          seenM3.add(u);
          return true;
        })
        .sort((a, b) => (/master|playlist|multi/i.test(a.url) ? 0 : 1) - (/master|playlist|multi/i.test(b.url) ? 0 : 1))
        .slice(0, 5);

      await Promise.all(
        m3u8Candidates.map(async (c) => {
          try {
            const ctrl = new AbortController();
            const tmr = setTimeout(() => ctrl.abort(), 2500);
            const resp = await fetch(c.url, { signal: ctrl.signal, credentials: "include" });
            clearTimeout(tmr);
            if (resp.ok) {
              const text = await resp.text();
              if (text && text.includes("#EXT")) {
                inlineM3u8s.push({ url: c.url, text });
              }
            }
          } catch {}
        })
      );
    }
    if (probedForUrl !== targetUrl) return;

    const sent = safeSendMessage(
      {
        type: "fetchMediaFormats",
        url: targetUrl,
        title: cleanMediaTitle(document.title),
        duration,
        pageStreams,
        inlineM3u8s,
        force: forceRetry
      },
      (resp, lastErr) => {
        if (probedForUrl !== targetUrl) return;
        probingNow = false;
        if (!lastErr && resp?.ok && resp.data?.formats?.length) {
          probedData = resp.data;
          probeFailedForUrl = null;
        } else {
          probeFailedForUrl = targetUrl;
        }
        if (menuOpen) renderMenuItems();
      }
    );
    if (!sent) probingNow = false;
  }

  function cleanMediaTitle(raw) {
    let text = String(raw || "media")
      .replace(/^\(\d+\)\s*/, "")
      .replace(/\s*[-|–—]\s*(YouTube|Vimeo|Twitch|TikTok|SoundCloud|Dailymotion|Facebook|Instagram|Google Gemini|Gemini|Suno|Udio).*$/i, "")
      .replace(EMOJI_RE, "")
      .replace(/[<>:"/\\|?*]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 88);
    return text || "media";
  }

  function extFromMime(mime, fallback) {
    const m = String(mime || "").split(";")[0].trim().toLowerCase();
    if (!m) return fallback;
    if (m === "audio/mpeg" || m === "audio/mp3") return "mp3";
    if (m === "audio/mp4" || m === "audio/m4a" || m === "audio/x-m4a") return "m4a";
    if (m === "audio/wav" || m === "audio/wave" || m === "audio/x-wav") return "wav";
    if (m === "audio/aac") return "aac";
    if (m === "audio/ogg") return "ogg";
    if (m === "audio/flac") return "flac";
    if (m === "audio/webm") return "webm";
    if (m === "video/mp4") return "mp4";
    if (m === "video/webm") return "webm";
    return fallback;
  }

  function isMediaHostPage() {
    const host = location.hostname.toLowerCase();
    if (
      /^([a-z0-9-]+\.)*(pornhub|xvideos\d*|xnxx\d*|xhamster\d*|redtube|youporn|spankbang|eporner|hqporner|tube8|txxx|missav|hanime|javhd|chaturbate|stripchat|motherless|beeg|youjizz|erome|rule34video)\.[a-z.]+$/i.test(
        host
      )
    ) {
      return true;
    }
    return [
      "youtube.com",
      "youtube-nocookie.com",
      "youtu.be",
      "vimeo.com",
      "dailymotion.com",
      "dai.ly",
      "twitch.tv",
      "tiktok.com",
      "soundcloud.com",
      "instagram.com",
      "facebook.com",
      "fb.watch",
      "x.com",
      "twitter.com",
      "reddit.com",
      "bilibili.com",
      "rumble.com",
      "kick.com",
      "bandcamp.com",
      "streamable.com",
      "loom.com",
      "bitchute.com",
      "odysee.com",
      "wistia.com",
      "mediadelivery.net",
      "vk.com",
      "ok.ru",
      "rutube.ru"
    ].some((d) => host === d || host.endsWith(`.${d}`));
  }

  function detectCollectionContext() {
    if (window.self !== window.top) return null;
    try {
      const u = new URL(location.href);
      const host = u.hostname.toLowerCase();
      const path = u.pathname;
      const isYt =
        host === "youtube.com" ||
        host.endsWith(".youtube.com") ||
        host === "youtu.be";

      if (isYt) {
        const listId = u.searchParams.get("list") || "";
        const validList = listId.length >= 10 && /^[A-Za-z0-9_-]+$/.test(listId);

        if (path === "/playlist" && validList) {
          return {
            kind: "playlist_page",
            label: "Download Playlist",
            url: location.href,
            listId
          };
        }

        if ((path === "/watch" || path === "/watch/") && validList) {
          return {
            kind: "watch_playlist",
            label: "Download Whole Playlist",
            url: `https://www.youtube.com/playlist?list=${listId}`,
            listId
          };
        }

        // Channel pages: /@handle, /channel/UC..., /c/Name, /user/Name (+ optional subtab)
        const chanMatch = path.match(
          /^(\/@[^/?#]+|\/channel\/[^/?#]+|\/c\/[^/?#]+|\/user\/[^/?#]+)(?:\/(featured|videos|shorts|streams|playlists|releases|podcasts|live))?\/?$/i
        );
        if (chanMatch) {
          const baseUrl = `${u.origin}${chanMatch[1]}`;
          return {
            kind: "channel_page",
            label: "Download Channel",
            baseUrl,
            url: `${baseUrl}/videos`
          };
        }
      }

      if (host === "soundcloud.com" || host.endsWith(".soundcloud.com")) {
        if (/^\/[^/]+\/sets\/[^/]+/i.test(path)) {
          return {
            kind: "playlist_page",
            label: "Download Playlist",
            url: location.href
          };
        }
      }
    } catch {}
    return null;
  }

  function sendCollectionIndex(targetUrl, title, feedbackOk = "Opened Playlist Picker") {
    showPillFeedback("Opening in ThreadLink...");
    safeSendMessage(
      {
        type: "openMediaIndexFromOverlay",
        url: targetUrl,
        title: cleanMediaTitle(title || document.title)
      },
      (resp, lastErr) => {
        if (lastErr || !resp?.ok) {
          showPillFeedback("Open ThreadLink first");
        } else {
          showPillFeedback(feedbackOk);
        }
      }
    );
  }

  function isAudioOnlyHost() {
    const host = location.hostname.toLowerCase();
    return (
      currentKind === "audio" ||
      host.includes("soundcloud.com") ||
      host.includes("bandcamp.com")
    );
  }

  function collectDomMediaSources(mediaEl) {
    const sources = [];
    if (!mediaEl) return sources;
    const knownMediaExts = new Set([
      "mp3", "m4a", "wav", "flac", "ogg", "opus", "aac",
      "mp4", "m4v", "webm", "m3u8"
    ]);
    const pushUrl = (u) => {
      if (!u || (!u.startsWith("http://") && !u.startsWith("https://"))) return;
      if (sources.some((x) => x.url === u)) return;
      const rawSeg = u.split("?")[0].split("#")[0].split("/").pop() || "";
      const rawExt = rawSeg.includes(".") ? rawSeg.split(".").pop().toLowerCase() : "";
      if (["php", "html", "htm", "asp", "aspx", "jsp"].includes(rawExt)) return;
      const matchedNet = cachedNetStreams.find((s) => s.url === u);
      const isAudioMime = Boolean(matchedNet?.mime?.startsWith("audio/"));
      const fallbackExt =
        currentKind === "audio" || mediaEl.tagName === "AUDIO" || isAudioMime
          ? "mp3"
          : "mp4";
      const ext = knownMediaExts.has(rawExt)
        ? rawExt
        : matchedNet?.ext && knownMediaExts.has(matchedNet.ext)
          ? matchedNet.ext
          : extFromMime(matchedNet?.mime, fallbackExt);
      sources.push({
        url: u,
        ext,
        isAudio:
          isAudioMime ||
          ["mp3", "m4a", "wav", "flac", "ogg", "opus", "aac"].includes(ext) ||
          currentKind === "audio"
      });
    };
    pushUrl(mediaEl.currentSrc || mediaEl.src);
    for (const s of mediaEl.querySelectorAll("source[src]")) {
      pushUrl(s.src);
    }
    return sources;
  }

  function getPreferredMediaTitle() {
    if (currentKind === "audio") {
      try {
        const msTitle = navigator.mediaSession?.metadata?.title;
        if (msTitle && String(msTitle).trim()) {
          return cleanMediaTitle(msTitle);
        }
      } catch {}
      if (currentMedia && currentMedia !== document.documentElement) {
        const attrTitle = currentMedia.getAttribute?.("title") || currentMedia.getAttribute?.("aria-label");
        if (attrTitle && attrTitle.trim()) return cleanMediaTitle(attrTitle);
      }
    }
    const pageUrl = getCanonicalMediaPageUrl();
    return cleanMediaTitle(
      (probedForUrl === pageUrl && probedData?.title) || document.title
    );
  }

  function buildQualityItems() {
    const pageUrl = getCanonicalMediaPageUrl();
    const title = getPreferredMediaTitle();
    if (probedForUrl === pageUrl && probedData?.formats?.length) {
      const videoItems = [];
      const audioItems = [];
      for (const f of probedData.formats) {
        const sz = formatSizeShort(f.sizeBytes);
        const item = {
          label: f.label,
          badge: `${(f.ext || "mp4").toUpperCase()}${sz ? ` · ${sz}` : ""}`,
          quality: f.quality,
          ext: f.ext || "mp4",
          url: f.streamUrl || pageUrl,
          title,
          sizeBytes: f.sizeBytes || 0,
          isMedia: true
        };
        if (f.height > 0) videoItems.push(item);
        else audioItems.push(item);
      }
      if (isAudioOnlyHost() && audioItems.length > 0) {
        return audioItems;
      }
      if (videoItems.length > 0 && audioItems.length > 0) {
        return [...videoItems, { divider: true }, ...audioItems];
      }
      return [...videoItems, ...audioItems];
    }
    if (isMediaHostPage()) {
      if (isAudioOnlyHost()) {
        return [
          {
            label: "Audio Only (MP3)",
            badge: "MP3",
            quality: "mp3",
            ext: "mp3",
            url: pageUrl,
            title,
            isMedia: true
          },
          {
            label: "Audio Only (M4A)",
            badge: "M4A",
            quality: "m4a",
            ext: "m4a",
            url: pageUrl,
            title,
            isMedia: true
          }
        ];
      }
      return [
        { label: "Full HD (1080p)", badge: "MP4", quality: "1080p", ext: "mp4", url: pageUrl, title, isMedia: true },
        { label: "HD (720p)", badge: "MP4", quality: "720p", ext: "mp4", url: pageUrl, title, isMedia: true },
        { label: "SD (480p)", badge: "MP4", quality: "480p", ext: "mp4", url: pageUrl, title, isMedia: true },
        { label: "360p", badge: "MP4", quality: "360p", ext: "mp4", url: pageUrl, title, isMedia: true },
        { divider: true },
        { label: "Audio Only (MP3)", badge: "MP3", quality: "mp3", ext: "mp3", url: pageUrl, title, isMedia: true },
        { label: "Audio Only (M4A)", badge: "M4A", quality: "m4a", ext: "m4a", url: pageUrl, title, isMedia: true }
      ];
    }

    const domSources =
      currentMedia && currentMedia !== document.documentElement
        ? collectDomMediaSources(currentMedia)
        : [];
    const items = [];
    for (const src of domSources) {
      const matchedNet = cachedNetStreams.find((s) => s.url === src.url);
      const sz = formatSizeShort(matchedNet?.sizeBytes);
      items.push({
        label: src.isAudio || currentKind === "audio" ? "Playing Audio" : "Direct Video Stream",
        badge: `${src.ext.toUpperCase()}${sz ? ` · ${sz}` : ""}`,
        quality: "",
        ext: src.ext,
        url: src.url,
        title,
        sizeBytes: matchedNet?.sizeBytes || 0,
        isMedia: false
      });
    }
    const seenRows = new Set();
    const orderedStreams = [...cachedNetStreams].reverse();
    for (const s of orderedStreams) {
      if (items.some((x) => x.url === s.url)) continue;
      const isHls = Boolean(s.isHls || String(s.url).toLowerCase().includes(".m3u8"));
      const cleanPathExt = (String(s.url).split("?")[0].split(".").pop() || "").toLowerCase();
      const validAudioExt = ["mp3", "m4a", "wav", "flac", "ogg", "opus", "aac"].includes(cleanPathExt) ? cleanPathExt : "";
      const isAudioEntry =
        Boolean(validAudioExt) ||
        Boolean(s.mime?.startsWith("audio/")) ||
        currentKind === "audio";
      const mimeExt = s.mime?.startsWith("audio/mp4")
        ? "m4a"
        : s.mime?.startsWith("audio/mpeg")
          ? "mp3"
          : (s.mime?.split("/")[1] || "")
              .replace(/^x-/, "")
              .replace("mpeg", "mp3")
              .toLowerCase();
      const ext = isHls
        ? isAudioEntry
          ? "mp3"
          : "mp4"
        : validAudioExt || (mimeExt && mimeExt !== "octet-stream" ? mimeExt : isAudioEntry ? "mp3" : "mp4");
      const resMatch = isHls ? String(s.url).match(/(?:^|[\/_\-=])(2160|1440|1080|720|480|360|240)p?(?:[\/_\-.?&#]|$)/i) : null;
      const height = resMatch ? parseInt(resMatch[1], 10) : 0;
      const label = isHls
        ? isAudioEntry
          ? "Audio Stream (MP3)"
          : height >= 2160
            ? "4K (2160p)"
            : height >= 1440
              ? "2K (1440p)"
              : height >= 1080
                ? "Full HD (1080p)"
                : height >= 720
                  ? "HD (720p)"
                  : height > 0
                    ? `${height}p`
                    : "HLS Stream (Best)"
        : isAudioEntry
          ? "Detected Audio"
          : "Detected Video";
      const badge = isHls && height > 0 ? "HLS" : s.label || ext.toUpperCase();
      const dedupeKey = `${label}|${badge}|${s.url.split("?")[0].split("/").pop() || ""}`;
      if (seenRows.has(dedupeKey)) continue;
      seenRows.add(dedupeKey);
      items.push({
        label,
        badge,
        quality: isHls ? (isAudioEntry ? "mp3" : height > 0 ? `${height}p` : "best") : "",
        ext,
        url: s.url,
        title,
        sizeBytes: s.sizeBytes || 0,
        isMedia: isHls
      });
    }
    try {
      const perfEntries = performance.getEntriesByType("resource");
      for (let i = perfEntries.length - 1; i >= 0; i--) {
        const u = String(perfEntries[i]?.name || "");
        const m = u.split("?")[0].toLowerCase().match(/\.(mp3|m4a|wav|flac|ogg|opus|aac)$/);
        if (!m || items.some((x) => x.url === u)) continue;
        const ext = m[1];
        const sz = perfEntries[i].transferSize > 0 ? perfEntries[i].transferSize : 0;
        const szLabel = formatSizeShort(sz);
        items.push({
          label: "Detected Audio",
          badge: `${ext.toUpperCase()}${szLabel ? ` · ${szLabel}` : ""}`,
          quality: "",
          ext,
          url: u,
          title,
          sizeBytes: sz,
          isMedia: false
        });
      }
    } catch {}
    if (items.length === 0) {
      if (isAudioOnlyHost()) {
        items.push({
          label: "Audio Only (MP3)",
          badge: "MP3",
          quality: "mp3",
          ext: "mp3",
          url: pageUrl,
          title,
          isMedia: true
        });
      } else {
        items.push({
          label: "Best Quality",
          badge: "MP4",
          quality: "best",
          ext: "mp4",
          url: pageUrl,
          title,
          isMedia: true
        });
      }
    }
    const primaryVideoItem = items.find(
      (x) => !x.divider && ["mp4", "m4v", "webm"].includes(String(x.ext || "").toLowerCase())
    );
    if (primaryVideoItem && !items.some((x) => x.quality === "mp3" || x.ext === "mp3")) {
      items.push(
        { divider: true },
        {
          label: "Audio Only (MP3)",
          badge: "MP3",
          quality: "mp3",
          ext: "mp3",
          url: primaryVideoItem.url,
          title,
          sizeBytes: 0,
          isMedia: true
        },
        {
          label: "Audio Only (M4A)",
          badge: "M4A",
          quality: "m4a",
          ext: "m4a",
          url: primaryVideoItem.url,
          title,
          sizeBytes: 0,
          isMedia: true
        }
      );
    }
    return items;
  }

  function getDefaultPillLabel() {
    if (floatingCollectionCtx) return floatingCollectionCtx.label;
    return isAudioOnlyHost() ? "Download Audio" : "Download Video";
  }

  function showPillFeedback(text) {
    if (!shadow) return;
    const lbl = shadow.getElementById("tl-lbl");
    if (!lbl) return;
    lbl.textContent = text;
    if (feedbackTimer) clearTimeout(feedbackTimer);
    feedbackTimer = setTimeout(() => {
      if (!shadow) return;
      const el = shadow.getElementById("tl-lbl");
      if (el) {
        el.textContent = getDefaultPillLabel();
      }
    }, 2000);
  }

  function setMenuOpen(open) {
    menuOpen = open;
    if (!shadow) return;
    const shell = shadow.getElementById("tl-shell");
    const menu = shadow.getElementById("tl-menu");
    if (shell) shell.classList.toggle("is-open", open);
    if (menu) menu.classList.toggle("is-visible", open);
    if (open) {
      safeSendMessage({ type: "getMediaStreams" }, (res, lastErr) => {
        if (!lastErr && Array.isArray(res?.streams)) {
          cachedNetStreams = res.streams;
          if (menuOpen) renderMenuItems();
        }
      });
      requestLiveFormats(true);
      renderMenuItems();
    }
  }

  function renderMenuItems() {
    if (!shadow) return;
    const titleEl = shadow.getElementById("tl-menu-title");
    const listEl = shadow.getElementById("tl-menu-list");
    if (!titleEl || !listEl) return;

    const cleanTitle = getPreferredMediaTitle();
    titleEl.textContent = cleanTitle;
    titleEl.title = cleanTitle;

    listEl.innerHTML = "";

    // Dedicated Channel page dropdown: Videos / Shorts / Live Streams
    if (floatingCollectionCtx?.kind === "channel_page") {
      const base = floatingCollectionCtx.baseUrl;
      const channelActions = [
        { label: "Download All Videos", badge: "Videos", url: `${base}/videos` },
        { label: "Download Channel Shorts", badge: "Shorts", url: `${base}/shorts` },
        { label: "Download Live Streams", badge: "Live", url: `${base}/streams` }
      ];
      for (const act of channelActions) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "tl-item is-accent";
        const left = document.createElement("span");
        left.className = "tl-item-label";
        left.textContent = act.label;
        const right = document.createElement("span");
        right.className = "tl-item-badge";
        right.textContent = act.badge;
        btn.appendChild(left);
        btn.appendChild(right);
        btn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          setMenuOpen(false);
          sendCollectionIndex(act.url, cleanTitle, "Opened Channel Picker");
        });
        listEl.appendChild(btn);
      }
      return;
    }

    if (
      isMediaHostPage() &&
      probingNow &&
      !(probedForUrl === getCanonicalMediaPageUrl() && probedData?.formats?.length)
    ) {
      const loadingRow = document.createElement("div");
      loadingRow.className = "tl-loading-row";
      loadingRow.innerHTML =
        '<span class="tl-loading-dot"></span><span>Detecting qualities &amp; sizes...</span>';
      listEl.appendChild(loadingRow);
      return;
    }

    const items = buildQualityItems();

    for (const item of items) {
      if (item.divider) {
        const div = document.createElement("div");
        div.className = "tl-divider";
        listEl.appendChild(div);
        continue;
      }
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "tl-item";

      const left = document.createElement("span");
      left.className = "tl-item-label";
      left.textContent = item.label;

      const right = document.createElement("span");
      right.className = "tl-item-badge";
      right.textContent = item.badge;

      btn.appendChild(left);
      btn.appendChild(right);

      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        setMenuOpen(false);
        const fileName = `${item.title}.${item.ext || "mp4"}`;
        safeSendMessage(
          {
            type: "confirmDownloadFromOverlay",
            url: item.url,
            title: item.title,
            fileName,
            quality: item.quality || undefined,
            sizeBytes: item.sizeBytes || undefined,
            isMedia: Boolean(item.isMedia)
          },
          (resp, lastErr) => {
            if (lastErr || !resp?.ok) {
              showPillFeedback("Open ThreadLink first");
            } else {
              showPillFeedback("Opened in ThreadLink");
            }
          }
        );
      });

      listEl.appendChild(btn);
    }

    // Promote "Download Whole Playlist" inside the video dropdown whenever watching inside a playlist
    const colCtx = detectCollectionContext();
    if (colCtx?.kind === "watch_playlist") {
      const div = document.createElement("div");
      div.className = "tl-divider";
      listEl.appendChild(div);

      const plBtn = document.createElement("button");
      plBtn.type = "button";
      plBtn.className = "tl-item is-accent";

      const left = document.createElement("span");
      left.className = "tl-item-label";
      left.textContent = "Download Whole Playlist";

      const right = document.createElement("span");
      right.className = "tl-item-badge";
      right.textContent = "Playlist";

      plBtn.appendChild(left);
      plBtn.appendChild(right);
      plBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        setMenuOpen(false);
        sendCollectionIndex(colCtx.url, cleanTitle, "Opened Playlist Picker");
      });
      listEl.appendChild(plBtn);
    }
  }

  function ensureOverlay() {
    if (hostEl) return;
    hostEl = document.createElement("div");
    hostEl.id = OVERLAY_ID;
    hostEl.style.position = "fixed";
    hostEl.style.zIndex = "2147483647";
    hostEl.style.display = "none";
    hostEl.style.pointerEvents = "auto";

    shadow = hostEl.attachShadow({ mode: "closed" });
      const style = `
        * { box-sizing: border-box; }
        .tl-shell {
          position: relative;
          font-family: "Manrope", "Segoe UI Variable", "Segoe UI", system-ui, -apple-system, sans-serif;
          opacity: 0.78;
          transition: opacity 150ms ease;
        }
        .tl-shell:hover,
        .tl-shell.is-open {
          opacity: 1;
        }
        .tl-bar {
          display: inline-flex;
          align-items: center;
          height: 30px;
          border-radius: 7px;
          border: 1px solid rgba(24, 24, 27, 0.16);
          background: rgba(255, 255, 255, 0.93);
          backdrop-filter: blur(12px);
          -webkit-backdrop-filter: blur(12px);
          color: #18181b;
          box-shadow: 0 3px 12px rgba(0, 0, 0, 0.18);
          overflow: hidden;
        }
        .tl-main-btn {
          height: 100%;
          border: none;
          background: transparent;
          color: inherit;
          font-family: inherit;
          font-size: 12px;
          font-weight: 500;
          padding: 0 10px;
          display: inline-flex;
          align-items: center;
          gap: 6px;
          cursor: pointer;
          transition: background-color 110ms ease;
        }
        .tl-main-btn:hover {
          background: rgba(24, 24, 27, 0.06);
        }
        .tl-chev {
          width: 11px;
          height: 11px;
          color: #52525b;
          transition: transform 140ms ease;
        }
        .tl-shell.is-open .tl-chev {
          transform: rotate(180deg);
        }
        .tl-sep {
          width: 1px;
          height: 14px;
          background: #e4e4e7;
        }
        .tl-close-btn {
          height: 100%;
          width: 26px;
          border: none;
          background: transparent;
          color: #71717a;
          cursor: pointer;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          transition: background-color 110ms ease, color 110ms ease;
        }
        .tl-close-btn:hover {
          background: rgba(24, 24, 27, 0.06);
          color: #18181b;
        }
        .tl-menu {
          display: none;
          position: absolute;
          top: calc(100% + 6px);
          right: 0;
          width: 256px;
          border-radius: 8px;
          border: 1px solid #e4e4e7;
          background: #ffffff;
          box-shadow: 0 12px 28px rgba(15, 23, 42, 0.14), 0 2px 6px rgba(15, 23, 42, 0.06);
          color: #18181b;
          padding: 5px;
        }
        .tl-menu.is-upward {
          top: auto;
          bottom: calc(100% + 6px);
        }
        .tl-menu.is-visible {
          display: block;
        }
        .tl-menu-head {
          padding: 5px 8px 7px;
          border-bottom: 1px solid #e4e4e7;
          margin-bottom: 4px;
        }
        .tl-menu-title {
          font-size: 12px;
          font-weight: 500;
          color: #18181b;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .tl-menu-list {
          display: flex;
          flex-direction: column;
          gap: 1px;
          max-height: none;
          overflow: visible;
        }
        @keyframes tlPulse {
          0%, 100% { opacity: 1; }
          50% { opacity: 0.35; }
        }
        .tl-loading-row {
          display: flex;
          align-items: center;
          gap: 8px;
          padding: 10px 10px;
          font-size: 12px;
          color: #71717a;
        }
        .tl-loading-dot {
          width: 6px;
          height: 6px;
          border-radius: 50%;
          background: #0067c0;
          flex-shrink: 0;
          animation: tlPulse 1.2s ease-in-out infinite;
        }
        .tl-item {
          position: relative;
          width: 100%;
          border: none;
          background: transparent;
          color: #18181b;
          font-family: inherit;
          font-size: 12.5px;
          padding: 6px 10px;
          border-radius: 5px;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
          cursor: pointer;
          text-align: left;
          transition: background-color 100ms ease;
        }
        .tl-item::before {
          content: "";
          position: absolute;
          left: 2px;
          top: 6px;
          bottom: 6px;
          width: 3px;
          border-radius: 2px;
          background: #0067c0;
          opacity: 0;
          transition: opacity 100ms ease;
        }
        .tl-item:hover {
          background: #f4f4f5;
        }
        .tl-item:hover::before {
          opacity: 1;
        }
        .tl-item-label {
          font-weight: 400;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .tl-item-badge {
          font-size: 11.5px;
          color: #71717a;
          font-variant-numeric: tabular-nums;
          flex-shrink: 0;
        }
        .tl-item.is-accent .tl-item-label {
          color: #0067c0;
          font-weight: 500;
        }
        .tl-item.is-accent .tl-item-badge {
          color: #0067c0;
          font-weight: 500;
        }
        .tl-chev.is-hidden {
          display: none;
        }
        .tl-divider {
          height: 1px;
          margin: 4px 6px;
          background: #e4e4e7;
        }
        @media (prefers-color-scheme: dark) {
          .tl-bar {
            border-color: rgba(255, 255, 255, 0.14);
            background: rgba(28, 28, 32, 0.82);
            color: #f4f4f5;
          }
          .tl-main-btn:hover,
          .tl-close-btn:hover {
            background: rgba(255, 255, 255, 0.08);
            color: #ffffff;
          }
          .tl-chev,
          .tl-close-btn {
            color: #a1a1aa;
          }
          .tl-sep,
          .tl-divider {
            background: #2e2e33;
          }
          .tl-menu {
            border-color: #2e2e33;
            background: #1c1c20;
            color: #f4f4f5;
            box-shadow: 0 14px 32px rgba(0, 0, 0, 0.45);
          }
          .tl-menu-head {
            border-bottom-color: #2e2e33;
          }
          .tl-menu-title,
          .tl-item {
            color: #f4f4f5;
          }
          .tl-item:hover {
            background: #27272c;
          }
          .tl-item::before {
            background: #4cc2ff;
          }
          .tl-item-badge {
            color: #a1a1aa;
          }
          .tl-item.is-accent .tl-item-label,
          .tl-item.is-accent .tl-item-badge {
            color: #60cdff;
          }
        }
      `;
      shadow.innerHTML = `
      <style>${style}</style>
      <div class="tl-shell" id="tl-shell">
        <div class="tl-bar">
          <button type="button" class="tl-main-btn" id="tl-btn">
            <svg width="16" height="16" viewBox="0 0 32 32" fill="none" aria-hidden="true">
              <defs>
                <linearGradient id="tlOrbBtn" x1="2" y1="2" x2="30" y2="30" gradientUnits="userSpaceOnUse">
                  <stop offset="0%" stop-color="#2568e8"/>
                  <stop offset="100%" stop-color="#1251ca"/>
                </linearGradient>
              </defs>
              <rect width="32" height="32" rx="8" fill="url(#tlOrbBtn)"/>
              <circle cx="16" cy="16" r="10.8" stroke="#ffffff" stroke-width="1.5" stroke-opacity="0.3"/>
              <path d="M20.8 10C20.8 13.6 16 13.2 16 16.8" stroke="#ffffff" stroke-width="2.4" stroke-linecap="round" opacity="0.62"/>
              <path d="M11.2 10C11.2 13.6 16 13.2 16 16.8V22" stroke="#ffffff" stroke-width="2.4" stroke-linecap="round"/>
              <path d="M12.4 18.6L16 22.2L19.6 18.6" stroke="#ffffff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
            <span id="tl-lbl">Download Video</span>
            <svg class="tl-chev" viewBox="0 0 12 12" fill="none" aria-hidden="true">
              <path d="M2.5 4.25L6 7.75l3.5-3.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
          </button>
          <span class="tl-sep"></span>
          <button type="button" class="tl-close-btn" id="tl-close" title="Hide for this video" aria-label="Hide">
            <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
              <path d="M2 2l6 6M8 2L2 8" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>
            </svg>
          </button>
        </div>
        <div class="tl-menu" id="tl-menu">
          <div class="tl-menu-head">
            <div class="tl-menu-title" id="tl-menu-title"></div>
          </div>
          <div class="tl-menu-list" id="tl-menu-list"></div>
        </div>
      </div>
    `;

    document.documentElement.appendChild(hostEl);

    const mainBtn = shadow.getElementById("tl-btn");
    const closeBtn = shadow.getElementById("tl-close");

    const shellEl = shadow.getElementById("tl-shell");
    shellEl.addEventListener("mouseenter", () => {
      requestLiveFormats();
    });

    mainBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (floatingCollectionCtx?.kind === "playlist_page") {
        setMenuOpen(false);
        sendCollectionIndex(floatingCollectionCtx.url, document.title, "Opened Playlist Picker");
        return;
      }
      setMenuOpen(!menuOpen);
    });

    closeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      dismissedForUrl = location.href;
      setMenuOpen(false);
      if (hostEl) hostEl.style.display = "none";
    });

    document.addEventListener("click", (e) => {
      if (!menuOpen) return;
      if (e.target !== hostEl) {
        setMenuOpen(false);
      }
    });

    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && menuOpen) {
        setMenuOpen(false);
      }
    });
  }

  function getPlayerAnchorRect(el) {
    if (!el) return null;
    const playerContainer =
      el.closest("#movie_player, .html5-video-player, ytd-player") || el;
    const pr = playerContainer.getBoundingClientRect();
    if (pr.width >= 120 && pr.height >= 28) {
      return pr;
    }
    return el.getBoundingClientRect();
  }

  function findStickyBottomPlayerTop() {
    let bestTop = window.innerHeight;
    try {
      for (const el of document.querySelectorAll("footer, [role='contentinfo'], [class*='player'], [class*='Player'], [data-testid*='player']")) {
        const st = getComputedStyle(el);
        if (st.position !== "fixed" && st.position !== "sticky") continue;
        const r = el.getBoundingClientRect();
        if (r.width >= window.innerWidth * 0.5 && r.height >= 36 && r.height <= 140 && r.bottom >= window.innerHeight - 16) {
          if (r.top < bestTop) bestTop = r.top;
        }
      }
    } catch {}
    return bestTop;
  }

  function positionOverlayOver(el) {
    if (
      !el ||
      (!floatingAudioAnchor && !floatingCollectionCtx && !document.contains(el)) ||
      dismissedForUrl === location.href
    ) {
      if (hostEl) hostEl.style.display = "none";
      return;
    }

    const barWidth = floatingCollectionCtx ? 188 : 178;
    let topPos = 14;
    let leftPos = Math.max(8, window.innerWidth - barWidth - 18);

    if (floatingCollectionCtx) {
      const masthead = document.querySelector("#masthead-container");
      topPos = masthead
        ? Math.max(12, masthead.getBoundingClientRect().bottom + 12)
        : 16;
      leftPos = Math.max(12, window.innerWidth - barWidth - 22);
    } else if (floatingAudioAnchor) {
      const bottomBarTop = findStickyBottomPlayerTop();
      topPos =
        bottomBarTop < window.innerHeight - 20
          ? Math.max(12, bottomBarTop - 44)
          : Math.max(12, window.innerHeight - 54);
    } else {
      const rect = getPlayerAnchorRect(el);
      if (
        !rect ||
        rect.width < 120 ||
        rect.height < 28 ||
        rect.bottom < 0 ||
        rect.top > window.innerHeight
      ) {
        if (hostEl) hostEl.style.display = "none";
        return;
      }
      const masthead = document.querySelector("#masthead-container");
      const minTop = masthead
        ? Math.max(10, masthead.getBoundingClientRect().bottom + 8)
        : 10;
      topPos = Math.max(rect.top + 10, minTop);
      leftPos = Math.min(
        window.innerWidth - barWidth - 10,
        Math.max(8, rect.right - barWidth - 10)
      );
    }

    ensureOverlay();
    if (!feedbackTimer) {
      const lbl = shadow.getElementById("tl-lbl");
      if (lbl) {
        lbl.textContent = getDefaultPillLabel();
      }
    }
    const chev = shadow.querySelector(".tl-chev");
    if (chev) {
      chev.classList.toggle("is-hidden", floatingCollectionCtx?.kind === "playlist_page");
    }
    const menu = shadow.getElementById("tl-menu");
    if (menu) {
      menu.classList.toggle("is-upward", topPos > window.innerHeight * 0.55);
    }

    hostEl.style.display = "block";
    hostEl.style.top = `${topPos}px`;
    hostEl.style.left = `${leftPos}px`;
  }

  function hasCapturedAudioStream() {
    if (
      cachedNetStreams.some(
        (s) =>
          s.mime?.startsWith("audio/") ||
          /\.(mp3|m4a|wav|flac|ogg|opus|aac)(\?|$)/i.test(String(s.url || ""))
      )
    ) {
      return true;
    }
    try {
      for (const entry of performance.getEntriesByType("resource")) {
        if (/\.(mp3|m4a|wav|flac|ogg|opus|aac)(\?|$)/i.test(String(entry?.name || ""))) {
          return true;
        }
      }
    } catch {}
    return false;
  }

  function isAudioStreamForElement(el) {
    if (!el) return false;
    const src = el.currentSrc || el.src || "";
    const matched = cachedNetStreams.find((s) => s.url === src);
    if (matched?.mime?.startsWith("audio/")) return true;
    if (/\.(mp3|m4a|wav|flac|ogg|opus|aac)(\?|$)/i.test(src)) return true;
    if (el.tagName === "VIDEO" && el.readyState >= 1 && el.videoWidth === 0) return true;
    return false;
  }

  function collectAllMediaElements(tag) {
    const found = [];
    const seen = new Set();
    const walk = (root) => {
      if (!root) return;
      try {
        for (const el of root.querySelectorAll(tag)) {
          if (!seen.has(el)) {
            seen.add(el);
            found.push(el);
          }
        }
        for (const host of root.querySelectorAll("*")) {
          if (host.shadowRoot) {
            walk(host.shadowRoot);
          }
        }
      } catch {}
    };
    walk(document);
    return found;
  }

  function findLargestVisibleMedia() {
    floatingAudioAnchor = false;
    floatingCollectionCtx = null;
    const isTopFrame = window.self === window.top;
    const colCtx = detectCollectionContext();
    if (colCtx && (colCtx.kind === "playlist_page" || colCtx.kind === "channel_page")) {
      floatingCollectionCtx = colCtx;
      currentKind = "video";
      return document.documentElement;
    }
    let bestVideo = null;
    let bestArea = 0;
    for (const v of collectAllMediaElements("video")) {
      const r = v.getBoundingClientRect();
      if (r.width >= 200 && r.height >= 120) {
        const area = r.width * r.height;
        if (area > bestArea) {
          bestArea = area;
          bestVideo = v;
        }
      }
    }
    const audios = collectAllMediaElements("audio");
    const playingAudio = audios.find((a) => !a.paused && !a.ended && (a.currentSrc || a.src));
    const readyAudio = audios.find((a) => {
      const src = a.currentSrc || a.src || a.querySelector("source[src]")?.src;
      return Boolean(src && (src.startsWith("http://") || src.startsWith("https://")));
    });
    const pageHasAudio = Boolean(playingAudio || readyAudio || (isTopFrame && hasCapturedAudioStream()));

    if (bestVideo) {
      // Detect audio-only streams played in <video> (or muted cover-visualizer <video> over playing <audio>)
      const videoIsAudioOnly = isAudioStreamForElement(bestVideo);
      const videoIsDecorativeOverlay =
        pageHasAudio &&
        (bestVideo.muted || bestVideo.loop || bestVideo.hasAttribute("muted")) &&
        bestVideo.videoWidth === 0;
      currentKind = videoIsAudioOnly || videoIsDecorativeOverlay ? "audio" : "video";
      return bestVideo;
    }

    for (const a of audios) {
      const r = a.getBoundingClientRect();
      if (r.width >= 120 && r.height >= 28) {
        currentKind = "audio";
        return a;
      }
    }

    // Universal support for custom web players using hidden <audio> (0x0) or Web Audio / JS Audio objects
    if ((playingAudio || readyAudio) && (isTopFrame || window.innerWidth >= 200)) {
      currentKind = "audio";
      floatingAudioAnchor = true;
      return playingAudio || readyAudio;
    }

    if (isTopFrame && hasCapturedAudioStream()) {
      currentKind = "audio";
      floatingAudioAnchor = true;
      return document.documentElement;
    }
    return null;
  }

  function scan() {
    if (!isContextValid()) {
      teardownDeadContext();
      return;
    }
    if (dismissedForUrl && dismissedForUrl !== location.href) {
      dismissedForUrl = null;
    }
    safeSendMessage({ type: "getMediaStreams" }, (res, lastErr) => {
      if (lastErr) return;
      if (res && res.showMediaOverlay === false) {
        currentMedia = null;
        setMenuOpen(false);
        if (hostEl) hostEl.style.display = "none";
        return;
      }
      cachedNetStreams = res?.streams || [];
      currentMedia = findLargestVisibleMedia();
      if (!currentMedia) {
        setMenuOpen(false);
        if (hostEl) hostEl.style.display = "none";
        return;
      }
      const domSources =
        currentMedia !== document.documentElement
          ? collectDomMediaSources(currentMedia)
          : [];
      const hasInteractiveMediaElement =
        currentMedia !== document.documentElement &&
        (currentKind === "audio" ||
          Boolean(currentMedia.controls) ||
          (!currentMedia.muted && Number.isFinite(currentMedia.duration) && currentMedia.duration > 3));
      if (
        !floatingCollectionCtx &&
        domSources.length === 0 &&
        cachedNetStreams.length === 0 &&
        !hasCapturedAudioStream() &&
        !isMediaHostPage() &&
        !hasInteractiveMediaElement
      ) {
        if (hostEl) hostEl.style.display = "none";
        return;
      }
      positionOverlayOver(currentMedia);
      if (!floatingCollectionCtx && (isMediaHostPage() || cachedNetStreams.some((s) => s.isHls))) {
        requestLiveFormats(false);
      }
    });
  }

  function scheduleScan(delay = 180) {
    if (!isContextValid()) {
      teardownDeadContext();
      return;
    }
    if (scanTimer) return;
    scanTimer = setTimeout(() => {
      scanTimer = null;
      scan();
    }, delay);
  }

  function onViewportChange() {
    if (!isContextValid()) {
      teardownDeadContext();
      return;
    }
    positionOverlayOver(currentMedia);
  }

  function onYtNavigate() {
    if (!isContextValid()) {
      teardownDeadContext();
      return;
    }
    setMenuOpen(false);
    probedData = null;
    probedForUrl = null;
    probeFailedForUrl = null;
    probedHlsCount = 0;
    scheduleScan(250);
  }

  function onMediaActivity() {
    scheduleScan(120);
  }

  observer = new MutationObserver(() => scheduleScan(200));
  observer.observe(document.documentElement, { childList: true, subtree: true });
  window.addEventListener("scroll", onViewportChange, { passive: true });
  window.addEventListener("resize", onViewportChange, { passive: true });
  window.addEventListener("yt-navigate-finish", onYtNavigate);
  window.addEventListener("blur", () => {
    if (menuOpen) setMenuOpen(false);
  });
  document.addEventListener("play", onMediaActivity, true);
  document.addEventListener("loadedmetadata", onMediaActivity, true);
  document.addEventListener("emptied", onMediaActivity, true);
  try {
    if (isContextValid() && chrome.storage?.onChanged) {
      chrome.storage.onChanged.addListener(() => scheduleScan(100));
    }
  } catch {}
  scheduleScan(500);
})();
