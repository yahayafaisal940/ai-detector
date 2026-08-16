import * as pdfjsLib from "../lib/pdfjs/pdf.min.mjs";

const { loadSettings, saveSettings, sensitivityToThreshold } = self.AIDetectorConstants;
const { analyzeText } = self.AIDetectorEngine;

pdfjsLib.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL("lib/pdfjs/pdf.worker.min.mjs");

const els = {
  container: document.getElementById("viewer-container"),
  statusPanel: document.getElementById("status-panel"),
  statusText: document.getElementById("status-text"),
  pagesRoot: document.getElementById("pages-root"),
  docTitle: document.getElementById("doc-title"),
  docStats: document.getElementById("doc-stats"),
  pageInput: document.getElementById("page-input"),
  pageCount: document.getElementById("page-count"),
  prevPage: document.getElementById("prev-page"),
  nextPage: document.getElementById("next-page"),
  zoomIn: document.getElementById("zoom-in"),
  zoomOut: document.getElementById("zoom-out"),
  zoomLevel: document.getElementById("zoom-level"),
  toggleHighlight: document.getElementById("toggle-highlight"),
  toggleWatermark: document.getElementById("toggle-watermark"),
  downloadLink: document.getElementById("download-link"),
};

const state = {
  fileUrl: null,
  pdfDoc: null,
  scale: 1.25,
  threshold: 0.49,
  settings: null,
  rendered: new Set(),
  wrappers: [],
  currentPage: 1,
  stats: { totalParagraphs: 0, flaggedParagraphs: 0 },
  docParaWordCounts: [],
};

// Bulk AI-generated multi-paragraph documents (the "108 paragraphs" case)
// often have suspiciously uniform paragraph lengths — human writers vary a
// lot more, mixing short and long paragraphs. This is independent of any
// specific wording, so it helps on well-written AI text that doesn't lean
// on stock phrasing. Returns a small additive score bonus (0-0.18),
// computed across all paragraphs scored so far in the document.
function documentUniformityBonus(counts) {
  if (counts.length < 6) return 0;
  const mean = counts.reduce((a, b) => a + b, 0) / counts.length;
  if (mean === 0) return 0;
  const variance = counts.reduce((a, b) => a + (b - mean) ** 2, 0) / counts.length;
  const cov = Math.sqrt(variance) / mean;
  const raw = Math.max(0, Math.min(1, (0.45 - cov) / 0.3));
  const confidence = Math.min(1, (counts.length - 6) / 20 + 0.5);
  return raw * 0.18 * confidence;
}

function extractFileUrl() {
  const href = location.href;
  const marker = "file=";
  const idx = href.indexOf(marker);
  if (idx === -1) return null;
  return href.slice(idx + marker.length);
}

function filenameFromUrl(url) {
  try {
    const u = new URL(url);
    const last = u.pathname.split("/").filter(Boolean).pop();
    return decodeURIComponent(last || u.hostname || "document.pdf");
  } catch {
    return "document.pdf";
  }
}

