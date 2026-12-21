# Seedance 2.6, Seedance 2.6 Flash, Muse Image 2 (Runware) and TBC Mischief 2 / 1 (fal) (2026-12-21)

Five models from four launches:

- `bytedance:seedance@2.6` and `bytedance:seedance@2.6-flash` (Runware, `videoInference`)
- `meta:muse@image-2` (Runware, `imageInference`)
- `tbc/mischief/mischief-2/image-to-video` and `tbc/mischief/mischief-1/image-to-video` (fal)

Every figure was read on 2026-12-21 from the vendors' live `schema.json`
(Runware) and `llms.txt` plus queue OpenAPI (fal), saved locally and treated
as the source of truth. **No paid or live call was made**: every Runware and
fal request in the tests is a mocked fetch. None of these launches has a sale,
so no promotion window was added (and the FLUX 3.1 Video window and the Wan
3.0 entries are untouched). No default model moved on any provider.

## Seedance 2.6 and Seedance 2.6 Flash (Runware)

- **Catalog** (`lib/providers/catalog.ts`, `seedance26()`): labels `Seedance
  2.6` / `Seedance 2.6 Flash`, file codes `seedance-2_6` /
  `seedance-2_6-flash`. Placed right after Seedance 2.5 Flash. Modes Text,
  Image (first frame), Frames (first and last), Reference and Edit, the same
  set as Seedance 2.5. **The Runware default video model is unchanged**
  (`lightricks:ltx@2.5-fast`).
- **Status**: 2.6 is `live` (released 2026-12-18). Flash's schema says
  `x-status: unlisted` and `x-released-at: 2026-12-22`; it was added on the
  same reading as asked. If Runware refuses it before release, its error text
  reaches the user unchanged.
- **Rules** live in `lib/providers/seedance-2-6.ts` (`seedance26TaskError`),
  which checks the finished task body against the schema's `allOf` in the
  adapter, for generation and edit alike:
  - `frameImages` (≤2, plain items, so one is the first frame and two are first
    and last; a lone last frame is never sent) never beside any reference
    list or `inputs.video`;
  - `resolution` never beside `width`/`height`; frames or a source video
    forbid the pair, so those runs send the tier (`tierWithInputs: 'frames'`,
    spelled `720p`/`1080p`/`4k`);
  - a pair must be one of the published pairs (`RUNWARE_SEEDANCE_26_DIMENSIONS`);
  - prompt 2–50,000 characters (`minPromptLength`/`maxPromptLength`, also
    checked by the studio route and the Worker);
  - duration a whole 4–30 or `auto`; edit forces `auto`;
  - `settings` only `audio`, `bitrateMode`, `operation` (no `draft`, no
    `quality`).
  - A first frame beside references (shot chaining) is refused: the catalog
    does not set `combinesWithFrames`, and the adapter refuses it as well.
- **Sizes**: 720p and 1080p on both, 4K on 2.6 only, each × 16:9, 9:16, 1:1,
  4:3, 3:4, 21:9, copied verbatim from the schema's `oneOf`. Default
  `720p · 16:9` (the vendor's default `resolution`). No 480p (the schema has
  none).
- **Audio**: `settings.audio` from the existing "Generate audio" switch
  (`supportsAudio`). The vendor default is on, and audio does not change the
  price.
- **References**: up to 30 images, 10 videos and 10 audio clips on 2.6; 10,
  5 and 5 on Flash. Prompt tags `@Image1`, `@Video1`, `@Audio1`
  (`promptSyntax: 'at-image-index'`, sent untouched). Each clip is 1.8–30 s
  and 30 s together per list, and videos are 300–6000 px a side, ratio
  0.4–2.5 and 23.8–60 fps. 2.6 also bounds video area to
  407,696–8,847,360 px; Flash publishes no area bound. Bytes stop at the app's
  100 MB video and 15 MB audio caps (`SEEDANCE_26_REFERENCE_CLIPS`,
  `SEEDANCE_26_FLASH_REFERENCE_CLIPS`). Audio may be the only reference.
- **Edit** (`videoEdit`): `inputs.video` plus up to 5 reference images,
  `settings.operation: "edit"`, `duration: "auto"`, and the tier (`720p`,
  `1080p`, and `4k` on 2.6). The source must be 4–30 s, 300–6000 px, ratio
  0.4–2.5 (plus the area bound on 2.6). Priced on the source length at the
  Video-to-Video rate. The Worker's Runware edit branch now sends the edit
  size's **preset** as `resolution`, as the studio route already did. Older
  edits name their sizes by their preset, so they are unchanged; 2.6 labels
  its top tier `4K` and the wire value is `4k`.
