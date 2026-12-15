# Atlas: Nano Banana 3, Kling 4.5 Preview, and the GPT Image 2.6 Giveback (2026-12-15)

Status: Implemented

## Context

Three Atlas Cloud changes, every figure read on 2026-12-15:

- Atlas now serves Nano Banana 3 (it was "Coming Soon" when NB3 went in on
  Gemini, fal, Kie, Runware and Comet on 2026-12-09) and puts it in its
  "$1M AI Giveback" at 50% off.
- Atlas launched Kling 4.5 Preview (text- and image-to-video, 3–45 s).
- GPT Image 2.6 on Atlas is in the same Giveback at 35% off, and its list
  price is no longer what the catalog stored: the $0.0146 / $0.0256 of
  2026-11-21 was that day's billed quote under an undated `discount: "80"`.
  Today's list is about three times that, so the stored rate understated
  every run, even during the sale.

**No paid or live generation call was made.** Sources: Atlas's read-only quote
endpoint (`POST https://api.atlascloud.ai/api/v1/model/calculate`; the
calculator wins over llms.txt and summary pages), the model pages, the schemas
under `https://static.atlascloud.ai/model/schema/`, and the public catalog
`https://api.atlascloud.ai/api/v1/models`. Every Atlas request in the tests is
a mocked fetch.

## Goals

- Add `google/nano-banana-3/text-to-image` and `google/nano-banana-3/edit` at
  LIST prices, with their 50% Giveback as dated windows.
- Add `kwaivgi/kling-v4.5-preview/text-to-video` and `/image-to-video` at the
  calculator's billed price (an undated discount, so no window).
- Fix GPT Image 2.6's stored rate to today's LIST and add its 35% Giveback
  windows.

## Non-goals

- No default, ranking or routing change for any provider
  (`DEFAULT_MODELS.atlas` stays FLUX.1 schnell / LTX 2.3 Quality; tested).
- No UI copy ranking providers beyond the model notes.
- No two-step "finish a draft" flow for Kling 4.5 (see Not exposed).
- No window for GPT Image 2.5 (see Pricing).

## Scope and implementation boundary

- `lib/providers/catalog.ts`: `atlasNanoBanana3()` and
  `ATLAS_NANO_BANANA_3_LIST_USD` (placed just before the Developer editions),
  `kling45Preview()` (right after Kling 4.0 Flash), and the GPT Image 2.6
  rate, price, notes and comment in `gptImage26()`.
- `lib/providers/model-promotions.ts`: four windows on the existing
  `ATLAS_GIVEBACK_STARTS_AT` / `ATLAS_GIVEBACK_ENDS_AT`
  (2026-12-08T00:00Z to 2026-12-31T15:59Z). Every price surface already calls
  `withModelSale`; nothing was reimplemented.
- `lib/providers/atlas.ts`: an `isAtlasNanoBanana3` branch in
  `atlasImageFields`; Kling 4.5 image-to-video added to
  `SHAPE_FROM_FIRST_FRAME`. Kling 4.5 otherwise uses the existing
  `image` / `last_image` wire.
- `lib/providers/output-size.ts`: `isAtlasNanoBanana3`; no pixel table.
- `lib/moderation/capabilities.ts`: comment only (no rule, see below).
- Tests: `tests/providers/atlas-nb3-kling-4-5.test.ts` (new),
  `tests/spend/model-promotions.test.ts`, `tests/spend/catalog-rates.test.ts`,
  `tests/providers/gpt-image-2-6.test.ts`.

Not touched: `.github/workflows/*`, the Worker (it reads the catalog
generically), defaults, vote order.

## What changed

### Nano Banana 3 on Atlas

- **Routes.** Text-to-image (`modes: ['text']`) and Edit (`modes: ['image']`,
  `reference_images`, 1–14, at least one). Labels "Nano Banana 3" and
  "Nano Banana 3 Edit", file codes `nano-banana-3-t2i` / `nano-banana-3-edit`.
