// Shared ThreadLink documentation site behavior
(function () {
  const currentFile = (location.pathname.split("/").pop() || "index.html").toLowerCase();
  document.querySelectorAll(".nav-links a").forEach((link) => {
    const href = (link.getAttribute("href") || "").toLowerCase();
    if (href === currentFile) {
      link.classList.add("is-active");
    }
  });

  // Sample milestone status filter (used on roadmap.html)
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

  // Sample copy button helper (used on plugins.html)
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
        // Ignore clipboard errors in restricted file:// contexts
      }
    });
  });
})();
