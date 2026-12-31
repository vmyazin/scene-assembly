# Qwen-Image-3.5 and Vidu Q4 Preview on Runware (2026-12-31)

Two Runware models that launched on 2026-12-30: `alibaba:qwen-image@3.5`
(`imageInference`) and `vidu:q4@preview` (`videoInference`). Every figure was
read on 2026-12-31 from each model's live `schema.json`, `.md` page,
`examples.json` and (for Qwen) its four guides, saved locally and treated as
the source of truth. **No paid or live call was made**: every Runware request
in the tests is a mocked fetch.

No default moved: Runware's image default is still `runware:z-image@turbo`, its
video default `lightricks:ltx@2.5-fast`. Both models sit last in their Runware
list so nobody's first-run choice moves. The edit-only Qwen-Image-Edit-Plus
(`runware:108@22`) and Comet's Vidu Q3 Turbo (`viduq3-turbo`) are unchanged.

## Qwen-Image-3.5

- **Rules module** `lib/providers/qwen-image-3-5.ts`: limits, list prices,
  `qwenImage35DimensionsError`, `qwenImage35PriceTier`,
  `qwenImage35SettingsError`. The workspace (`GenerationInterface`), the
  Worker validator (`validateAggregatorRequest`) and the adapter
  (`qwenImage35Task` in `lib/providers/runware.ts`) all call the same check.
- **Catalog** (`qwenImage35()` in `lib/providers/catalog.ts`): label
  `Qwen-Image-3.5`, file code `qwen-image-3_5`, modes Text and Image, up to 10
  reference images (`inputs.referenceImages`, plain strings), prompt cap 7,500.
- **Sizes**: `1K` and `2K` (`RUNWARE_QWEN_IMAGE_35_DIMENSIONS`, 8 shapes each).
  The schema takes any pair from 182 to 7240 px, 0.26 to 6.55 MP, 1:8 to 8:1.
  Every 1K pair stays at or under 2,250,000 px and every 2K pair (about 4 MP)
  is above it, because the vendor sets the tier by area: "above 2,250,000
  pixels, an image is billed at the higher of the model's two rates". A test
  holds both tables to that line and to the schema bounds.
- **Always a pair.** Text and image runs both send `width`/`height`. An edit
  sent without them comes back at 2K in the last image's shape, a size neither
  the chip nor the estimate could name, so the app never sends one. That is
  why no "conservative 2K" estimate is needed: the size the chip names is the
  tier billed. The Shape chip follows the first image (`useAutoAspect`), which
  is also what the page's consistent-edit note asks for.