- **Wire** (schemas `google-nano-banana-3-{text-to-image,edit}.json`):
  `aspect_ratio` (sent when chosen; enum `auto` plus 14 ratios, all of the
  studio's seven included), `resolution` (`1k`/`2k`/`4k`/`8k`, from the
  catalog so an absent or unknown choice is `1k`, the vendor default),
  `background` (`auto`/`opaque`/`transparent`, as Runware's NB3 offers), and
  on Edit `reference_images`. No `output_format` (the schema has none, and a
  transparent result is already RGBA PNG). Never sent: `thinking_level`,
  `enable_web_search`, `enable_image_search`, `mask_image`,
  `media_resolution`, `enable_sync_mode`, `enable_base64_output`. The
  text-to-image route has no image field, so a carried-over reference is not
  sent there.
- **Sizes** 1K, 2K, 4K, 8K (studio labels on lowercase presets). 4K and 8K
  are upscaled by Atlas and slower. No pixel pair is published, so the size
  control shows none.
- **Moderation.** No rule: Atlas's NB3 schema has no safety field, the same as
  Atlas Nano Banana 2 and 2.1. fal's NB3 rule is scoped to `provider: 'fal'`
  even though fal's edit endpoint id equals Atlas's edit id. Tested.

### Kling 4.5 Preview on Atlas

- **Routes.** Text-to-video (`modes: ['text']`) and image-to-video
  (`modes: ['image', 'frames']`: a first frame, or first + last). Atlas also
  accepts a last frame alone; that is not a mode here, as on HappyWan.
- **Fields** (schemas `kwaivgi-kling-v4.5-preview-{text,image}-to-video.json`):
  `prompt` (required on text, optional on image; 52,000 English / 22,000
  non-English characters, cap 22,000), `duration` integer 3–45 (default 10,
  billed for the requested length), `resolution` `480p`/`1080p` (default
  `1080p`, which is listed first so a missing choice resolves to and prices
  at the vendor default), `aspect_ratio` on text only (16:9, 9:16, 1:1, 4:3,
  3:4, 21:9), `image` / `last_image` on image (JPG/PNG ≤ 30 MB, ≥ 300 px,
  2:5–5:2). Image-to-video sends no ratio and declares `aspectRatios: []`.
- **Output:** H.264, 24 fps, 1080p = 1888×1072, 480p = 848×480, always a
  stereo AAC soundtrack with no switch, so no `supportsAudio`.
- The note says Atlas calls it a preview whose pricing and limits may change.

### GPT Image 2.6 on Atlas

- List rate $0.0485 an image (0.04847 rounded up) and $0.032 per edit input
  image, the first included. Price strings, notes, the long comment (11-21
  figures kept, 12-15 re-quote added), tests and docs updated.

## Pricing evidence (read 2026-12-15)

### Nano Banana 3 (per image; edit adds per input image)

| Source | 1K | 2K | 4K | 8K | Per input image | Used? |
|---|---|---|---|---|---|---|
| Calculator `origin_price` (list; `settles_on_usage`, thinking default) | $0.049 | $0.065 | $0.128 | $0.355 | $0.00168 (1 ref at 1K $0.05068, 3 refs $0.05404) | **Catalog rate** |
| Calculator `price` (`discount: "50"`, Giveback) | $0.0245 | $0.0325 | $0.064 | $0.1775 | $0.00084 | **Sale windows** |
| Calculator, 1K list by thinking level | minimal $0.0415 · default/medium $0.049 · high $0.0565 | | | | | Not sent; default applies |
| llms.txt "$0.0245 per image" | the 1K sale price | | | | | No |
| Catalog API actual $0.017 / origin $0.034 | matches no tier | | | | | No |

`google/nano-banana-3/reference-to-image` quotes identically to `/edit` and is
in the same sale; it is not in the catalog, so it has no window.

### Kling 4.5 Preview (per second, text = image, one frame = two frames)

| Source | 480p | 1080p | Used? |
|---|---|---|---|
| Calculator `origin_price` (list) | $0.0858 | $0.3198 | Documented only |
| Calculator `price` (`discount: "70"`, launch, **no end date**) | $0.06006 | $0.22386 | **Rate**, rounded up: $0.0601 / $0.2239 |
| Calculator totals | 3 s $0.18018 · 10 s $0.6006 · 45 s $2.7027 | 3 s $0.67158 · 10 s $2.2386 · 45 s $10.0737 | Tests |
| Model page table | $0.06006 | $0.22386 | Agrees |
| llms.txt | "$0.0601 per second" (480p only) | — | No |
| Catalog API | 0.06 actual / 0.086 origin (480p) | — | No |
| `draft-complete` (catalog API, "Try it" card) | — | list $0.32 / billed $0.224 | **Unverified**, not exposed |

By the repo rule an Atlas discount with no end date is not a rate window, so
the stored rate is the calculator's billed figure, as for Kling 4.0 Flash,
HappyWan and GPT Image 2.6 before its Giveback. Kling 4.5 is not in the
Giveback.

### GPT Image 2.6 (quality medium, as `atlas.ts` pins; Sunburst = Flare; `complexity` does not move the quote)

| Size | List (`origin_price`) | Billed (`discount: "65"`) |
|---|---|---|
| 1024x1024 | $0.04847 | $0.031506 |
| 1536x1024, 1024x1536 | $0.03896 | $0.025324 |
| 1024x768, 768x1024 | $0.03482 | $0.022633 |
| 2048x1152, 1152x2048 | $0.04136 | $0.026884 |
| 2560x1088, 1088x2560 | $0.03353 | $0.021794 |
| Edit, per input image (first included) | +$0.032 (1024²: 1 $0.08047, 2 $0.11247, 4 $0.17647) | +$0.0208 ($0.052306 / $0.073106 / $0.114706) |

1024x1024 is still the dearest size sent, so one rate covers every shape.
Other qualities at 1024x1024 (not sent), list: low $0.02972, high $0.05768,
xhigh $0.09866, max/auto $0.21572. Stored: list $0.0485 + $0.032; sale $0.0315
(four places, $0.000006 under the quote, like the other Giveback rates) +
$0.0208.

Claimed vs verified: the /giveback page's "from $0.0193" is the 2.6
low-quality 1024x1024 sale price ($0.019318); llms.txt's "$0.0551 per image"
is its own default quality and size. Neither is what this card sends.

GPT Image 2.5: Atlas's non-developer `openai/gpt-image-2.5-{sunburst,flare}/…`
ids are in the sale, but this app lists only the 2.5 **Developer** ids, which
quote a flat $0.03 with `discount: "100"` (no sale). No window for 2.5.

### The sale window

Atlas's /giveback page: "Promotional prices valid Dec 1 – Dec 31, 2026", no
clock time. The site banner (Nano Banana 3 50% off, GPT Image 35% off) was
created 2026-12-07T05:26Z and expires 2026-12-31T05:26:31Z, a display timer,
not the offer's end. The windows reuse the repo's Giveback constants:
`startsAt` 2026-12-08 (the first day the Giveback was read here; Atlas
publishes no per-model start, and its NB3 page was first published
2026-12-09) and `endsAt` 2026-12-31T15:59:00Z (Atlas's usual 23:59 UTC+8).
The catalog keeps list; `saleCopy` replaces the rate wholesale, so each edit
window carries its own `inputImageUsd` and text and edit are separate windows,
as for Seedream 5.5.

## Nano Banana 3 across providers (per image, 1K / 2K / 4K / 8K)

| Provider | 1K | 2K | 4K | 8K | Notes |
|---|---|---|---|---|---|
| Kie | $0.020 | $0.030 | $0.045 | $0.090 | `KIE_IMAGE_CREDITS`; kie.ai/pricing still "from $0.02 per image / from 4 credits" |
| Atlas Giveback (to Dec 31) | $0.0245 | $0.0325 | $0.064 | $0.1775 | + $0.00084 per input image |
| Comet | $0.02688 | $0.04032 | $0.09072 | $0.27216 | image output only, a floor |
| Runware | $0.0336 | $0.0504 | $0.113 | $0.34 | + $0.00168 per input image |
| Atlas list | $0.049 | $0.065 | $0.128 | $0.355 | + $0.00168 per input image |

Kie stays cheapest at every tier. Atlas's sale beats Comet barely at 1K and
clearly at 2K–8K, and beats Runware everywhere; Atlas list is the dearest.
Nothing ranks on this; only the catalog comment records it.

## Not exposed

| Item | Why |
|---|---|
| `google/nano-banana-3/reference-to-image` | Same price and sale as `/edit`, but its extra inputs (`video_clips`, `reference_documents`) cannot be sent from here, and `/edit` covers images at identical cost. No window (dead code for an absent model). |
| `google/nano-banana-3/{upscale,segmentation,dense-perception,layer-decomposition,svg-layering}` | Different tasks with no surface here. |
| NB3 `mask_image`, `enable_web_search`, `enable_image_search`, `thinking_level`, `media_resolution` | No control; search and high thinking change the price. |
| `kwaivgi/kling-v4.5-preview/draft-complete` | Takes `{model, draft_id, resolution: "1080p"}` only; prompt and length come from a completed 480p prediction of the same account within 14 days. The app has no two-step finish flow for Atlas. Price (list $0.32/s, billed $0.224/s) is catalog-API only; the calculator will not quote without a real completed draft id, so it is unverified. |
| Kling 4.5 last-frame-only | Valid at Atlas; not a mode here (as on HappyWan). |
| GPT Image 2.5 Giveback | Only the Developer ids are listed, and they are not discounted. |

## Unverified

- That Atlas bills the calculator's estimates; NB3 and GPT Image 2.6 settle on
  usage. A long prompt or large references may cost more.
- The `draft-complete` price (catalog API only).
- How long Kling 4.5's 30% launch discount lasts; without it the estimate
  understates by the list/billed ratio (≈1.43×).
- Whether the Giveback ends at 15:59Z or the end of Dec 31 in another zone.
- No live NB3 8K or Kling 4.5 run was made; very large 8K outputs have not
  been checked against the Worker's capture limits.