function showError(message, detail) {
  els.statusPanel.classList.add("error");
  els.statusPanel.hidden = false;
  els.pagesRoot.hidden = true;
  els.statusText.innerHTML = `<strong>${escapeHtml(message)}</strong>` + (detail ? `<div style="margin-top:8px;font-size:12px">${escapeHtml(detail)}</div>` : "");
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function hexToRgba(hex, alpha) {
  const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex || "");
  if (!m) return `rgba(124, 92, 239, ${alpha})`;
  const r = parseInt(m[1], 16), g = parseInt(m[2], 16), b = parseInt(m[3], 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

async function init() {
  const fileUrl = extractFileUrl();
  if (!fileUrl) {
    showError("No PDF file specified.");
    return;
  }
  state.fileUrl = fileUrl;

  const filename = filenameFromUrl(fileUrl);
  document.title = filename;
  els.docTitle.textContent = filename;
  els.docTitle.title = fileUrl;
  els.downloadLink.href = fileUrl;
  els.downloadLink.setAttribute("download", filename);

  state.settings = await loadSettings();
  state.threshold = sensitivityToThreshold(state.settings.sensitivity);
  els.toggleHighlight.checked = !!state.settings.highlightEnabled;
  els.toggleWatermark.checked = !!state.settings.watermarkPdfEnabled;

  bindToolbar();
  bindMessages();

  try {
    const loadingTask = pdfjsLib.getDocument({
      url: fileUrl,
      cMapUrl: chrome.runtime.getURL("lib/pdfjs/cmaps/"),
      cMapPacked: true,
      standardFontDataUrl: chrome.runtime.getURL("lib/pdfjs/standard_fonts/"),
    });
    loadingTask.onProgress = (p) => {
      if (p.total) {
        els.statusText.textContent = `Loading PDF… ${Math.round((p.loaded / p.total) * 100)}%`;
      }
    };
    state.pdfDoc = await loadingTask.promise;
  } catch (err) {
    console.error(err);
    const isFile = fileUrl.startsWith("file://");
    showError(
      "Couldn't load this PDF.",
      isFile
        ? "If this is a local file, enable \"Allow access to file URLs\" for this extension in chrome://extensions, then reload the page."
        : String(err && err.message ? err.message : err)
    );
    return;
  }

  els.pageCount.textContent = state.pdfDoc.numPages;
  els.pageInput.max = state.pdfDoc.numPages;

  await buildPagePlaceholders();

  els.statusPanel.hidden = true;
  els.pagesRoot.hidden = false;

  observeVisiblePages();
  els.container.addEventListener("scroll", onScroll, { passive: true });
}

async function buildPagePlaceholders() {
  const frag = document.createDocumentFragment();
  for (let n = 1; n <= state.pdfDoc.numPages; n++) {
    const page = await state.pdfDoc.getPage(n);
    const viewport = page.getViewport({ scale: state.scale });

    const wrapper = document.createElement("div");
    wrapper.className = "pdf-page";
    wrapper.dataset.pageNumber = String(n);
    wrapper.style.width = `${viewport.width}px`;
    wrapper.style.height = `${viewport.height}px`;

    const canvas = document.createElement("canvas");
    canvas.className = "pdf-page-canvas";
    wrapper.appendChild(canvas);

    const textLayer = document.createElement("div");
    textLayer.className = "pdf-text-layer";
    wrapper.appendChild(textLayer);

    const wmCanvas = document.createElement("canvas");
    wmCanvas.className = "pdf-watermark-canvas";
    wrapper.appendChild(wmCanvas);

    const pageNumLabel = document.createElement("div");
    pageNumLabel.className = "pdf-page-number";
    pageNumLabel.textContent = String(n);
    wrapper.appendChild(pageNumLabel);

    frag.appendChild(wrapper);
    state.wrappers.push(wrapper);
  }
  els.pagesRoot.appendChild(frag);
}

let intersectionObserver = null;

function observeVisiblePages() {
  if (intersectionObserver) intersectionObserver.disconnect();
  intersectionObserver = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          const n = Number(entry.target.dataset.pageNumber);
          renderPage(n);
        }
      }
    },
    { root: els.container, rootMargin: "600px 0px 600px 0px" }
  );
  state.wrappers.forEach((w) => intersectionObserver.observe(w));
}

async function renderPage(pageNum, force) {
  if (!force && state.rendered.has(pageNum)) return;
  state.rendered.add(pageNum);

  const wrapper = state.wrappers[pageNum - 1];
  const page = await state.pdfDoc.getPage(pageNum);
  const viewport = page.getViewport({ scale: state.scale });
  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);

  wrapper.style.width = `${viewport.width}px`;
  wrapper.style.height = `${viewport.height}px`;

  const canvas = wrapper.querySelector(".pdf-page-canvas");

  // A zoom change can re-trigger this page while a previous render is
  // still in flight; pdf.js throws if render() is called again before the
  // prior task finishes, so cancel it first.
  if (wrapper._renderTask) {
    wrapper._renderTask.cancel();
  }

  canvas.width = Math.floor(viewport.width * dpr);
  canvas.height = Math.floor(viewport.height * dpr);
  canvas.style.width = `${viewport.width}px`;
  canvas.style.height = `${viewport.height}px`;
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  const renderTask = page.render({ canvasContext: ctx, viewport });
  wrapper._renderTask = renderTask;
  try {
    await renderTask.promise;
  } catch (err) {
    if (err && err.name === "RenderingCancelledException") return;
    throw err;
  } finally {
    if (wrapper._renderTask === renderTask) wrapper._renderTask = null;
  }

  const textLayerDiv = wrapper.querySelector(".pdf-text-layer");
  textLayerDiv.innerHTML = "";
  textLayerDiv.style.width = `${viewport.width}px`;
  textLayerDiv.style.height = `${viewport.height}px`;

  const textContent = await page.getTextContent();
  const textLayer = new pdfjsLib.TextLayer({ textContentSource: textContent, container: textLayerDiv, viewport });
  await textLayer.render();

  if (state.settings.highlightEnabled) {
    highlightTextLayer(textLayerDiv, wrapper);
  }

  const wmCanvas = wrapper.querySelector(".pdf-watermark-canvas");
  wmCanvas.width = canvas.width;
  wmCanvas.height = canvas.height;
  wmCanvas.style.width = `${viewport.width}px`;
  wmCanvas.style.height = `${viewport.height}px`;
  const wmCtx = wmCanvas.getContext("2d");
  wmCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  wmCtx.clearRect(0, 0, viewport.width, viewport.height);
  if (state.settings.watermarkPdfEnabled) {
    drawWatermark(wmCtx, viewport.width, viewport.height);
  }
}

