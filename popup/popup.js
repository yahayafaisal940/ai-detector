(function () {
  "use strict";

  const { loadSettings, saveSettings } = self.AIDetectorConstants;

  const els = {
    toggleHighlight: document.getElementById("toggle-highlight"),
    toggleWatermark: document.getElementById("toggle-watermark"),
    sensitivity: document.getElementById("sensitivity"),
    sensitivityValue: document.getElementById("sensitivity-value"),
    pageHint: document.getElementById("page-hint"),
    statsSection: document.getElementById("stats-section"),
    statsFlagged: document.getElementById("stats-flagged"),
    statsTotal: document.getElementById("stats-total"),
    rescanBtn: document.getElementById("rescan-btn"),
    excludeBtn: document.getElementById("exclude-btn"),
    optionsBtn: document.getElementById("options-btn"),
  };

  let settings = null;
  let activeTab = null;
  let hostname = null;

  function sensitivityLabel(v) {
    if (v <= 33) return "Strict";
    if (v <= 66) return "Balanced";
    return "Loose";
  }

  function isScannablePage(tab) {
    return !!tab && !!tab.url && /^https?:\/\//.test(tab.url);
  }

  function isOurPdfViewer(tab) {
    return !!tab && !!tab.url && tab.url.startsWith(chrome.runtime.getURL("pdf-viewer/viewer.html"));
  }

  async function refreshStats() {
    if (!isScannablePage(activeTab)) {
      els.statsSection.hidden = true;
      return;
    }
    try {
      const res = await chrome.tabs.sendMessage(activeTab.id, { type: "AI_DETECTOR_GET_STATS" });
      if (res && res.stats) {
        els.statsFlagged.textContent = res.stats.flagged;
        els.statsTotal.textContent = res.stats.total;
        els.statsSection.hidden = res.stats.total === 0;
      }
    } catch {
      els.statsSection.hidden = true;
    }
  }

  function updateExcludeButton() {
    if (!hostname) {
      els.excludeBtn.hidden = true;
      return;
    }
    const excluded = (settings.siteExcludeList || []).includes(hostname);
    els.excludeBtn.textContent = excluded
      ? `Re-enable on ${hostname}`
      : `Never scan ${hostname}`;
  }

  async function init() {
    settings = await loadSettings();
    [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });

    els.toggleHighlight.checked = !!settings.highlightEnabled;
    els.toggleWatermark.checked = !!settings.watermarkPdfEnabled;
    els.sensitivity.value = settings.sensitivity;
    els.sensitivityValue.textContent = sensitivityLabel(settings.sensitivity);

    if (isOurPdfViewer(activeTab)) {
      els.pageHint.textContent = "This PDF tab uses these settings automatically";
    } else if (!isScannablePage(activeTab)) {
      els.pageHint.textContent = "Not available on this page";
    } else {
      try {
        hostname = new URL(activeTab.url).hostname;
      } catch {
        hostname = null;
      }
      updateExcludeButton();
      refreshStats();
    }

    if (!isScannablePage(activeTab)) {
      els.excludeBtn.hidden = true;
    }

    bindEvents();
  }

  function bindEvents() {
    els.toggleHighlight.addEventListener("change", async () => {
      settings = await saveSettings({ highlightEnabled: els.toggleHighlight.checked });
      setTimeout(refreshStats, 400);
    });

    els.toggleWatermark.addEventListener("change", async () => {
      settings = await saveSettings({ watermarkPdfEnabled: els.toggleWatermark.checked });
    });

    els.sensitivity.addEventListener("input", () => {
      els.sensitivityValue.textContent = sensitivityLabel(Number(els.sensitivity.value));
    });
    els.sensitivity.addEventListener("change", async () => {
      settings = await saveSettings({ sensitivity: Number(els.sensitivity.value) });
      setTimeout(refreshStats, 400);
    });

    els.rescanBtn.addEventListener("click", async () => {
      if (!activeTab) return;
      try {
        await chrome.tabs.sendMessage(activeTab.id, { type: "AI_DETECTOR_SETTINGS_CHANGED" });
        setTimeout(refreshStats, 500);
      } catch {
        /* no content script on this tab */
      }
    });

    els.excludeBtn.addEventListener("click", async () => {
      if (!hostname) return;
      const list = new Set(settings.siteExcludeList || []);
      if (list.has(hostname)) list.delete(hostname);
      else list.add(hostname);
      settings = await saveSettings({ siteExcludeList: Array.from(list) });
      updateExcludeButton();
      setTimeout(refreshStats, 400);
    });

    els.optionsBtn.addEventListener("click", () => {
      chrome.runtime.openOptionsPage();
    });
  }

  init();
})();
