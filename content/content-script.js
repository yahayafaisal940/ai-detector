// Scans the page for block-level text (paragraphs, list items, table
// cells, etc.), scores each block with the shared heuristic engine, and
// highlights the ones that look likely to be AI-written.
(function () {
  "use strict";

  const { loadSettings, sensitivityToThreshold } = self.AIDetectorConstants;
  const { analyzeText } = self.AIDetectorEngine;

  const BLOCK_SELECTOR =
    "p, li, blockquote, dd, figcaption, td, th, pre:not(:has(code)), summary";
  const SCANNED_ATTR = "data-ai-detector-scanned";

  let settings = null;
  let threshold = 0.49;
  let stats = { total: 0, flagged: 0 };
  let scanScheduled = false;
  let toastEl = null;
  let toastTimer = null;

  function hostnameExcluded(list) {
    const host = location.hostname;
    return (list || []).some((entry) => {
      const e = entry.trim().toLowerCase();
      if (!e) return false;
      return host === e || host.endsWith("." + e);
    });
  }

  function isVisible(el) {
    if (el.offsetParent === null) {
      const cs = getComputedStyle(el);
      if (cs.position !== "fixed") return false;
    }
    return true;
  }

  function collectText(el) {
    return el.textContent.replace(/\s+/g, " ").trim();
  }

  function applyHighlight(el, result) {
    if (getComputedStyle(el).position === "static") {
      el.style.position = "relative";
      el.dataset.aiDetectorRepositioned = "1";
    }
    el.classList.add("ai-detector-flagged");
    el.style.setProperty("--ai-detector-border", settings.highlightColor);
    el.style.setProperty("--ai-detector-bg", hexToRgba(settings.highlightColor, 0.14));
    el.style.setProperty("--ai-detector-bg-hover", hexToRgba(settings.highlightColor, 0.24));

    const pct = Math.round(result.score * 100);
    const reasonText = result.reasons.map((r) => r.label).join(", ");
    if (!el.title) {
      el.title = `Likely AI-written (heuristic estimate, ${pct}%)` + (reasonText ? `\nSignals: ${reasonText}` : "");
    }

    const badge = document.createElement("span");
    badge.className = "ai-detector-badge";
    badge.textContent = `AI ${pct}%`;
    el.appendChild(badge);
  }

  function hexToRgba(hex, alpha) {
    const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex || "");
    if (!m) return `rgba(124, 92, 239, ${alpha})`;
    const r = parseInt(m[1], 16);
    const g = parseInt(m[2], 16);
    const b = parseInt(m[3], 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }

  function scanNow() {
    scanScheduled = false;
    if (!settings || !settings.highlightEnabled) return;

    const candidates = Array.from(
      document.querySelectorAll(`${BLOCK_SELECTOR}:not([${SCANNED_ATTR}])`)
    ).filter((el) => !el.closest("[contenteditable], textarea, script, style, noscript, svg"));

    if (candidates.length === 0) return;

    // Keep only leaf-most candidates so nested matches (e.g. <li><p>) don't
    // get double-counted or double-styled.
    const leafCandidates = candidates.filter(
      (el) => !candidates.some((other) => other !== el && el.contains(other))
    );

    for (const el of leafCandidates) {
      el.setAttribute(SCANNED_ATTR, "1");
      if (!isVisible(el)) continue;

      const text = collectText(el);
      const result = analyzeText(text);
      if (result.words < settings.minWords) continue;

      stats.total++;
      if (result.score >= threshold) {
        stats.flagged++;
        applyHighlight(el, result);
      }
    }

    reportStats();
  }

  function scheduleScan(delay) {
    if (scanScheduled) return;
    scanScheduled = true;
    setTimeout(scanNow, delay);
  }

  function reportStats() {
    chrome.runtime.sendMessage({
      type: "AI_DETECTOR_STATS",
      stats: { total: stats.total, flagged: stats.flagged },
    }).catch(() => {});
    showToast();
  }

  function showToast() {
    if (stats.flagged === 0) return;
    if (!toastEl) {
      toastEl = document.createElement("div");
      toastEl.className = "ai-detector-stats-toast";
      toastEl.innerHTML = `<span class="ai-detector-dot"></span><span class="ai-detector-toast-text"></span>`;
      document.documentElement.appendChild(toastEl);
    }
    toastEl.querySelector(".ai-detector-toast-text").textContent =
      `${stats.flagged} of ${stats.total} block${stats.total === 1 ? "" : "s"} flagged as likely AI-written`;
    toastEl.classList.add("ai-detector-visible");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      if (toastEl) toastEl.classList.remove("ai-detector-visible");
    }, 3200);
  }

  function isOwnMutation(mutations) {
    return mutations.every((m) => {
      const nodes = [...m.addedNodes, ...m.removedNodes];
      return nodes.every(
        (n) => n.nodeType === 1 && n.classList && n.classList.contains("ai-detector-badge")
      );
    });
  }

  function observeMutations() {
    const observer = new MutationObserver((mutations) => {
      if (isOwnMutation(mutations)) return;
      scheduleScan(900);
    });
    observer.observe(document.body, { childList: true, subtree: true });
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg && msg.type === "AI_DETECTOR_GET_STATS") {
      sendResponse({ stats });
    } else if (msg && msg.type === "AI_DETECTOR_SETTINGS_CHANGED") {
      init(true);
    }
    return true;
  });

  async function init(force) {
    settings = await loadSettings();
    threshold = sensitivityToThreshold(settings.sensitivity);

    if (force) {
      // Settings changed live: clear previous state and rescan from scratch.
      document.querySelectorAll(`[${SCANNED_ATTR}]`).forEach((el) => {
        el.removeAttribute(SCANNED_ATTR);
        el.classList.remove("ai-detector-flagged");
        el.querySelectorAll(".ai-detector-badge").forEach((b) => b.remove());
        if (el.dataset.aiDetectorRepositioned) {
          el.style.position = "";
          delete el.dataset.aiDetectorRepositioned;
        }
      });
      stats = { total: 0, flagged: 0 };
    }

    if (!settings.highlightEnabled || hostnameExcluded(settings.siteExcludeList)) {
      reportStats();
      return;
    }

    scanNow();
    if (!force) observeMutations();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => init(false));
  } else {
    init(false);
  }
})();
