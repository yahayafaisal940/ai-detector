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

There's no shipped ML model — this is a **heuristic estimate**, not proof of
authorship. It scores text against patterns well documented as common in LLM
output (see Wikipedia's [Signs of AI
writing](https://en.wikipedia.org/wiki/Wikipedia:Signs_of_AI_writing): stock
phrasing like "delve into" / "testament to" / "underscores its importance",
copula avoidance, rule-of-three lists, excessive hedging, chatbot leakage
like "as an AI language model", etc.) plus a classic stylometric signal
(sentence-length "burstiness" — AI text tends toward more uniform sentence
lengths than human writing). See `shared/ai-detector.js`.

Expect false positives (a careful, formal human writer) and false negatives
(AI text that's been edited). Treat the highlight as a hint worth a second
look, not a verdict.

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
content/
  content-script.js        Scans/highlights block-level text on web pages
  content-style.css
background/
  service-worker.js        Redirects *.pdf navigations to pdf-viewer/, syncs settings, badge text
pdf-viewer/
  viewer.html/.css/.js     Custom PDF viewer (pdf.js) with highlighting + watermark
popup/                     Toolbar popup
options/                   Full settings page
lib/pdfjs/                 Vendored pdf.js build (see VERSION.txt)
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
- `host_permissions` (`http`, `https`, `file`) — read page text to score it,
  and fetch PDF bytes for rendering.
