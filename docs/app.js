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

  // 2. Interactive desktop showcase category filter (index.html)
  const catButtons = document.querySelectorAll("[data-win-cat]");
  const demoRows = document.querySelectorAll("[data-win-row]");
  if (catButtons.length > 0 && demoRows.length > 0) {
    catButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        const cat = btn.getAttribute("data-win-cat");
        catButtons.forEach((b) => b.classList.remove("is-active"));
        btn.classList.add("is-active");
        demoRows.forEach((row) => {
          const rowCat = row.getAttribute("data-win-row");
          row.style.display = cat === "all" || rowCat === cat ? "" : "none";
        });
      });
    });
  }

  // 3. Subtle live transfer speed readout in the showcase status bar
  const liveRateEl = document.getElementById("demo-live-rate");
  if (liveRateEl) {
    const rates = ["31.0 MB/s", "32.4 MB/s", "29.8 MB/s", "33.1 MB/s", "31.6 MB/s"];
    let idx = 0;
    setInterval(() => {
      idx = (idx + 1) % rates.length;
      liveRateEl.textContent = rates[idx];
    }, 2400);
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
