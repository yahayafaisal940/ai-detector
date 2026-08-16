# Adding the local AI-detector model

This extension works out of the box with a local heuristic (no download,
no setup — see the main README). This folder is for an **optional**
upgrade: a real trained classifier that runs fully on-device via
[ONNX Runtime Web](https://github.com/microsoft/onnxruntime) /
[transformers.js](https://github.com/huggingface/transformers.js), which is
meaningfully more accurate than the heuristic, especially on well-written
AI text that doesn't use obvious "AI tells." Nothing is uploaded anywhere —
inference happens in an offscreen document inside the extension.

It isn't bundled by default because a quantized model is roughly
**100MB+**, and because *you* should pick the license terms and the
specific model, not have one silently baked in. This was researched but
**not fetched or tested** in the environment that built this extension,
because Hugging Face Hub was unreachable from that sandbox — so treat the
steps below as a documented starting point, not a guarantee.

## 1. Pick a model

Any ONNX sequence-classification checkpoint with two labels (human / AI)
works, as long as its license permits redistribution/local use for your
purpose. Candidates found during research (verify licenses yourself before
using):

- **`onnx-community/tmr-ai-text-detector-ONNX`** — RoBERTa-base, trained on
  the [RAID benchmark](https://github.com/liamdugan/raid) with focal loss +
  hard-negative mining. Already converted to ONNX specifically for
  browser/transformers.js use, which makes it the least setup work.
- `fakespot-ai/roberta-base-ai-text-detection-v1` — RoBERTa-base, from
  Mozilla's Fakespot team. Not confirmed to be pre-converted to ONNX; you'd
  need to convert it yourself (see step 2b).
- `desklib/ai-text-detector-v1.01` — another option surfaced in research,
  same caveat.

## 2a. Download a model that's already in ONNX format

```bash
pip install -U huggingface_hub
huggingface-cli download onnx-community/tmr-ai-text-detector-ONNX \
  --local-dir model/weights/detector
```

(Or `git clone https://huggingface.co/onnx-community/tmr-ai-text-detector-ONNX model/weights/detector` if you have git-lfs installed.)

## 2b. Or convert a PyTorch checkpoint to ONNX yourself

```bash
pip install -U "optimum[exporters]"
optimum-cli export onnx \
  --model fakespot-ai/roberta-base-ai-text-detection-v1 \
  --task text-classification \
  --optimize O2 \
  model/weights/detector
```

Then quantize it to int8 (much smaller, still nearly full accuracy) with
`onnxruntime`'s built-in quantization tool, and place the result as
`model/weights/detector/onnx/model_quantized.onnx` (the extension asks for
`dtype: "q8"` in `offscreen/offscreen.js` — change that line if you use a
different precision).

## 3. Expected layout

```
model/weights/detector/
  config.json
  tokenizer.json            (or tokenizer_config.json + vocab.json + merges.txt)
  onnx/
    model_quantized.onnx    (int8 - what dtype:"q8" loads by default)
```

This is the standard Hugging Face repo layout transformers.js expects for
a local model — if you downloaded a repo that was already prepared for
transformers.js (like the onnx-community one above), it should already
match this without any manual rearranging.

## 4. Set the label mapping

Open `model/weights/detector/config.json`, find `id2label`, and copy the
label names into `model/label-map.json` at the repo root, e.g.:

```json
{ "aiLabel": "LABEL_1", "humanLabel": "LABEL_0" }
```

(Some models use `"AI"`/`"Human"`, `"fake"`/`"real"`, etc. instead of
`LABEL_0`/`LABEL_1` — match whatever the config actually says.)

## 5. Enable it

Reload the unpacked extension, open **Options → Local AI model**, and turn
on "Use local model when available." The status pill should move from
"Not installed" to "Loading…" to "Ready" the first time it's used (cold
start loads the WASM runtime + model weights, which can take a few
seconds; after that it stays warm in the offscreen document).

## How it's used

When enabled and ready, the model score is blended with the heuristic
score (85% model / 15% heuristic) rather than fully replacing it, and
tooltips say "local model" instead of "heuristic estimate" so you can tell
which one produced a given highlight. If the model fails to load for any
reason, everything silently falls back to the heuristic — nothing breaks.

## Performance notes (untested — no weights were available to verify)

- Runs single-threaded WASM (no WebGPU, no multi-threading) to avoid
  needing COOP/COEP cross-origin-isolation headers on the offscreen
  document. This is the safe/compatible default, not the fastest one.
  WebGPU support exists in the vendored transformers.js build but isn't
  wired up — see `lib/transformers/VERSION.txt`.
- Scoring is sequential (one paragraph at a time), so a long PDF or a
  text-heavy page will take a while the first time it's scored. There's no
  progress UI for this yet beyond the Options status pill.
- A 128-token RoBERTa-base forward pass on WASM/CPU is typically tens of
  milliseconds; expect low-single-digit seconds for a normal-length
  document, more for very long ones.