- **Price** (list per second, `x-pricing.rates`, no sale):

  |             | 720p     | 1080p    | 4K       |
  |-------------|----------|----------|----------|
  | 2.6 T/I2V   | $0.25483 | $0.62726 | $1.0193  |
  | 2.6 V2V     | $0.30492 | $0.75468 | $1.25453 |
  | Flash T/I2V | $0.10237 | $0.20582 | —        |
  | Flash V2V   | $0.12197 | $0.24503 | —        |

  2.6's own examples agree for text and frames: 720p text with audio is
  $1.27 for 5 s, and 720p first-and-last frame is $1.53 for 6 s. **Open
  question:** its "reference-to-video · 720p · 6s · audio" example bills
  $1.82. That is about the V2V rate (6 × $0.30492 = $1.83), not T/I2V
  ($1.53), so a reference run with a reference video may bill at
  Video-to-Video. The estimate prices reference runs at T/I2V, as Seedance
  2.5's are. The cost Runware returns on the finished task is what the ledger
  files. The rate model cannot condition on reference clips today.
- **Only Runware**: Atlas, Kie and fal sell 2.6 at higher prices, so they were
  not added.
- **Not offered, and why**:
  - Extend (`settings.operation: "extend"`): no Runware model here has an
    extend surface. Every extend is either unwired or edit-only.
  - `duration: "auto"` outside edit: the app's duration control is a number
    range, and "auto" could not be estimated.
  - `bitrateMode`: there is no generic control for it; the vendor default is
    `standard`.
  - `operation: "reference"`: it is optional, and the inputs already pick the
    task, as on Seedance 2.5.
  - Draft preview: neither page has one.
  - Also not offered: `seed`, `numberResults` above 1, WEBM/MOV output, and
    `safety`.

## Muse Image 2 (Runware)

- **Catalog** (`museImage2()`): label `Muse Image 2`, file code
  `muse-image-2`, modes Text and Image. Last in the Runware image list. **The
  Runware default image model is unchanged.**
- **References**: up to 10 `inputs.referenceImages` (`imageInput:
  'reference'`), cited in the prompt as `@Image1`, `@Image2`.
- **Thinking** (`qualities`, field `thinkingLevel`, label "Thinking"): Low or
  High (default, the vendor's). `settings.thinkingLevel` is always sent. The
  price is the same for both.
- **Sizes** (`RUNWARE_MUSE_IMAGE_2_DIMENSIONS`): 1K (default) and 2K pairs for
  1:1, 16:9, 9:16, 4:3, 3:4, 3:2, 2:3, 21:9, all on the 16 px grid. Each pair
  passes `museImage2DimensionsError` (edges 241–4288; after rounding up to 16,
  262,144–4,608,000 px and ratio 1:4–4:1), which the adapter also checks
  before sending.
- **Price**: $0.01 per image at every size, thinking level and input (list,
  `x-pricing`, unit `output`), with no sale. The page's four examples all bill
  $0.01.
- **Not offered**:
  - `advancedFeatures.watermark` (as asked);
  - PNG/WEBP output (JPG is the default);
  - `numberResults` above 1;
  - `safety`;
  - Muse Video 2 (skipped as asked).

## TBC Mischief 2 and Mischief 1 (fal)

- **Mischief 2** (`lib/fal/catalog.ts`, id `mischief-2`, file code
  `mischief-2`): one endpoint, `tbc/mischief/mischief-2/image-to-video`,
  serves three variants.
  - Text: no `image_url`. fal has no separate text-to-video endpoint.
  - Image: `image_url`.
  - Frames: `image_url` + `end_image_url`. The end frame needs the first.
  - Controls:
    - `duration`: integer enum 5/10/15, default 5, 24 fps;
    - `aspect_ratio`: 16:9 or 9:16, default 16:9;
    - `audio`: default on;
    - `prompt_processing`: `enhanced` (default) or `original`;
    - `image_transform` (`center_crop`/`resize`): image and frames only.
  - Prompt 1–2,000 characters (`withPromptLimit`). The app always sends the
    user's prompt; fal's default is an example ad script.
  - **Price**: $0.02 per requested second at 768p, with or without audio.
- **Mischief 1** (id `mischief-1`, file code `mischief-1`): image-to-video
  only. Both prompt and `image_url` are required, so the model has no text
  variant and appears only in the image rack.
  - Controls: `duration` 3 or 5 (default 5, 16 fps); `resolution` 480p or
    720p (default 720p); `image_transform`; `prompt_processing`.
  - No audio and no aspect ratio.
  - **Price**: $0.005 per second at 480p, $0.01 at 720p.
- **Pricing** lives in `FAL_RATES` (`lib/spend/rates.ts`). Mischief 2 has one
  `*` entry (no resolution control), and Mischief 1 is keyed by resolution.
  Neither has an overrun or a sale.
- **MCP**: both are generated from `FAL_VIDEO_MODELS` (`describeModels`), with
  numeric `duration` options.
- **Not offered**: `seed` (the vendor picks a random one).

## Tests

- `tests/providers/seedance-2-6.test.ts`
- `tests/providers/muse-image-2.test.ts`
- `tests/fal/mischief.test.ts`
- `cloud/tests/dec-21-models.test.ts`

Lists that enumerate the catalogs were updated: the fal catalog and
workspace, the Runware image order (Ideogram 4.6, Nano Banana 3, P-Image-2,
the generation interface) and the media-id inputs.
