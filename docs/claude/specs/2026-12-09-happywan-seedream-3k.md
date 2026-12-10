# HappyWan on Atlas, and Seedream 5.5 3K (2026-12-09)

Two Atlas additions, both read 2026-12-09 from the model pages
(`https://www.atlascloud.ai/models/{id}`), their schemas under
`static.atlascloud.ai/model/schema/`, and the public catalog
`https://api.atlascloud.ai/api/v1/models`.

## HappyWan (Alibaba)

| Id | Modes | Inputs |
|---|---|---|
| `alibaba/happywan/text-to-video` | text | prompt |
| `alibaba/happywan/image-to-video` | image, frames | `image`, optional `last_image` |
| `alibaba/happywan/reference-to-video` | reference | `reference_images` ≤ 50, `reference_videos` ≤ 10, `reference_audios` ≤ 10 |

- **List prices, per second of video:** 480p $0.05, 720p $0.10, 1080p $0.20
  (each page's SKU table). The catalog API shows origin $0.05 with
  `discount: "90"` (actual $0.045): the 480p list with a 10% launch discount
  that has no end date. It is not a rate and has no window in
  `model-promotions.ts`, and the Giveback does not cover HappyWan.
- **Duration** is any whole 2–45, or `-1` (smart, the vendor default). Smart
  is billed hold-then-settle (held at 45 s). The app has no smart-duration
  concept, so it offers a 2–45 range with a 5 s default and always sends a
  fixed length; a fixed length is held and charged at exactly its own price,
  so the estimate is the charge.
- **Audio:** `generate_audio` defaults to true, same price either way. The
  Atlas adapter has no field that maps to it, so there is no `supportsAudio`
  switch and every clip has sound (said in the note).
- **Aspect ratio:** text and reference offer the six explicit ratios. `auto`
  (vendor default) is left out for the Seedance 2.5 reason: the Worker's ratio
  list has no `auto`. Image-to-video has `aspectRatios: []` and is in
  `SHAPE_FROM_FIRST_FRAME`, so no ratio is sent and `auto` matches the frame
  (its enum has no 3:2 or 2:3 either).
- **Reference clips:** `ATLAS_HAPPYWAN_REFERENCE_CLIPS` — videos 10, 2–45 s
  each, 45 s combined, MP4/MOV, 24–60 fps, edge 240–4096, ≤ 8:1, 100 MB (app
  ceiling; Atlas allows 200 MB); audio 10, 2–45 s each, 45 s combined, MP3/WAV,
  15 MB. Audio or video alone is a valid reference set. Atlas reference clips
  still need a background job (hosted URL; Atlas takes no base64 video).
- **Reference-video billing is not estimated.** Atlas bills each reference
  video second at the output rate (capped at 45). The spend estimate prices
  the generated length only, and the reference-to-video note says so.
- **Prompt citations** are `图1` / `视频1` / `音频1`. No `VideoPromptSyntax`
  exists for that, so the tray's tokens still read "Image 1"; the note tells
  people the vendor's form.

Not added: `video-edit`, `video-extend` (follow-up), `alibaba/happywan-prime/*`.

## Seedream 5.5 3K

Atlas added a 3K tier on 2026-12-03: `sku_3k`, "more than 4.63 million
pixels", $0.079 list, plus $0.008 per input image on edit (every input). The
eight pairs (Atlas's "max" presets, each ≤ 8,294,400 px) are in both size
enums: 1:1 2880², 16:9 3840×2160, 9:16 2160×3840, 4:3 3264×2448, 3:4
2448×3264, 3:2 3504×2336, 2:3 2336×3504, 21:9 4368×1872.

- Sizes are `2K, 3K, 1.5K, 1K`. 2K stays first: it is the vendor default and
  the first size is what an absent or unknown choice resolves to.
- Giveback (same window, to 2026-12-31T15:59:00Z): 3K $0.0553, input image
  $0.0056, in both Seedream 5.5 windows.
- The studio's remembered-size field lists 1.5K and 3K so a choice survives a
  reload; each engine still narrows it to its own list.
