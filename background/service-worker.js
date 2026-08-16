// Classic (non-module) service worker: redirects PDF navigations to our
// own pdf.js-based viewer (so we can highlight + watermark them), keeps
// the declarativeNetRequest rule in sync with settings, relays per-tab
// stats to the toolbar badge, and broadcasts live settings changes to
// content scripts.
importScripts("../shared/constants.js");

const { loadSettings, saveSettings, STORAGE_KEY } = self.AIDetectorConstants;

const PDF_REDIRECT_RULE_ID = 1;

async function syncPdfRedirectRule(settings) {
  const want = !!settings.watermarkPdfEnabled;
  const existing = await chrome.declarativeNetRequest.getDynamicRules();
  const hasRule = existing.some((r) => r.id === PDF_REDIRECT_RULE_ID);

  if (want && !hasRule) {
    await chrome.declarativeNetRequest.updateDynamicRules({
      addRules: [
        {
          id: PDF_REDIRECT_RULE_ID,
          priority: 1,
          action: {
            type: "redirect",
            redirect: {
              regexSubstitution: `chrome-extension://${chrome.runtime.id}/pdf-viewer/viewer.html?file=\\0`,
            },
          },
          condition: {
            regexFilter: "^(?:https?|file)://.*\\.pdf(?:[?#].*)?$",
            resourceTypes: ["main_frame"],
          },
        },
      ],
    });
  } else if (!want && hasRule) {
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: [PDF_REDIRECT_RULE_ID],
    });
  }
}

async function init() {
  const settings = await loadSettings();
  await syncPdfRedirectRule(settings);
}

// --- Local AI-model scoring (optional, off unless the user drops model
// weights into model/weights/detector/ and enables it in Settings). The
// offscreen document is where ONNX Runtime Web actually runs (service
// workers have no DOM/WebAssembly-hosting window), and it's created lazily
// on first use rather than on every browser startup.
const OFFSCREEN_URL = "offscreen/offscreen.html";
let offscreenReadyPromise = null;

async function ensureOffscreenDocument() {
  if (offscreenReadyPromise) return offscreenReadyPromise;

  offscreenReadyPromise = (async () => {
    const existing = await chrome.runtime.getContexts({
      contextTypes: ["OFFSCREEN_DOCUMENT"],
      documentUrls: [chrome.runtime.getURL(OFFSCREEN_URL)],
    });
    if (existing.length > 0) return;

    await chrome.offscreen.createDocument({
      url: OFFSCREEN_URL,
      reasons: ["WORKERS"],
      justification: "Runs the optional local AI-text-detection model via ONNX Runtime Web/WASM, which needs a DOM/window context that the service worker doesn't have.",
    });
  })();

  return offscreenReadyPromise;
}

async function relayToOffscreen(message) {
  await ensureOffscreenDocument();
  return chrome.runtime.sendMessage({ target: "offscreen", ...message });
}

chrome.runtime.onInstalled.addListener(init);
chrome.runtime.onStartup.addListener(init);

chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area !== "sync" || !changes[STORAGE_KEY]) return;
  const settings = await loadSettings();
  await syncPdfRedirectRule(settings);

  // Broadcast to every tab (content scripts on http/https pages and our
  // own open pdf-viewer.html tabs both listen for this); tabs with no
  // listener just reject the message, which we ignore.
  const tabs = await chrome.tabs.query({});
  for (const tab of tabs) {
    chrome.tabs.sendMessage(tab.id, { type: "AI_DETECTOR_SETTINGS_CHANGED" }).catch(() => {});
  }
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.type === "AI_DETECTOR_STATS" && sender.tab) {
    const { flagged } = msg.stats;
    chrome.action.setBadgeText({
      tabId: sender.tab.id,
      text: flagged > 0 ? String(Math.min(flagged, 999)) : "",
    });
    chrome.action.setBadgeBackgroundColor({ tabId: sender.tab.id, color: "#7C5CEF" });
  } else if (msg && msg.type === "AI_DETECTOR_GET_SETTINGS") {
    loadSettings().then(sendResponse);
    return true;
  } else if (msg && msg.type === "AI_DETECTOR_SAVE_SETTINGS") {
    saveSettings(msg.settings).then(sendResponse);
    return true;
  } else if (msg && !msg.target && (msg.type === "AI_MODEL_STATUS" || msg.type === "AI_MODEL_SCORE")) {
    // Requests from content scripts / extension pages. The `!msg.target`
    // guard is deliberate: relayToOffscreen() below sends a message with
    // target: "offscreen" via the same chrome.runtime.sendMessage broadcast
    // channel, which this same listener would otherwise also match,
    // relaying it again forever. Only un-targeted requests get relayed.
    relayToOffscreen(msg)
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: String((err && err.message) || err) }));
    return true;
  }
  return false;
});
