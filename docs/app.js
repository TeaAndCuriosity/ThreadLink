// Shared ThreadLink documentation site behavior
(function () {
  const THEME_KEY = "threadlink-docs-theme";

  const applyTheme = (theme) => {
    const normalized = theme === "light" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", normalized);
    try {
      localStorage.setItem(THEME_KEY, normalized);
    } catch {
      // Ignore storage errors
    }
    document.querySelectorAll("[data-theme-label]").forEach((el) => {
      el.textContent = normalized === "dark" ? "Light" : "Dark";
    });
  };

  // Initialize saved theme (defaults to dark)
  let saved = "dark";
  try {
    const stored = localStorage.getItem(THEME_KEY);
    if (stored === "light" || stored === "dark") saved = stored;
  } catch {
    // Default dark
  }
  applyTheme(saved);

  // Navbar toggle button
  document.querySelectorAll("[data-toggle-theme]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const current = document.documentElement.getAttribute("data-theme") || "dark";
      applyTheme(current === "dark" ? "light" : "dark");
    });
  });

  // Explicit theme selector pills (Hero Light/Dark switcher + placeholder quick-preview links)
  document.querySelectorAll("[data-set-theme]").forEach((btn) => {
    btn.addEventListener("click", () => {
      applyTheme(btn.getAttribute("data-set-theme"));
    });
  });

  // Highlight active nav link
  const currentFile = (location.pathname.split("/").pop() || "index.html").toLowerCase();
  document.querySelectorAll(".nav-links a").forEach((link) => {
    const href = (link.getAttribute("href") || "").toLowerCase();
    if (href === currentFile) {
      link.classList.add("is-active");
    }
  });

  // Click-to-zoom lightbox on any floating transparent screenshot
  const lightbox = document.getElementById("shot-lightbox");
  const lightboxImg = document.getElementById("shot-lightbox-img");
  const lightboxLabel = document.getElementById("shot-lightbox-label");
  const lightboxClose = document.getElementById("shot-close-lightbox");

  if (lightbox && lightboxImg) {
    const close = () => lightbox.classList.remove("is-open");

    document.querySelectorAll(".floating-shot img").forEach((img) => {
      img.addEventListener("click", () => {
        lightboxImg.src = img.currentSrc || img.src;
        lightboxImg.alt = img.alt || "ThreadLink Screenshot";
        if (lightboxLabel) lightboxLabel.textContent = img.alt || "";
        lightbox.classList.add("is-open");
      });
    });

    if (lightboxClose) lightboxClose.addEventListener("click", close);
    lightbox.addEventListener("click", (e) => {
      if (e.target === lightbox) close();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") close();
    });
  }

  // Live latest release version tag from GitHub API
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
      .catch(() => {});
  }

  // Milestone status filter (roadmap.html)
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

  // Copy JSON helper (plugins.html)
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
      } catch {}
    });
  });
})();