function highlightTextLayer(textLayerDiv, wrapper) {
  wrapper.querySelectorAll(".pdf-page-badge").forEach((b) => b.remove());

  const spans = Array.from(textLayerDiv.children).filter((n) => n.tagName === "SPAN" && n.textContent.trim());
  if (spans.length === 0) return;

  const layerRect = textLayerDiv.getBoundingClientRect();
  const items = spans.map((span) => {
    const r = span.getBoundingClientRect();
    return {
      span,
      top: r.top - layerRect.top,
      bottom: r.bottom - layerRect.top,
      left: r.left - layerRect.left,
      right: r.right - layerRect.left,
      height: r.height,
      text: span.textContent,
    };
  });

  // Group spans into visual lines (similar vertical center).
  const lines = [];
  for (const item of items) {
    const centerY = (item.top + item.bottom) / 2;
    let line = lines.find((l) => Math.abs(l.centerY - centerY) < Math.max(2, item.height * 0.4));
    if (!line) {
      line = { centerY, top: item.top, bottom: item.bottom, left: item.left, items: [] };
      lines.push(line);
    }
    line.items.push(item);
    line.top = Math.min(line.top, item.top);
    line.bottom = Math.max(line.bottom, item.bottom);
    line.left = Math.min(line.left, item.left);
  }
  lines.sort((a, b) => a.top - b.top);
  lines.forEach((l) => l.items.sort((a, b) => a.left - b.left));

  const avgLineHeight =
    lines.reduce((sum, l) => sum + (l.bottom - l.top), 0) / Math.max(1, lines.length);

  // Group consecutive lines into paragraphs based on vertical gap. Rather
  // than a fixed fraction of glyph height (fragile: real documents vary a
  // lot in leading/space-after, and glyph bounding-box height itself
  // varies with ascenders/descenders), use the page's own gap distribution:
  // the median line-to-line gap is "normal" spacing for this document, and
  // a paragraph break is a gap that clearly exceeds it.
  const gaps = [];
  for (let i = 1; i < lines.length; i++) {
    gaps.push(lines[i].top - lines[i - 1].bottom);
  }
  let breakThreshold = avgLineHeight * 0.9;
  if (gaps.length >= 4) {
    const sorted = [...gaps].sort((a, b) => a - b);
    const medianGap = sorted[Math.floor(sorted.length / 2)];
    breakThreshold = Math.max(medianGap + avgLineHeight * 0.35, avgLineHeight * 0.55);
  }

  const paragraphs = [];
  let current = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const gap = i === 0 ? 0 : gaps[i - 1];
    if (!current || gap > breakThreshold) {
      current = { top: line.top, bottom: line.bottom, left: line.left, lines: [line] };
      paragraphs.push(current);
    } else {
      current.lines.push(line);
      current.bottom = line.bottom;
    }
  }

  // Pass 1: score every paragraph and collect word counts so the
  // document-uniformity bonus below reflects the whole page (and, as more
  // pages render, the whole document so far) before any highlighting happens.
  const scored = [];
  for (const para of paragraphs) {
    const text = para.lines.map((l) => l.items.map((i) => i.text).join(" ")).join(" ").replace(/\s+/g, " ").trim();
    const result = analyzeText(text);
    if (result.words < state.settings.minWords) continue;
    scored.push({ para, result });
    state.docParaWordCounts.push(result.words);
  }

  const uniformityBonus = documentUniformityBonus(state.docParaWordCounts);

  for (const { para, result } of scored) {
    state.stats.totalParagraphs++;
    const finalScore = Math.min(1, result.score + uniformityBonus);
    const uniformityNote = uniformityBonus > 0.02 ? "Document paragraph-length consistency" : "";
    if (finalScore < state.threshold) continue;

    state.stats.flaggedParagraphs++;
    applyParagraphHighlight(para, result, finalScore, wrapper, false, uniformityNote);
  }

  updateStatsDisplay();
  if (state.settings.useLocalModel) refineWithModel(wrapper, scored);
}