- **Use images as** (`referenceUses`, image modes only, P-Image-2's control):
  References (default) or Consistent edit (`settings.consistentEdit: true`,
  keeps everything outside the change close to image 1; with several images the
  first is the base).
- **Background**: Opaque (vendor default, sent as `settings.background:
  "opaque"`) or Transparent (`settings.background: "transparent"` with
  `outputFormat: "PNG"`, because JPG has no alpha channel).
- **Refused** (workspace, Worker and adapter): a consistent edit beside a
  transparent background, a consistent edit with no image, more than 10
  images, an unknown image use, a size other than 1K/2K, a prompt over 7,500.
- **Price** (list, no sale): $0.012 per image at 1K, $0.024 at 2K, plus $0.008
  for **every** input image (`rate.inputImageUsd`, Seedream 5.5's rule; not
  `extraInputImageUsd`, which would leave the first image free). The page's
  four examples are this arithmetic: 1536 x 1152 with one image $0.02; a
  transparent 1536 x 1536 $0.024; text at 2304 x 1536 $0.024; 1536 x 2048 from
  three images $0.048. The workspace estimate (`resolveCatalogRate` with the
  size label and image count) and the Worker's `catalogRateFigure` read the
  same rate, and tests check that they agree.
- **Not offered**: `promptExtend`, `promptExtendMode`, `thinking` (vendor
  defaults: on, `agent`, on), `seed`, more than one result, WEBP, watermark,
  `safety`. No moderation key: the page documents no relaxable setting.

## Vidu Q4 Preview

- **Rules module** `lib/providers/vidu-q4.ts`: tiers, list prices, limits,
  both preset lists, `viduQ4ReferencePair`, `viduQ4Seconds` and
  `viduQ4TaskError`, which the adapter (`applyViduQ4Task`) runs on every
  finished body.
- **Catalog** (`viduQ4()`): label `Vidu Q4 Preview`, file code
  `vidu-q4-preview`. Its note opens "Preview model: Vidu may change it before
  release." Modes Text, Image (first frame), First & last frame, Reference.
  The schema's `x-released-at` reads 2026-10-07; the model went live on
  Runware on 2026-12-30.
- **Sizes**: 25 catalog labels, `<tier> · <shape>` for 540p, 720p, 1080p, 2K,
  4K by 16:9, 9:16, 1:1, 4:3, 3:4; `720p · 16:9` first (the vendor default
  tier). The schema has **two** preset lists: text runs and runs with
  reference images differ by a few pixels on 4:3 and 3:4 (and 540p 16:9 and
  9:16). The labels (stored value and rate key) are the same; the catalog
  holds the text pairs, `modeSizes` lets the video workspace show the
  reference pairs in Reference mode, and the adapter swaps a text pair for the
  reference pair of the same tier and shape (`viduQ4ReferencePair`), so the
  route and the Worker need no mode-aware size lookup.
- **Pair or resolution, never both**: text and reference runs send the pair; a
  first frame, or a first and last frame, sends `resolution`
  (`tierWithInputs: 'frames'`), spelled as the enum spells it (`2K`, `4K`, not
  the lower case `applyTierWithInputs` writes), and the frame sets the shape.
- **Duration by mode** (new `ProviderModel.minSecondsByMode`, read by
  `modeDuration`): 4–15 s for text and a first and last frame, 3–16 s for a
  first frame and references, default 5. The workspace control, the agent
  schema, the studio route (snaps) and the Worker (refuses) all follow it; the
  adapter refuses anything outside it.
- **References**: up to 14 `{image, tag}` objects tagged `@Image1`, `@Image2`
  (5 in the browser tray, as for PixVerse V7), each tag followed by a space in
  the prompt (`pixverseV7Prompt`). Media ids are allowed (`mediaIds`). Frames
  never ride with references.
- **Voice clips** (`VIDU_Q4_REFERENCE_CLIPS`, Reference mode only): up to 3
  `inputs.referenceAudios`, 3–12 s each, sent as plain UUIDs or URLs. Each is
  the voice of the reference image in the same position, so N clips need at
  least N images. That rule is a new capability flag,
  `ReferenceClipsCapability.voicesForImages`, checked by
  `referenceClipSetError` (workspace, studio route, Worker), by
  `checkReferences` (MCP, `clips.voicesForImages`) and by the adapter. The
  tray heads the column "Voices" and labels each clip "Voice of @Image1"; the
  prompt placeholder says the same. Bytes stop at the app's 15 MB audio cap,
  under the vendor's 50 MB.
- **Audio**: `settings.audio`, the existing Generate audio switch, the only
  setting sent. The switch starts off like every other model's, so the app
  sends `audio: false` unless ticked, even though the vendor's default is on.
  `rate.audioUsdByResolution` repeats the silent rates, so the switch reads
  "The published rate is the same either way".
- **Price** (list, no sale), per second of the requested duration: 540p
  $0.045, 720p $0.08, 1080p $0.08, 2K $0.16, 4K $0.32. No audio surcharge and
  no charge for references or voices: the four examples all bill $0.40 for 5 s
  at 720p or 1080p, one of them a reference run with two images and a voice
  clip. "You pay for the duration you asked for", even when a text or
  first-and-last-frame clip runs half a second long.
- **Not offered**: edit, extend, draft, `seed`, more than one result, WEBM or
  MOV, `safety`, a frame beside references.

## Worker

The cloud Worker bundles `lib/providers/*` and `lib/spend/*`, so both models,
the Qwen settings check in `validateAggregatorRequest`, the per-mode Vidu
durations, the voice-clip rule and the prices take effect there only after a
Worker deploy. Nothing in `cloud/src/reference-clip-limits.ts` or
`cloud/src/providers.ts` needed a model-specific change: the per-clip 3–12 s
check reads the capability.

## Tests

`tests/providers/qwen-image-3-5.test.ts`, `tests/providers/vidu-q4.test.ts`,
`cloud/tests/qwen-vidu-q4.test.ts`, and a Qwen block in
`tests/generation-interface.test.tsx`. Eight existing list-position tests now
expect the two new models last.
