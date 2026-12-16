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

  function requestLiveFormats(forceRetry = false) {
    if (!isMediaHostPage() || !isContextValid()) return;
    const targetUrl = location.href;
    if (probedForUrl === targetUrl) {
      if (probedData || probingNow) return;
      if (!forceRetry && probeFailedForUrl === targetUrl) return;
    }
    probedForUrl = targetUrl;
    probedData = null;
    probeFailedForUrl = null;
    probingNow = true;
    if (menuOpen) renderMenuItems();
    const sent = safeSendMessage(
      { type: "fetchMediaFormats", url: targetUrl },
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
      .replace(/\s*[-|–—]\s*(YouTube|Vimeo|Twitch|TikTok|SoundCloud|Dailymotion|Facebook|Instagram).*$/i, "")
      .replace(EMOJI_RE, "")
      .replace(/[<>:"/\\|?*]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 88);
    return text || "media";
  }

  function isMediaHostPage() {
    const host = location.hostname.toLowerCase();
    return [
      "youtube.com",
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
      "bandcamp.com"
    ].some((d) => host === d || host.endsWith(`.${d}`));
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
    const pushUrl = (u) => {
      if (!u || (!u.startsWith("http://") && !u.startsWith("https://"))) return;
      if (sources.some((x) => x.url === u)) return;
      const ext = (
        u.split("?")[0].split(".").pop() ||
        (currentKind === "audio" ? "mp3" : "mp4")
      )
        .slice(0, 5)
        .toLowerCase();
      sources.push({ url: u, ext });
    };
    pushUrl(mediaEl.currentSrc || mediaEl.src);
    for (const s of mediaEl.querySelectorAll("source[src]")) {
      pushUrl(s.src);
    }
    return sources;
  }

  function buildQualityItems() {
    const title = cleanMediaTitle(
      (probedForUrl === location.href && probedData?.title) || document.title
    );
    if (isMediaHostPage()) {
      if (probedForUrl === location.href && probedData?.formats?.length) {
        const videoItems = [];
        const audioItems = [];
        for (const f of probedData.formats) {
          const sz = formatSizeShort(f.sizeBytes);
          const item = {
            label: f.label,
            badge: `${(f.ext || "mp4").toUpperCase()}${sz ? ` · ${sz}` : ""}`,
            quality: f.quality,
            ext: f.ext || "mp4",
            url: location.href,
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
      if (isAudioOnlyHost()) {
        return [
          {
            label: "Audio Only (MP3)",
            badge: "MP3",
            quality: "mp3",
            ext: "mp3",
            url: location.href,
            title,
            isMedia: true
          },
          {
            label: "Audio Only (M4A)",
            badge: "M4A",
            quality: "m4a",
            ext: "m4a",
            url: location.href,
            title,
            isMedia: true
          }
        ];
      }
      return [
        { label: "Full HD (1080p)", badge: "MP4", quality: "1080p", ext: "mp4", url: location.href, title, isMedia: true },
        { label: "HD (720p)", badge: "MP4", quality: "720p", ext: "mp4", url: location.href, title, isMedia: true },
        { label: "SD (480p)", badge: "MP4", quality: "480p", ext: "mp4", url: location.href, title, isMedia: true },
        { label: "360p", badge: "MP4", quality: "360p", ext: "mp4", url: location.href, title, isMedia: true },
        { divider: true },
        { label: "Audio Only (MP3)", badge: "MP3", quality: "mp3", ext: "mp3", url: location.href, title, isMedia: true },
        { label: "Audio Only (M4A)", badge: "M4A", quality: "m4a", ext: "m4a", url: location.href, title, isMedia: true }
      ];
    }

    const domSources = collectDomMediaSources(currentMedia);
    const items = [];
    for (const src of domSources) {
      items.push({
        label: currentKind === "audio" ? "Direct Audio Stream" : "Direct Video Stream",
        badge: src.ext.toUpperCase(),
        quality: "",
        ext: src.ext,
        url: src.url,
        title,
        isMedia: false
      });
    }
    for (const s of cachedNetStreams) {
      if (items.some((x) => x.url === s.url)) continue;
      const ext = (s.mime?.split("/")[1] || "mp4").replace("x-", "").toLowerCase();
      items.push({
        label: s.mime?.startsWith("audio/") ? "Detected Audio" : "Detected Video",
        badge: s.label || ext.toUpperCase(),
        quality: "",
        ext,
        url: s.url,
        title,
        sizeBytes: s.sizeBytes || 0,
        isMedia: false
      });
    }
    if (items.length === 0) {
      items.push({
        label: "Best Quality",
        badge: "MP4",
        quality: "best",
        ext: "mp4",
        url: location.href,
        title,
        isMedia: true
      });
    }
    return items;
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
        el.textContent = isAudioOnlyHost() ? "Download Audio" : "Download Video";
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
      requestLiveFormats(true);
      renderMenuItems();
    }
  }

  function renderMenuItems() {
    if (!shadow) return;
    const titleEl = shadow.getElementById("tl-menu-title");
    const listEl = shadow.getElementById("tl-menu-list");
    if (!titleEl || !listEl) return;

    const cleanTitle = cleanMediaTitle(
      (probedForUrl === location.href && probedData?.title) || document.title
    );
    titleEl.textContent = cleanTitle;
    titleEl.title = cleanTitle;

    listEl.innerHTML = "";

    if (
      isMediaHostPage() &&
      probingNow &&
      !(probedForUrl === location.href && probedData?.formats?.length)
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

  function positionOverlayOver(el) {
    if (!el || !document.contains(el) || dismissedForUrl === location.href) {
      if (hostEl) hostEl.style.display = "none";
      return;
    }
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

    ensureOverlay();
    if (!feedbackTimer) {
      const lbl = shadow.getElementById("tl-lbl");
      if (lbl) {
        lbl.textContent = isAudioOnlyHost() ? "Download Audio" : "Download Video";
      }
    }

    hostEl.style.display = "block";
    const barWidth = 178;
    const masthead = document.querySelector("#masthead-container");
    const minTop = masthead
      ? Math.max(10, masthead.getBoundingClientRect().bottom + 8)
      : 10;
    const topPos = Math.max(rect.top + 10, minTop);
    const leftPos = Math.min(
      window.innerWidth - barWidth - 10,
      Math.max(8, rect.right - barWidth - 10)
    );
    hostEl.style.top = `${topPos}px`;
    hostEl.style.left = `${leftPos}px`;
  }

  function findLargestVisibleMedia() {
    let bestVideo = null;
    let bestArea = 0;
    for (const v of document.querySelectorAll("video")) {
      const r = v.getBoundingClientRect();
      if (r.width >= 200 && r.height >= 120) {
        const area = r.width * r.height;
        if (area > bestArea) {
          bestArea = area;
          bestVideo = v;
        }
      }
    }
    if (bestVideo) {
      currentKind = "video";
      return bestVideo;
    }

    for (const a of document.querySelectorAll("audio")) {
      const r = a.getBoundingClientRect();
      if (r.width >= 120 && r.height >= 28) {
        currentKind = "audio";
        return a;
      }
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
      const domSources = collectDomMediaSources(currentMedia);
      if (domSources.length === 0 && cachedNetStreams.length === 0 && !isMediaHostPage()) {
        if (hostEl) hostEl.style.display = "none";
        return;
      }
      positionOverlayOver(currentMedia);
      if (isMediaHostPage()) {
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
    scheduleScan(250);
  }

  observer = new MutationObserver(() => scheduleScan(200));
  observer.observe(document.documentElement, { childList: true, subtree: true });
  window.addEventListener("scroll", onViewportChange, { passive: true });
  window.addEventListener("resize", onViewportChange, { passive: true });
  window.addEventListener("yt-navigate-finish", onYtNavigate);
  try {
    if (isContextValid() && chrome.storage?.onChanged) {
      chrome.storage.onChanged.addListener(() => scheduleScan(100));
    }
  } catch {}
  scheduleScan(500);
})();
