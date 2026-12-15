# Nano Banana 3 on Gemini, fal, Kie, Runware and Comet (2026-12-09)

> **Follow-up 2026-12-15:** Atlas now serves NB3 and is added
> (`google/nano-banana-3/text-to-image` and `/edit`, list $0.049 / $0.065 /
> $0.128 / $0.355, 50% Giveback through Dec 31). See
> `docs/claude/specs/2026-12-15-atlas-nb3-sale-kling-4-5.md`. The "Not added:
> Atlas" line below is superseded.

Google made `gemini-nano-banana-3` GA on 2026-12-08. It sits **beside** Nano
Banana 2.1 on five providers. It is not the default anywhere, 2.1 is not
retired, and Nano Banana 2 still says `replacedBy: 2.1`. Google has announced
no shutdown or successor for 2.1, so marking it retired would put a "Retired"
tag on the cheapest current Google model.

Research, prices and the vendor pages it came from are in
`/workspace/nb3-availability-20261209/availability.md`. Every page below was
read on 2026-12-09.

## Ids, sizes and prices

| Provider | Id(s) | Sizes | Price per image | Where |
|---|---|---|---|---|
| Gemini | `gemini-nano-banana-3` | 1K 2K 4K 8K | $0.0336 / $0.0504 / $0.113 / $0.3402 (tokens: 1120 / 1680 / 3780 / 11340 at $30/M) | `gemini-catalog.ts`, `GEMINI_IMAGE_RATES` |
| fal | `google/nano-banana-3`, `google/nano-banana-3/edit` | 1K 2K 4K 8K | **derived** ≈ $0.0395 / $0.0593 / $0.1334 / $0.4002 (Google's tokens × fal's $35.294/M) | `lib/fal/catalog.ts`, `FAL_RATES` |
| Kie | `nano-banana-3` (one market model) | 1K 2K 4K 8K | 4 / 6 / 9 / 18 credits = $0.02 / $0.03 / $0.045 / $0.09 | `lib/kie/catalog.ts`, `KIE_IMAGE_CREDITS` |
| Runware | `google:gemini-nano-banana@3` | 1K 2K 4K 8K | $0.0336 / $0.0504 / $0.113 / $0.34 + $0.00168 per input image | `RUNWARE_MODELS` |
| Comet | `gemini-nano-banana-3` | 1K 2K 4K 8K | $0.02688 / $0.04032 / $0.09072 / $0.27216 (image output only) | `COMET_MODELS`, `comet-gemini.ts` |

Not added: Atlas ("Coming Soon"), PiAPI (not listed), Cloudflare and
Pollinations (FLUX-only paths), and every NB3 extra (masks, upscale, SVG
layering, layer decomposition, segmentation, video-to-image).

## Rules that are easy to break

- **No sampling parameters.** Google returns 400 for `temperature`, `topP`,
  `topK` and `seed` on NB3. The Gemini image path never sent them; the Comet
  Gemini body sends only `contents` and `generationConfig`; fal and Kie build
  bodies from catalog fields only and neither lists `seed`; Runware's NB3
  schema has none. Tests pin each body.
- **8K only where it is published.** Each catalog lists its own sizes. The
  studio narrows a remembered size per engine: Gemini through
  `geminiImageSize`, fal through `falResolution` (an 8K left over becomes 4K
  on 2.1 and 2K on MAI, instead of an enum fal rejects), and aggregators
  through `providerImageSizes`. The remembered-size carry-over field lists 8K so
  an 8K choice survives a reload; the fallback size control does not.
- **Runware honours the Shape chip with exact pairs.** Runware's NB3 takes
  `resolution` *or* `width`/`height`, and its `width`/`height` is a fixed
  enum. `RUNWARE_NANO_BANANA_3_DIMENSIONS` copies the page's table (14 ratios
  × 4 tiers), and the adapter always sends the pair, never `resolution`
  (which alone lets the model take the ratio from the first reference or the
  prompt). The pair's tier is the tier billed.
- **Comet runs on a different route.** `gemini-nano-banana-3` on Comet is
  `POST /v1beta/models/{model}:generateContent` with `x-goog-api-key`, not
  the OpenAI-compatible `/v1/images/generations`. It is synchronous, so it
  answers through the same `ImageResult` (base64) as Comet's GPT models: the
  browser route returns it and the Worker stages it with `stageImage`. Parts
  with `thought: true` are intermediate drafts; the last non-thought image
  wins. References go as `inlineData` parts, so a hosted URL is refused.
- **Reference caps.** Runware and Comet background image jobs now allow 14
  (`AGGREGATOR_IMAGE_CAP` in the Worker and in `model-schema.ts`). Every other
  model is still held to its own `maxInputImages`: FLUX 3.1 stays at 10, and
  Comet's OpenAI-route models have none (one) and are text-only.

## Decisions

- **Placement.** Gemini and fal: directly after 2.1, so `[0]` (the default)
  is still 2.1. Kie: after Kie's existing Nano Banana Pro and 2 (Kie never
  had 2.1); the default stays `nano-banana-pro`. Runware: last image model.
  Comet: after `qwen-image`; the default stays GPT Image 2.6 Sunburst.
- **Background (auto / transparent / opaque).** Included where it is a
  catalog field or an existing control: fal (a catalog field; the studio's
  Background chip now also reads a fal model's `background` field, and fal's
  default `output_format` is already PNG), Kie (a catalog field; transparent
  returns PNG), Runware (`backgrounds` on the entry; the adapter writes
  `settings.background` and `outputFormat: "PNG"` for transparent, since
  Runware defaults to JPG). Not on Gemini (`@google/genai` 2.30.0's
  `ImageConfig` has no `background`; bumping the SDK is out of scope) and not
  on Comet (its NB3 schema is unverified).
- **fal high thinking** is an estimate: 1K–4K reuse 2.1's measured deltas,
  8K is the 4K delta × 3 ($0.03), the ratio of the tiers' image tokens.
- **fal Relaxed.** NB3's OpenAPI lists the same `safety_tolerance` 1–6, so
  the fal Nano Banana rule now covers it (label "fal Nano Banana 2 and 3").
- **Kie price** is kept in `KIE_IMAGE_CREDITS` with `kieImageListUsd`, and in
  the model's description. Kie jobs are still filed from the balance change,
  and the Kie image rail has no price column, so nothing else reads it yet.
- **Comet ledger.** Comet reports no per-run cost, so the catalog rate prices
  the run (browser capture and the Worker's estimate both pass the tier). It
  is image output only; prompt, reference and thinking tokens are extra.

## Unverified

- fal per-image prices are derived from token rates, not quoted.
- Whether fal forwards `seed` to Google (it is never sent here).
- Comet's NB3 request schema: its quickstart only shows 2.1.
- Very large outputs: an 8K PNG can exceed the Worker's 24 MB inline output
  cap (`MAX_INLINE_OUTPUT_BYTES`), which would fail a Gemini or Comet
  background job at `result_size` after the charge. No live 8K run has been
  made. Google also says 4K/8K at high thinking can take several minutes.
- `GEMINI_INPUT_TOKENS_PER_IMAGE` stays 560 per reference; Google's NB3 page
  only states 1,120 for upsampled inputs.
