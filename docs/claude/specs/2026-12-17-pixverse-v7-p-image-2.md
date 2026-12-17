# PixVerse V7 and P-Image-2 on Runware (2026-12-17)

Two Runware models: `pixverse:pixverse@7` (`videoInference`) and
`prunaai:p-image@2` (`imageInference`). Every figure was read on 2026-12-17
from each model's `schema.json` (saved locally and treated as the source of
truth). **No paid or live call was made**: every Runware request in the tests
is a mocked fetch.

## PixVerse V7

- **Catalog** (`lib/providers/catalog.ts`, `pixverseV7()`): label `PixVerse
  V7`, file code `pixverse-v7`, modes Text, Image (first frame) and Reference.
  Placed right after PixVerse V5 Fast. **The Runware default video model is
  unchanged** (`lightricks:ltx@2.5-fast`).
- **Sizes**: the schema's 32 exact pairs (480p/720p/1080p/2K × 16:9, 4:3, 1:1,
  3:4, 9:16, 3:2, 2:3, 21:9) in `RUNWARE_PIXVERSE_V7_DIMENSIONS`
  (`output-size.ts`). Default `720p · 16:9` (1280×720).
- **Size or resolution, never both**: text, and a run whose only reference is
  audio, send the pair; a first frame, a reference image or a reference video
  sends `resolution` (`tierWithInputs: 'media'`), and the input sets the shape.
- **Duration**: a 3–60 s range, default 5, whole seconds.
- **Audio**: `settings.audio` from the existing "Generate audio" switch. The
  schema has no audio surcharge, so the rate has none.
- **References**: `inputs.referenceImages`/`referenceVideos`/`referenceAudios`
  as `{image|video|audio, tag}` objects tagged `@Image1`, `@Video1`,
  `@Audio1`. `pixverseV7Prompt` makes sure each tag in the prompt is followed by
  a space, as the page asks. Limits: 30 images (5 in the workspace tray),
  5 videos and 5 audio clips of 3–30 s each, 30 s total per kind
  (`PIXVERSE_V7_REFERENCE_CLIPS`).
- **Exclusions in the builder** (`applyPixverseV7Task`): a first frame never
  rides with any reference; one frame at most; a pair is refused beside a frame
  and must be one of the 32; `resolution` is refused beside a pair and on an
  audio-only reference run; no edit, source video or draft.
- **Price**: per second: 480p $0.035, 720p $0.07, 1080p $0.14, 2K $0.26.
  List price; no sale window.
- **Not offered**: last frame, extend, a fal route (fal's V7 costs more),
  `numberResults` above 1, other output formats. The vendor makes the prompt
  optional beside a first frame. The adapter allows that, but the app still
  asks for a prompt on every video run.

## P-Image-2

- **Catalog** (`pImage2()`): label `P-Image-2`, after Nano Banana 3 in the
  Runware image list. **The Runware default image model is unchanged.**
- **Mode** (`qualities`, field `mode`): Cost, Speed, Quality (default, the
  vendor's), Max. `settings.mode` is always sent.
- **Use images as** (`ProviderModel.referenceUses`, image modes only):
  - References (default): 1–10 `inputs.referenceImages`, `resolution` preset.
  - Precise edit: one image, `settings.precision: "high"`, no size, Quality
    mode only, Auto background.
  - Style: one `inputs.styleImage` with a pixel pair, not Max.
- **Sizes** (`RUNWARE_P_IMAGE_2_DIMENSIONS`):
  - Text: 0.5K–2K pairs on the 32 px grid, ≤4,403,200 px.
  - References: 1K–2.5K presets.
  - Style: 1K–2K.
  - Transparent: stops at 2K.
  - `imageSizesForQuality` takes the run (references, use, background) so the
    Size chip and the MCP descriptor list only sizes the run accepts.
- **Background**: Auto or Transparent. Transparent sends
  `settings.background: "transparent"` with `outputFormat: "PNG"`, and is not
  available in Max.
- **Prompt**: `E/3000 + N/1000 ≤ 1` by code point (`pImage2PromptError`).
- **Rules**: every combination rule lives in `pImage2SettingsError`
  (`lib/providers/p-image-2.ts`) and is checked in the workspace before
  submit, by the Worker validator, and again by the adapter.
- **Price**: per image by mode × tier (`usdByQuality`). A precise edit is
  priced by the source's pixels (`pixelTiers`). The 50% sale runs
  2026-12-16T00:00:00Z → 2026-12-30T17:00:00Z (`P_IMAGE_2_PROMOTION`): Quality
  1K is $0.004 on sale and $0.008 at list, Cost 1K $0.0015 / $0.003.
  `catalogRateFigure` now passes the selected quality, so MCP's list price
  follows the mode.
- **Cheapest**: Cost 1K is the cheapest priced image route in the app. At its
  Quality default, only Atlas FLUX.1 schnell ($0.003) is cheaper.
- **Not offered**: mask (the adapter accepts and checks `maskImage`, but the
  app has no mask editor), `seed`, `creativity`, `promptUpsampling`, the
  filters, more than one result.

## Tests

`tests/providers/pixverse-v7.test.ts`, `tests/providers/p-image-2.test.ts`,
`cloud/tests/pixverse-v7-p-image-2.test.ts`, and a P-Image-2 block in
`tests/generation-interface.test.tsx`.