function applyParagraphHighlight(para, result, finalScore, wrapper, modelBacked, extraNote) {
  const bg = hexToRgba(state.settings.highlightColor, 0.32);
  for (const line of para.lines) {
    for (const item of line.items) {
      item.span.classList.add("ai-detector-pdf-highlight");
      item.span.style.setProperty("--ai-hl-bg", bg);
    }
  }

  const pct = Math.round(finalScore * 100);
  const reasonText = result.reasons.map((r) => r.label).join(", ");
  const allReasons = [reasonText, extraNote].filter(Boolean).join(", ");
  const label = modelBacked ? "local model" : "heuristic estimate";
  const firstItem = para.lines[0].items[0];
  firstItem.span.title = `Likely AI-written (${label}, ${pct}%)` + (allReasons ? `\nSignals: ${allReasons}` : "");

  if (!para.badgeEl) {
    para.badgeEl = document.createElement("div");
    para.badgeEl.className = "pdf-page-badge";
    para.badgeEl.style.top = `${Math.max(0, para.top - 14)}px`;
    para.badgeEl.style.left = `${Math.max(0, para.left)}px`;
    wrapper.appendChild(para.badgeEl);
  }
  para.badgeEl.textContent = `AI ${pct}%`;
  para.flagged = true;
}

function removeParagraphHighlight(para) {
  for (const line of para.lines) {
    for (const item of line.items) {
      item.span.classList.remove("ai-detector-pdf-highlight");
    }
  }
  if (para.badgeEl) {
    para.badgeEl.remove();
    para.badgeEl = null;
  }
  para.flagged = false;
}

// Best-effort second pass: re-score each paragraph with the local ML model
// (if enabled and actually loaded) and correct the heuristic-only verdict.
// Runs after the page is already rendered and interactive.
async function refineWithModel(wrapper, scored) {
  const client = self.AIDetectorModelClient;
  if (!client || scored.length === 0) return;

  const status = await client.checkStatus();
  if (status.status !== "ready") return;

  let changed = false;
  for (const { para, result } of scored) {
    const modelScore = await client.scoreWithModel(
      para.lines.map((l) => l.items.map((i) => i.text).join(" ")).join(" ")
    );
    if (modelScore === null) continue;

    const blended = client.blend(result.score, modelScore);
    const shouldFlag = blended >= state.threshold;

    if (shouldFlag) {
      const wasFlagged = !!para.flagged;
      applyParagraphHighlight(para, result, blended, wrapper, true);
      if (!wasFlagged) {
        state.stats.flaggedParagraphs++;
        changed = true;
      }
    } else if (para.flagged) {
      removeParagraphHighlight(para);
      state.stats.flaggedParagraphs--;
      changed = true;
    }
  }
  if (changed) updateStatsDisplay();
}

