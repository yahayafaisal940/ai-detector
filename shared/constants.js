// Shared defaults and helpers used across popup, options, content script,
// background service worker, and the PDF viewer.
//
// Loaded as a classic (non-module) script everywhere so the same file works
// in the content script's isolated world, the classic background service
// worker (via importScripts), and extension pages (via a plain <script> tag
// placed before any type="module" scripts that need it).
(function (root) {
  "use strict";

  const STORAGE_KEY = "aiDetectorSettings";

  const DEFAULT_SETTINGS = {
    // Master switches
    highlightEnabled: true,
    watermarkPdfEnabled: true,

    // Detection
    sensitivity: 55, // 0-100, lower = flag more text, higher = flag less (stricter)
    minWords: 12, // ignore blocks/paragraphs shorter than this

    // Highlight appearance
    highlightColor: "#7C5CEF",

    // Watermark appearance (applies to PDFs rendered in the built-in viewer)
    watermarkText: "AI DETECTOR — REVIEWED",
    watermarkOpacity: 0.12,
    watermarkColor: "#432EA3",
    watermarkFontSize: 26, // px, at 100% PDF zoom
    watermarkShowStamp: true, // small corner stamp with domain/date

    // Sites to never scan (hostnames, e.g. "mail.google.com")
    siteExcludeList: [],

    // Optional local ML classifier (off by default: it does nothing unless
    // model weights have been placed in model/weights/detector/ — see
    // model/README.md). When on and the model is available, its score is
    // blended with the heuristic score rather than fully replacing it.
    useLocalModel: false,
  };

  function clampSensitivity(value) {
    const n = Number(value);
    if (Number.isNaN(n)) return DEFAULT_SETTINGS.sensitivity;
    return Math.min(100, Math.max(0, n));
  }

  // Converts the 0-100 "sensitivity" UI value into a 0-1 score threshold
  // used by the detector. Higher sensitivity number = lower bar = more
  // paragraphs flagged (matches the intuitive meaning of a "sensitivity"
  // slider); lower sensitivity = stricter = only very confident matches
  // get flagged.
  function sensitivityToThreshold(sensitivity) {
    const s = clampSensitivity(sensitivity);
    return 0.82 - (s / 100) * 0.6; // 0 -> 0.82, 100 -> 0.22
  }

  async function loadSettings() {
    const stored = await chrome.storage.sync.get(STORAGE_KEY);
    return Object.assign({}, DEFAULT_SETTINGS, stored[STORAGE_KEY] || {});
  }

  async function saveSettings(partial) {
    const current = await loadSettings();
    const next = Object.assign({}, current, partial);
    await chrome.storage.sync.set({ [STORAGE_KEY]: next });
    return next;
  }

  root.AIDetectorConstants = {
    STORAGE_KEY,
    DEFAULT_SETTINGS,
    clampSensitivity,
    sensitivityToThreshold,
    loadSettings,
    saveSettings,
  };
})(typeof self !== "undefined" ? self : this);
