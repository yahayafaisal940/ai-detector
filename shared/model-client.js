// Thin client for the optional local ML classifier that runs in the
// offscreen document (see offscreen/offscreen.js). Off by default and does
// nothing unless model/weights/detector/ has been populated (see
// model/README.md) and the user turns it on in Settings. Every caller must
// treat a null/failed score as "fall back to the heuristic" — this client
// never throws.
(function (root) {
  "use strict";

  let statusPromise = null;

  async function checkStatus(force) {
    if (!force && statusPromise) return statusPromise;
    statusPromise = chrome.runtime
      .sendMessage({ type: "AI_MODEL_STATUS" })
      .then((res) => res || { status: "unavailable" })
      .catch(() => ({ status: "unavailable" }));
    return statusPromise;
  }

  async function scoreWithModel(text) {
    try {
      const res = await chrome.runtime.sendMessage({ type: "AI_MODEL_SCORE", text });
      return res && res.ok ? res.score : null;
    } catch {
      return null;
    }
  }

  // The model (when available) is far more accurate than the phrase-bank
  // heuristic, so it dominates the blend; the heuristic still contributes a
  // little so obvious chatbot-leakage phrases etc. aren't ever fully
  // discarded just because the classifier is unsure.
  function blend(heuristicScore, modelScore) {
    if (modelScore === null || modelScore === undefined) return heuristicScore;
    return modelScore * 0.85 + heuristicScore * 0.15;
  }

  root.AIDetectorModelClient = { checkStatus, scoreWithModel, blend };
})(typeof self !== "undefined" ? self : this);