function drawWatermark(ctx, width, height) {
  const s = state.settings;
  ctx.save();
  ctx.globalAlpha = s.watermarkOpacity;
  ctx.fillStyle = s.watermarkColor;
  ctx.font = `700 ${s.watermarkFontSize * state.scale}px -apple-system, Arial, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  const diag = Math.sqrt(width * width + height * height);
  ctx.translate(width / 2, height / 2);
  ctx.rotate(-Math.PI / 6);

  const stepX = Math.max(160, s.watermarkFontSize * state.scale * (s.watermarkText.length * 0.42 + 4));
  const stepY = Math.max(90, s.watermarkFontSize * state.scale * 3.4);

  for (let y = -diag; y <= diag; y += stepY) {
    for (let x = -diag; x <= diag; x += stepX) {
      ctx.fillText(s.watermarkText, x, y);
    }
  }
  ctx.restore();

  if (s.watermarkShowStamp) {
    ctx.save();
    ctx.globalAlpha = Math.min(1, s.watermarkOpacity * 4 + 0.35);
    ctx.fillStyle = s.watermarkColor;
    ctx.font = `600 ${Math.max(9, 9 * state.scale)}px -apple-system, Arial, sans-serif`;
    ctx.textAlign = "left";
    ctx.textBaseline = "bottom";
    const stampText = `Scanned by AI Detector · ${new Date().toLocaleDateString()}`;
    ctx.fillText(stampText, 10, height - 8);
    ctx.restore();
  }
}

function updateStatsDisplay() {
  const { totalParagraphs, flaggedParagraphs } = state.stats;
  els.docStats.textContent = totalParagraphs
    ? `${flaggedParagraphs}/${totalParagraphs} paragraphs flagged`
    : "";
}

async function rerenderAll() {
  state.rendered.clear();
  state.stats = { totalParagraphs: 0, flaggedParagraphs: 0 };
  state.docParaWordCounts = [];
  updateStatsDisplay();

  const containerRect = els.container.getBoundingClientRect();
  for (const wrapper of state.wrappers) {
    const r = wrapper.getBoundingClientRect();
    if (r.bottom >= containerRect.top - 600 && r.top <= containerRect.bottom + 600) {
      const n = Number(wrapper.dataset.pageNumber);
      await renderPage(n, true);
    }
  }
}

function goToPage(n) {
  const clamped = Math.max(1, Math.min(state.pdfDoc.numPages, n));
  const wrapper = state.wrappers[clamped - 1];
  wrapper.scrollIntoView({ behavior: "smooth", block: "start" });
}

let scrollRaf = null;
function onScroll() {
  if (scrollRaf) return;
  scrollRaf = requestAnimationFrame(() => {
    scrollRaf = null;
    const containerRect = els.container.getBoundingClientRect();
    const centerY = containerRect.top + containerRect.height / 3;
    let closest = state.currentPage;
    let closestDist = Infinity;
    for (const wrapper of state.wrappers) {
      const r = wrapper.getBoundingClientRect();
      const dist = Math.abs(r.top - centerY);
      if (dist < closestDist) {
        closestDist = dist;
        closest = Number(wrapper.dataset.pageNumber);
      }
    }
    if (closest !== state.currentPage) {
      state.currentPage = closest;
      els.pageInput.value = String(closest);
    }
  });
}

function bindMessages() {
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg && msg.type === "AI_DETECTOR_SETTINGS_CHANGED") {
      loadSettings().then((settings) => {
        state.settings = settings;
        state.threshold = sensitivityToThreshold(settings.sensitivity);
        els.toggleHighlight.checked = !!settings.highlightEnabled;
        els.toggleWatermark.checked = !!settings.watermarkPdfEnabled;
        rerenderAll();
      });
    }
  });
}

function bindToolbar() {
  els.prevPage.addEventListener("click", () => goToPage(state.currentPage - 1));
  els.nextPage.addEventListener("click", () => goToPage(state.currentPage + 1));
  els.pageInput.addEventListener("change", () => goToPage(Number(els.pageInput.value) || 1));

  els.zoomIn.addEventListener("click", () => setZoom(state.scale + 0.15));
  els.zoomOut.addEventListener("click", () => setZoom(state.scale - 0.15));

  els.toggleHighlight.addEventListener("change", async () => {
    state.settings = await saveSettings({ highlightEnabled: els.toggleHighlight.checked });
    rerenderAll();
  });
  els.toggleWatermark.addEventListener("change", async () => {
    state.settings = await saveSettings({ watermarkPdfEnabled: els.toggleWatermark.checked });
    rerenderAll();
  });
}

function setZoom(newScale) {
  state.scale = Math.max(0.4, Math.min(3, newScale));
  els.zoomLevel.textContent = `${Math.round((state.scale / 1.25) * 100)}%`;
  rerenderAll();
  state.wrappers.forEach(async (wrapper, i) => {
    const n = i + 1;
    if (!state.rendered.has(n)) {
      const page = await state.pdfDoc.getPage(n);
      const viewport = page.getViewport({ scale: state.scale });
      wrapper.style.width = `${viewport.width}px`;
      wrapper.style.height = `${viewport.height}px`;
    }
  });
}

init();
