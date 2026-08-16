(function () {
  "use strict";

  const { loadSettings, saveSettings, DEFAULT_SETTINGS } = self.AIDetectorConstants;

  const els = {
    highlightEnabled: document.getElementById("highlight-enabled"),
    watermarkEnabled: document.getElementById("watermark-enabled"),
    sensitivity: document.getElementById("sensitivity"),
    sensitivityValue: document.getElementById("sensitivity-value"),
    minWords: document.getElementById("min-words"),
    minWordsValue: document.getElementById("min-words-value"),
    highlightColor: document.getElementById("highlight-color"),
    watermarkText: document.getElementById("watermark-text"),
    watermarkColor: document.getElementById("watermark-color"),
    watermarkOpacity: document.getElementById("watermark-opacity"),
    watermarkOpacityValue: document.getElementById("watermark-opacity-value"),
    watermarkFont: document.getElementById("watermark-font"),
    watermarkFontValue: document.getElementById("watermark-font-value"),
    watermarkStamp: document.getElementById("watermark-stamp"),
    preview: document.getElementById("watermark-preview"),
    excludeInput: document.getElementById("exclude-input"),
    excludeAddBtn: document.getElementById("exclude-add-btn"),
    excludeList: document.getElementById("exclude-list"),
    resetBtn: document.getElementById("reset-btn"),
    toast: document.getElementById("toast"),
    modelStatus: document.getElementById("model-status"),
    modelStatusDetail: document.getElementById("model-status-detail"),
    useLocalModel: document.getElementById("use-local-model"),
  };

  let settings = null;
  let toastTimer = null;

  function showToast() {
    els.toast.classList.add("visible");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => els.toast.classList.remove("visible"), 1400);
  }

  function normalizeHostname(input) {
    let v = (input || "").trim().toLowerCase();
    if (!v) return null;
    v = v.replace(/^[a-z]+:\/\//, "").split("/")[0];
    return v || null;
  }

  function renderExcludeList() {
    els.excludeList.innerHTML = "";
    for (const host of settings.siteExcludeList || []) {
      const li = document.createElement("li");
      li.className = "exclude-item";
      const span = document.createElement("span");
      span.textContent = host;
      const btn = document.createElement("button");
      btn.className = "exclude-remove";
      btn.textContent = "×";
      btn.title = `Remove ${host}`;
      btn.addEventListener("click", async () => {
        settings = await saveSettings({
          siteExcludeList: settings.siteExcludeList.filter((h) => h !== host),
        });
        renderExcludeList();
        showToast();
      });
      li.appendChild(span);
      li.appendChild(btn);
      els.excludeList.appendChild(li);
    }
  }

  function drawPreview() {
    const canvas = els.preview;
    const ctx = canvas.getContext("2d");
    const width = canvas.width;
    const height = canvas.height;

    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, width, height);

    const opacity = Number(els.watermarkOpacity.value) / 100;
    const fontSize = Number(els.watermarkFont.value) * 0.55;
    const text = els.watermarkText.value || DEFAULT_SETTINGS.watermarkText;

    ctx.save();
    ctx.globalAlpha = opacity;
    ctx.fillStyle = els.watermarkColor.value;
    ctx.font = `700 ${fontSize}px -apple-system, Arial, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    const diag = Math.sqrt(width * width + height * height);
    ctx.translate(width / 2, height / 2);
    ctx.rotate(-Math.PI / 6);

    const stepX = Math.max(90, fontSize * (text.length * 0.42 + 4));
    const stepY = Math.max(50, fontSize * 3.4);

    for (let y = -diag; y <= diag; y += stepY) {
      for (let x = -diag; x <= diag; x += stepX) {
        ctx.fillText(text, x, y);
      }
    }
    ctx.restore();

    if (els.watermarkStamp.checked) {
      ctx.save();
      ctx.globalAlpha = Math.min(1, opacity * 4 + 0.35);
      ctx.fillStyle = els.watermarkColor.value;
      ctx.font = `600 10px -apple-system, Arial, sans-serif`;
      ctx.textAlign = "left";
      ctx.textBaseline = "bottom";
      ctx.fillText(`Scanned by AI Detector · ${new Date().toLocaleDateString()}`, 8, height - 6);
      ctx.restore();
    }
  }

  function populate() {
    els.highlightEnabled.checked = !!settings.highlightEnabled;
    els.watermarkEnabled.checked = !!settings.watermarkPdfEnabled;
    els.sensitivity.value = settings.sensitivity;
    els.sensitivityValue.textContent = settings.sensitivity;
    els.minWords.value = settings.minWords;
    els.minWordsValue.textContent = settings.minWords;
    els.highlightColor.value = settings.highlightColor;
    els.watermarkText.value = settings.watermarkText;
    els.watermarkColor.value = settings.watermarkColor;
    els.watermarkOpacity.value = Math.round(settings.watermarkOpacity * 100);
    els.watermarkOpacityValue.textContent = els.watermarkOpacity.value;
    els.watermarkFont.value = settings.watermarkFontSize;
    els.watermarkFontValue.textContent = settings.watermarkFontSize;
    els.watermarkStamp.checked = !!settings.watermarkShowStamp;
    els.useLocalModel.checked = !!settings.useLocalModel;
    renderExcludeList();
    drawPreview();
  }

  const MODEL_STATUS_LABELS = {
    idle: "Not loaded yet",
    loading: "Loading…",
    ready: "Ready",
    unavailable: "Not installed",
    error: "Error",
  };

  async function refreshModelStatus() {
    const client = self.AIDetectorModelClient;
    if (!client) {
      els.modelStatus.textContent = "Unavailable";
      return;
    }
    els.modelStatus.textContent = "Checking…";
    const res = await client.checkStatus(true);
    els.modelStatus.textContent = MODEL_STATUS_LABELS[res.status] || res.status;
    if (res.status === "unavailable" || res.status === "error") {
      els.modelStatusDetail.textContent =
        "No model found in model/weights/detector/ — see model/README.md to add one. The heuristic keeps working either way.";
    } else if (res.status === "ready") {
      els.modelStatusDetail.textContent =
        "Scores are blended with the heuristic and shown as “local model” in tooltips.";
    } else {
      els.modelStatusDetail.textContent = "";
    }
  }

  function bind() {
    els.highlightEnabled.addEventListener("change", () =>
      persist({ highlightEnabled: els.highlightEnabled.checked })
    );
    els.watermarkEnabled.addEventListener("change", () =>
      persist({ watermarkPdfEnabled: els.watermarkEnabled.checked })
    );
    els.useLocalModel.addEventListener("change", () => {
      persist({ useLocalModel: els.useLocalModel.checked });
      refreshModelStatus();
    });

    els.sensitivity.addEventListener("input", () => {
      els.sensitivityValue.textContent = els.sensitivity.value;
    });
    els.sensitivity.addEventListener("change", () =>
      persist({ sensitivity: Number(els.sensitivity.value) })
    );

    els.minWords.addEventListener("input", () => {
      els.minWordsValue.textContent = els.minWords.value;
    });
    els.minWords.addEventListener("change", () =>
      persist({ minWords: Number(els.minWords.value) })
    );

    els.highlightColor.addEventListener("input", () =>
      persist({ highlightColor: els.highlightColor.value })
    );

    els.watermarkText.addEventListener("input", () => {
      drawPreview();
    });
    els.watermarkText.addEventListener("change", () =>
      persist({ watermarkText: els.watermarkText.value || DEFAULT_SETTINGS.watermarkText })
    );

    els.watermarkColor.addEventListener("input", () => {
      drawPreview();
      persist({ watermarkColor: els.watermarkColor.value }, true);
    });

    els.watermarkOpacity.addEventListener("input", () => {
      els.watermarkOpacityValue.textContent = els.watermarkOpacity.value;
      drawPreview();
    });
    els.watermarkOpacity.addEventListener("change", () =>
      persist({ watermarkOpacity: Number(els.watermarkOpacity.value) / 100 })
    );

    els.watermarkFont.addEventListener("input", () => {
      els.watermarkFontValue.textContent = els.watermarkFont.value;
      drawPreview();
    });
    els.watermarkFont.addEventListener("change", () =>
      persist({ watermarkFontSize: Number(els.watermarkFont.value) })
    );

    els.watermarkStamp.addEventListener("change", () => {
      drawPreview();
      persist({ watermarkShowStamp: els.watermarkStamp.checked });
    });

    els.excludeAddBtn.addEventListener("click", addExcludeHost);
    els.excludeInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") addExcludeHost();
    });

    els.resetBtn.addEventListener("click", async () => {
      if (!confirm("Reset all settings to their defaults?")) return;
      settings = await saveSettings(DEFAULT_SETTINGS);
      populate();
      showToast();
    });
  }

  let saveDebounce = null;
  function persist(partial, quiet) {
    clearTimeout(saveDebounce);
    saveDebounce = setTimeout(async () => {
      settings = await saveSettings(partial);
      if (!quiet) showToast();
    }, 150);
  }

  async function addExcludeHost() {
    const host = normalizeHostname(els.excludeInput.value);
    if (!host) return;
    const list = new Set(settings.siteExcludeList || []);
    list.add(host);
    settings = await saveSettings({ siteExcludeList: Array.from(list) });
    els.excludeInput.value = "";
    renderExcludeList();
    showToast();
  }

  async function init() {
    settings = await loadSettings();
    populate();
    bind();
    refreshModelStatus();
  }

  init();
})();
