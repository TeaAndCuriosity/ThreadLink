// Shared ThreadLink documentation site behavior
(function () {
  // 1. Highlight active nav link
  const currentFile = (location.pathname.split("/").pop() || "index.html").toLowerCase();
  document.querySelectorAll(".nav-links a").forEach((link) => {
    const href = (link.getAttribute("href") || "").toLowerCase();
    if (href === currentFile) {
      link.classList.add("is-active");
    }
  });

  // 2. Real Software UI Screenshot Showcase + Lightbox (index.html)
  const shotTriggers = document.querySelectorAll("[data-shot-src]");
  const stageImg = document.getElementById("shot-stage-img");
  const stageTitle = document.getElementById("shot-caption-title");
  const stageDesc = document.getElementById("shot-caption-desc");
  const lightbox = document.getElementById("shot-lightbox");
  const lightboxImg = document.getElementById("shot-lightbox-img");
  const lightboxLabel = document.getElementById("shot-lightbox-label");
  const lightboxOpenBtn = document.getElementById("shot-open-lightbox");
  const lightboxCloseBtn = document.getElementById("shot-close-lightbox");

  if (shotTriggers.length > 0 && stageImg) {
    const activateShot = (src, title, desc) => {
      stageImg.src = src;
      stageImg.alt = title;
      if (stageTitle) stageTitle.textContent = title;
      if (stageDesc) stageDesc.textContent = desc;
      shotTriggers.forEach((el) => {
        el.classList.toggle("is-active", el.getAttribute("data-shot-src") === src);
      });
    };

    shotTriggers.forEach((el) => {
      el.addEventListener("click", () => {
        activateShot(
          el.getAttribute("data-shot-src") || "",
          el.getAttribute("data-shot-title") || "",
          el.getAttribute("data-shot-desc") || ""
        );
      });
    });

    const openLightbox = () => {
      if (!lightbox || !lightboxImg) return;
      lightboxImg.src = stageImg.src;
      lightboxImg.alt = stageImg.alt;
      if (lightboxLabel && stageTitle) lightboxLabel.textContent = stageTitle.textContent;
      lightbox.classList.add("is-open");
    };

    const closeLightbox = () => {
      if (lightbox) lightbox.classList.remove("is-open");
    };

    stageImg.addEventListener("click", openLightbox);
    if (lightboxOpenBtn) lightboxOpenBtn.addEventListener("click", openLightbox);
    if (lightboxCloseBtn) lightboxCloseBtn.addEventListener("click", closeLightbox);
    if (lightbox) {
      lightbox.addEventListener("click", (e) => {
        if (e.target === lightbox) closeLightbox();
      });
    }
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") closeLightbox();
    });
  }

  // 4. Live latest release version tag from GitHub API (falls back gracefully)
  const versionEls = document.querySelectorAll("[data-live-version]");
  if (versionEls.length > 0 && location.protocol.startsWith("http")) {
    fetch("https://api.github.com/repos/TeaAndCuriosity/ThreadLink/releases/latest", {
      headers: { Accept: "application/vnd.github+json" },
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data && typeof data.tag_name === "string" && data.tag_name.trim()) {
          versionEls.forEach((el) => {
            el.textContent = data.tag_name.trim();
          });
        }
      })
      .catch(() => {
        // Keep static fallback version
      });
  }

  // 5. Milestone status filter (roadmap.html)
  const filterBtns = document.querySelectorAll("[data-filter]");
  const rows = document.querySelectorAll("tr[data-status]");
  filterBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = btn.getAttribute("data-filter");
      filterBtns.forEach((b) => b.classList.remove("is-active"));
      btn.classList.add("is-active");

      rows.forEach((row) => {
        const status = row.getAttribute("data-status");
        row.style.display = target === "all" || target === status ? "" : "none";
      });
    });
  });

  // 6. Copy JSON helper (plugins.html)
  document.querySelectorAll("[data-copy-target]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-copy-target");
      const targetEl = id ? document.getElementById(id) : null;
      if (!targetEl) return;
      try {
        await navigator.clipboard.writeText(targetEl.textContent || "");
        const prev = btn.textContent;
        btn.textContent = "Copied";
        setTimeout(() => {
          btn.textContent = prev;
        }, 1400);
      } catch {
        // Ignore clipboard errors in restricted contexts
      }
    });
  });
})();
