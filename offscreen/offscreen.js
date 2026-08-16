import { pipeline, env } from "../lib/transformers/transformers.web.min.js";

// Never fetch anything from the network: model weights ship inside the
// extension (model/weights/detector/) or don't exist at all, in which case
// this whole feature quietly reports "unavailable" and callers fall back
// to the local heuristic engine.
env.allowRemoteModels = false;
env.allowLocalModels = true;
env.localModelPath = chrome.runtime.getURL("model/weights/");
env.useBrowserCache = false;

env.backends.onnx.wasm.wasmPaths = {
  mjs: chrome.runtime.getURL("lib/transformers/ort-wasm-simd-threaded.mjs"),
  wasm: chrome.runtime.getURL("lib/transformers/ort-wasm-simd-threaded.wasm"),
};
// Force single-threaded execution: multi-threaded WASM needs
// crossOriginIsolated (COOP/COEP headers), which this offscreen document
// doesn't set up. Single-threaded is slower but works everywhere.
env.backends.onnx.wasm.numThreads = 1;

const MODEL_SUBDIR = "detector";
const LABEL_MAP_URL = chrome.runtime.getURL("model/label-map.json");
const DEFAULT_LABEL_MAP = { aiLabel: "LABEL_1", humanLabel: "LABEL_0" };

let status = "idle"; // idle | loading | ready | unavailable | error
let statusDetail = "";
let classifierPromise = null;
let labelMapPromise = null;

async function loadLabelMap() {
  if (!labelMapPromise) {
    labelMapPromise = fetch(LABEL_MAP_URL)
      .then((r) => (r.ok ? r.json() : DEFAULT_LABEL_MAP))
      .catch(() => DEFAULT_LABEL_MAP);
  }
  return labelMapPromise;
}

async function getClassifier() {
  if (classifierPromise) return classifierPromise;

  status = "loading";
  classifierPromise = pipeline("text-classification", MODEL_SUBDIR, {
    dtype: "q8",
  })
    .then((clf) => {
      status = "ready";
      statusDetail = "";
      return clf;
    })
    .catch((err) => {
      status = "unavailable";
      statusDetail = String((err && err.message) || err);
      classifierPromise = null;
      throw err;
    });

  return classifierPromise;
}

// Model output label names vary by checkpoint (LABEL_0/LABEL_1, human/ai,
// real/fake, ...) so this is configurable via model/label-map.json rather
// than guessed. Falls back to a best-effort guess if the configured labels
// aren't present in the output.
function extractAiProbability(output, labelMap) {
  const arr = Array.isArray(output) ? (Array.isArray(output[0]) ? output[0] : output) : [output];
  if (!arr.length || typeof arr[0].label === "undefined") return null;

  const byLabel = (name) => arr.find((e) => e.label === name);

  const aiEntry = byLabel(labelMap.aiLabel);
  if (aiEntry) return aiEntry.score;

  const humanEntry = byLabel(labelMap.humanLabel);
  if (humanEntry) return 1 - humanEntry.score;

  // Best-effort fallback: look for label text containing common AI/human hints.
  const aiHints = ["ai", "fake", "machine", "generated", "gpt", "chatgpt"];
  const humanHints = ["human", "real"];
  const fuzzyAi = arr.find((e) => aiHints.some((h) => e.label.toLowerCase().includes(h)));
  if (fuzzyAi) return fuzzyAi.score;
  const fuzzyHuman = arr.find((e) => humanHints.some((h) => e.label.toLowerCase().includes(h)));
  if (fuzzyHuman) return 1 - fuzzyHuman.score;

  return null;
}

async function scoreText(text) {
  const [clf, labelMap] = await Promise.all([getClassifier(), loadLabelMap()]);
  const output = await clf(text, { truncation: true });
  const score = extractAiProbability(output, labelMap);
  if (score === null) {
    throw new Error(
      "Could not map model output labels to AI/human. Check model/label-map.json against your model's config.json id2label."
    );
  }
  return score;
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.target !== "offscreen") return false;

  if (msg.type === "AI_MODEL_STATUS") {
    sendResponse({ status, detail: statusDetail });
    return true;
  }

  if (msg.type === "AI_MODEL_SCORE") {
    scoreText(msg.text)
      .then((score) => sendResponse({ ok: true, score }))
      .catch((err) => sendResponse({ ok: false, error: String((err && err.message) || err) }));
    return true; // async response
  }

  return false;
});

// Kick off loading eagerly so the first real request doesn't pay the full
// cold-start cost. If there's no model bundled this fails fast and quietly.
getClassifier().catch(() => {});
