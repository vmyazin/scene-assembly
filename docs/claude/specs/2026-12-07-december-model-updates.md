# December 2026 model updates (2026-12-07)

FLUX 3.1 Image on Runware, MAI-Image-2.7 on fal, a new Atlas Kling 4.0 Flash
rate, and a dated "Retiring Feb 28" badge on Runware Wan 2.6 Flash. Every figure
was re-read from the vendor's public pages on 2026-12-07. No paid call was made.

## FLUX 3.1 Image (Runware `bfl:flux@3.1-image`)

Source: https://runware.ai/docs/models/bfl-flux-3-1-image (and `.md`,
`schema.json`). Released 2026-12-03. Text-to-image, and an edit from 1–10
`inputs.referenceImages` (9 with a mask, which is not offered).

| List price per image | 1K | 1.5K | 2K | 2.5K | 3.5K | 4K |
| --- | --- | --- | --- | --- | --- | --- |
| Quality | $0.03 | $0.042 | $0.06 | $0.13 | $0.203 | $0.28 |
| Fast | $0.015 | $0.024 | $0.04 | $0.066 | $0.089 | $0.11 |

- **Mode.** `settings.mode` is `fast` or `quality` (default quality). It reuses
  the Ideogram `qualities` control: the app-side value stays `quality`, and
  `qualities.field: 'mode'` renames the wire key, `label: 'Mode'` the control.
  Always written, so the estimate and the charge name one tier.
- **Size.** Six tiers (1K about 1 MP … 4K about 16 MP). Text-to-image sends
  `width`/`height` from `RUNWARE_FLUX_31_DIMENSIONS` (16-px grid, at or under the
  tier's nominal pixels) so the Shape chip decides the ratio. With references it
  sends `resolution` instead: the vendor then matches the first reference's
  ratio, and forbids `resolution` beside `width`/`height`. **Unverified:** where
  one tier ends and the next begins is not published; the pairs sit under each
  nominal count, and only 1024² and 1216×832 (billed 1K in the page's examples)
  are confirmed. The vendor's returned `cost` is what the ledger files.
- **References cost the same.** The page's reference-to-image example (1.5K,
  quality) bills $0.042, the list figure.
- **Sale.** "50% OFF until December 17, 2026". The page's script carries
  `endsAt = "2026-12-17T16:00:00Z"` (midnight Dec 18 in UTC+8), used as
  published. The catalog keeps list; `FLUX_31_IMAGE_PROMOTION` in
  `model-promotions.ts` holds the page's sale figures (3.5K is $0.102 and
  $0.0445, not exactly half). `GenerationInterface` now calls `withModelSale`
  for the selected model and each picker row, and `useSaleClock`, because the
  image workspace had no sale until now.
- **Not offered:** mask (`inputs.maskImage`) and `settings.boundingBoxes` (no
  Runware image model here has an editor for them), `settings.grounding` (price
  unpublished), `safetyTolerance`.
- **Position:** after Ideogram 4.6 Precise Edit, so nobody's first-run list moves.
- The Runware reference cap in the Worker validator and agent schema moves from
  5 to 10; older models keep their own `maxInputImages`.

## MAI-Image-2.7 (fal `fal-ai/mai-image-2.7`, `/edit`)

Sources: https://fal.ai/models/fal-ai/mai-image-2.7 and `/edit` (page, `llms.txt`,
queue OpenAPI). Internal id `mai-image-2.7`, listed after Nano Banana 2.1.

- Input: `prompt` (≤ 20,000), `image_size` (seven presets: square_hd, portrait/
  landscape 4_3, 3_2, 16_9), `resolution` 1K or 2K. Edit adds `image_urls`, 1–5
  (the page's blurb says "two"; the schema says five and wins). `background` and
  `output_format` are not offered (defaults: opaque PNG).
- The studio's shapes map through `maiImageSize`; 21:9 is not offered in this
  model's Shape chip and snaps to 16:9 if a reference carries it.
- Billing is per token ($5/M text in, $8/M image in, $34/M image out). 1024²
  is 1,024 image tokens, $0.034816, rounded up to $0.0001: **$0.0349**. An edit
  adds 1,024 input tokens per 1K reference ($0.008192 each; $0.043008 before
  rounding). Text tokens are extra and not counted.
- **2K is not published.** It is estimated at four times the pixels, $0.1396.
  The page also reports `status: unlisted` in its metadata.
- Atlas still lists only MAI-Image-2.6 ($0.0792 / $0.0891); it is untouched.

## Atlas Kling 4.0 Flash: $0.0857 / s

$0.0857 per second for every variant (text, image, reference), matching Atlas's
calculator. The calculator wins over the home page, as for every Atlas model.
Evidence on 2026-12-07: the calculator (`POST /api/v1/model/calculate`,
`{model, duration, resolution}`) returns origin $0.12246 and $0.085722 billed for
text, image and reference alike; llms.txt says $0.0857 (text, image) and $0.0659
(reference); the home page's "standard price of $0.094 per second" is not the
rate. The discount has no end date, so there is no promotion window. No audio or
resolution variant exists (720p only).

## Retiring badge (Runware Wan 2.6 Flash)

Source: https://runware.ai/docs/changelog/models, 2026-12-02, "Removal on
February 28, 2027 at 16:00 UTC", migrate to Wan 3.0 (`alibaba:wan@3.0`). That is
Mon Mar 1 2027 00:00 UTC+8 and **13:00 in São Paulo on Sun Feb 28** (UTC−3).

`ProviderModel.retirement = { at, label, replacedBy }` is generic. `at` is the
instant as the vendor states it; `label` is a stored string, the UTC date of
`at` ("Feb 28"; the vendor's UTC+8 calendar says Mar 1). `retirementBadge`
(`lib/models/retired.ts`) yields "Retiring Feb 28"
with a tooltip naming the successor, and the row also speaks it. From `at`,
`hideRetiredModels` treats the model like `deprecated` (listed only while
selected), and `useSaleClock` redraws at that instant. `list_models` carries
`retiresAt` and `replacedBy`. The model stays runnable. Wan 3.0 is
reference-mode in this app, so it is not an image-mode replacement.
