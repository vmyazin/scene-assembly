# Atlas FLUX.1 [schnell] retirement (2026-12-30) and Z-Image Turbo

## Source

Atlas Cloud's email, received 2026-12-25 03:53 UTC: twelve older models "stop
working on Wednesday, December 30 at 08:00 UTC (12:00 AM PT)". For
`black-forest-labs/flux-dev` and `black-forest-labs/flux-schnell` it names
`z-image/turbo` ($0.015 per image) or `black-forest-labs/flux-3/text-to-image`
($0.0275), and warns that "Parameter names differ, so changing only the model
ID may not work." The date comes only from the email: the flux-schnell model
page and llms.txt do not carry it. Of the twelve ids, only flux-schnell is in
this app (Atlas catalog). FLUX schnell on other providers (Cloudflare's free
engine) is unaffected. FLUX 3 image is not added here.

## What changes at the instant

`retirement: { at: Date.parse('2026-12-30T08:00:00Z'), label: 'Dec 30',
replacedBy: 'z-image/turbo' }` on the Atlas entry. The entry stays, because
jobs, ledger rows and library cards name it.

- **Picker.** "Retiring Dec 30" on the row (tooltip names Z-Image Turbo) until
  the instant; hidden after. The image rail draws it as a warn tag, because
  the rail layout has no badge slot. `useSaleClock` redraws at the instant.
- **Default.** `DEFAULT_MODELS` is the listed table and is not rewritten.
  Every reader goes through `defaultModel(provider, kind, at = Date.now())`,
  which returns a retired default's successor once its instant has passed.
  Readers: `resolveModel` (the image workspace, `/api/generate`,
  `/api/providers/video`), the picker's Default tag, and the store's initial
  values (import time, but they are stored selections that `resolveModel`
  re-resolves at render). The Worker has no reader of the default.
- **Stored selections.** `resolveModel(provider, kind, requested, at)` sends a
  stored id past its dated retirement to `retirementSuccessor`: same catalog,
  same kind, current, and sharing an input mode. Runware Wan 2.6 Flash (image)
  names Wan 3.0 (reference only here), so it is not handed over and keeps the
  old rule (hidden unless selected). The image rail shows a note when a stored
  choice was handed over.
- **History and in-flight jobs.** Nothing that reads a submitted job uses
  `resolveModel`: polling uses the stored vendor task id, settling and labels
  use `findModel` on the stored id. A FLUX job accepted before the instant
  finishes, is labelled "FLUX.1 [schnell]", files as `flux-1-schnell`, and is
  billed $0.003.
- **Agents and the Worker.** `describeModels(providers, at)` drops a model
  past its retirement (list_models, routing, Fill with AI); before it the model
  is listed with `retiresAt` and `replacedBy`. `prepareRequest` and the
  Worker's `validateRequest(env, value, at)` refuse it at acceptance with "…
  was retired by the vendor on Dec 30. Use Z-Image Turbo (z-image/turbo)
  instead." Not a remap: the caller priced the old model. The dispatch-time
  `validateAggregatorRequest` does not check the date, so a job accepted a
  moment before the instant is not failed by this app.

## Z-Image Turbo

- **Price.** $0.015 per image: Atlas's calculator (`POST
  /api/v1/model/calculate`, `{"model":"z-image/turbo"}`: origin 0.015, price
  0.015, discount 100) and llms.txt on 2026-12-25. The $0.005 stored since
  August was stale.
- **Schema** (`static.atlascloud.ai/model/schema/z-image-turbo.json`):
  `prompt`, `size` (512–2048 a side, default `1024*1536`), `seed`,
  `prompt_extend`, `enable_sync_mode`, `enable_base64_output`. No `image`, no
  `num_images`, no safety field. FLUX.1 [schnell]'s schema has `image`,
  `mask_image`, `strength`, `size`, `num_images` (1–4), `seed` and
  `enable_safety_checker`.
- **Catalog fix.** The entry listed `modes: ['text', 'image']` and
  `maxInputImages: 1`; Atlas drops an unknown field in silence, so an image run
  was billed and the reference ignored. It is now text only, and the adapter
  sends `{ model, prompt, size }` only (no `num_images`: one request is one
  image, which is what the ledger bills).
- **Normalisation.** The size comes from the same `ATLAS_IMAGE_DIMENSIONS`
  table FLUX used, every pair inside 512–2048; an unknown ratio is square.
  Neither model lists sizes, qualities, backgrounds or reference uses, so no
  other saved value travels. A stored image run on a handed-over FLUX choice is
  refused in the workspace and in `/api/generate`, and the Worker refuses an
  image job on Z-Image Turbo, so a reference is never dropped. There is no
  count control anywhere (MCP refuses stray keys), so the count cannot differ
  from what is billed.
- **Relaxed filter.** Atlas FLUX.1 [schnell] is relaxable through
  `enable_safety_checker`. Z-Image Turbo's schema has no safety field, so it
  gets no rule: `useRelaxedFilter` reads the resolved model, is not offered,
  and a stored Relaxed preference sends Standard. The payload is unchanged.

## Not changed

The other eleven retiring Atlas models (not in this app), HappyWan
video-extend, FLUX 3 image, any sale. Other text-only image models in the
image workspace still accept a reference in an image feature on the browser
path, where the adapter drops it (pre-existing; the Worker refuses those).
