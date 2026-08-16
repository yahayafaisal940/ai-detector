# AI Text Highlighter & PDF Watermark

A Chrome (Manifest V3) extension that:

1. **Highlights text on web pages that looks likely to be AI-written**, with a
   confidence badge and a tooltip explaining why.
2. **Watermarks and highlights PDFs** the moment you open them in the browser,
   using a built-in [pdf.js](https://mozilla.github.io/pdf.js/) viewer instead
   of Chrome's default PDF viewer.

Everything runs locally in the browser. No text or file content is sent to
any server.

## How detection works

By default this is a **heuristic estimate**, not proof of authorship — there's
no ML model in the base install. It scores text against patterns well
documented as common in LLM output (see Wikipedia's [Signs of AI
writing](https://en.wikipedia.org/wiki/Wikipedia:Signs_of_AI_writing): stock
phrasing like "delve into" / "testament to" / "underscores its importance",
copula avoidance, rule-of-three lists, excessive hedging, chatbot leakage
like "as an AI language model", etc.), a classic stylometric signal
(sentence-length "burstiness" — AI text tends toward more uniform sentence
lengths than human writing), and — in the PDF viewer — a document-level
signal that flags suspiciously uniform paragraph lengths across many
paragraphs (a hallmark of bulk AI generation). See `shared/ai-detector.js`.

This has a real accuracy ceiling: it catches obviously AI-flavored writing
but will under-flag clean, well-edited AI text that doesn't lean on stock
phrasing. Expect both false positives (a careful, formal human writer) and
false negatives. Treat the highlight as a hint worth a second look, not a
verdict.

**Optional: a real local classifier.** You can add a genuine trained
AI-text-detection model that runs fully on-device (no upload, ever) for
meaningfully better accuracy — see `model/README.md`. It's off and
unbundled by default (~100MB+, and you should choose the license/model
yourself). When present, its score is blended into the heuristic's rather
than replacing it, and everything still falls back to the heuristic alone
if the model isn't installed or fails to load.

## Install (unpacked / developer mode)

1. Open `chrome://extensions`.
2. Enable **Developer mode** (top right).
3. Click **Load unpacked** and select this folder.
4. To watermark local `file://` PDFs, click **Details** on the extension and
   enable **Allow access to file URLs**.

## Using it

- **Web pages**: browse normally. Blocks of text that score above the
  sensitivity threshold get a subtle highlight, a small "AI NN%" badge, and a
  tooltip with the matched signals. The toolbar icon badge shows how many
  blocks were flagged on the current page.
- **PDFs**: open any `.pdf` link or local file and it opens in this
  extension's viewer automatically, with AI-flagged paragraphs highlighted
  and a tiled watermark drawn over every page. Use the **Download** button in
  the toolbar to save/open the original file untouched.
- **Popup** (toolbar icon): quick toggles, sensitivity slider, per-page stats,
  and a one-click "never scan this site" button.
- **Options page**: full control over sensitivity, highlight color, watermark
  text/color/opacity/font size (with a live preview), and the site exclude
  list.

## Project layout

```
manifest.json            MV3 manifest
shared/
  constants.js            Default settings + chrome.storage helpers (classic script)
  ai-detector.js           Heuristic scoring engine (classic script, shared by content script + PDF viewer)
  model-client.js          Talks to the optional local model via messaging; always falls back to the heuristic
content/
  content-script.js        Scans/highlights block-level text on web pages
  content-style.css
background/
  service-worker.js        Redirects *.pdf navigations to pdf-viewer/, syncs settings, badge text,
                            manages the offscreen document + relays model-scoring requests to it
offscreen/
  offscreen.html/.js        Runs the optional local model (ONNX Runtime Web) - has to live in an
                            offscreen document because MV3 service workers have no DOM/WebAssembly host
pdf-viewer/
  viewer.html/.css/.js     Custom PDF viewer (pdf.js) with highlighting + watermark
popup/                     Toolbar popup
options/                   Full settings page
model/
  README.md                How to add the optional local classifier
  label-map.json            Configurable AI/human label names for whatever model you add
  weights/detector/          Where you place the model files (empty by default)
lib/pdfjs/                 Vendored pdf.js build (see VERSION.txt)
lib/transformers/           Vendored transformers.js + ONNX Runtime Web (see VERSION.txt) - only used
                            if you set up the optional model
icons/                     Extension icons
```

`shared/*.js` are loaded as classic (non-module) scripts so the same file
works in the content script's isolated world, the classic background service
worker (via `importScripts`), and extension pages — while `pdf-viewer/viewer.js`
is a module (it statically imports pdf.js).

## Notes on the PDF viewer

- PDFs are intercepted at the network layer with a `declarativeNetRequest`
  redirect rule (only for top-level/`main_frame` navigations to `*.pdf`), so
  PDFs embedded in an `<iframe>` on a page are left alone.
- Pages render lazily (`IntersectionObserver`) so large PDFs don't stall on
  open.
- `lib/pdfjs` is pinned to **pdfjs-dist 5.4.624**, not the latest 6.x line —
  6.2.108 depends on `Map.prototype.getOrInsertComputed`, a very new JS
  proposal not yet shipped in stable Chrome (confirmed missing even in
  Chromium 141). Revisit the pin once that lands broadly.
- JPEG2000 (JPX) image decoding isn't vendored (it's a ~1.6MB WASM codec used
  by a minority of scanned PDFs); pdf.js degrades gracefully and just leaves
  those specific images blank.

## Permissions

- `storage` — save settings.
- `declarativeNetRequest` — redirect PDF navigations to the built-in viewer.
- `offscreen` — hosts the optional local model's WASM runtime (unused unless
  you set one up; see `model/README.md`).
- `host_permissions` (`http`, `https`, `file`) — read page text to score it,
  and fetch PDF bytes for rendering.

## A note on the optional local-model code path — what's actually verified

Be precise about this rather than assume it just works:

- **Confirmed working**: the base extension (heuristic highlighting, PDF
  watermarking, popup, options) — tested end-to-end repeatedly in a real
  Chromium instance, including with `useLocalModel` turned on but no model
  installed (the exact "nothing breaks" fallback case most people will
  actually hit).
- **Confirmed broken, then fixed**: `transformers.web.min.js` has a static
  `import ... from "onnxruntime-web/webgpu"` — a bare specifier browsers
  can't resolve without an import map, which made the entire offscreen
  module fail to load (verified live, via the actual console error). Fixed
  with an inline `<script type="importmap">` in `offscreen/offscreen.html`,
  allow-listed by SHA-256 hash in `manifest.json`'s CSP (MV3 disallows
  `unsafe-inline`).
- **Not re-verified after that fix**: browser automation in the environment
  that built this became unreliable (timeouts unrelated to any of this
  code — even reloading the plain options page started hanging) right as
  I went to re-test. So the import-map fix is based on how CSP hash
  allow-listing and import maps are specified to work, not a confirmed
  passing test. If the offscreen document still fails to load with a
  different error, that's the first thing to check.
- **Never tested at all**: anything downstream of a model actually loading
  (real scoring, label mapping, the score blend) — no weights were fetched,
  since Hugging Face Hub was network-blocked from that environment.

If any of this doesn't work, it fails closed: `AI_MODEL_STATUS` reports
`unavailable`/`error`, and both the content script and PDF viewer skip the
refinement pass entirely, leaving the heuristic-only result untouched.
