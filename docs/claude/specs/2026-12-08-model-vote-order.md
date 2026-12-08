# Model pickers ordered by the user's own votes (2026-12-08)

Request: "sort models from each provider based on the votes they received from the
user, better votes - higher position."

## What a vote is
The only votes in the app are result ratings (`lib/results/rating.ts`: `down` / `good`
/ `great`). Browser library: `GalleryRecord.rating` with `provider` + `modelId`.
Cloud library: `account_assets.rating`, with provider and model inside `metadata_json`.
A vote is per user and per (provider, model id); two providers can host one id.

## Score
`2 × Great + 1 × Good − 1 × Miss`; unrated counts for nothing (`modelVoteScore`).
- Three marks, not up/down: Great outranks Good; a Miss is a real negative signal.
- A sum, not an average: ten Goods say more than one lucky Great, and an average
  would let one run outrank a model that has served you for months.
- Sorted descending, stable. Ties — including every unvoted model — keep catalog
  order. So positive scores rise above unvoted, net-negative sink below unvoted, and an
  untouched picker is exactly the catalog order.
- Retired models (`deprecated` or past a dated `retirement`) keep their own slot;
  votes order only the current models, which fill the other slots. A vote cannot lift a
  model the vendor is removing above a live one. "Retiring <date>" models are current.
- Search filters the sorted list. Selection, catalog order and API model-id arrays
  (`mcp-models`, tests) are untouched; only picker rows move.

## Sources and cost
- Browser: one memoised pass over `useGalleryStore.records` (`browserVotes`), recomputed
  when the records array changes, so a new rating reorders the list live.
- Cloud (signed in): ONE `GET /api/account/model-votes` (`modelVotes` in
  `cloud/src/job-routes.ts`), a `GROUP BY` of the owner's rated, visible assets. No
  migration. Held in `store/useModelVotesStore.ts`, scoped to owner + epoch, read once
  and re-read by `rateAccountAsset` after a rating. A failed read leaves browser votes only.
- Browser and cloud counts are summed. A browser→cloud import copies the file, not the
  rating, so a result rated in both places counts twice; that is two deliberate votes.

## Where
All `ModelListbox` usages: fal video (`FalGenerationWorkspace`), Kie image rail and Kie
video, `ProviderVideoWorkspace` (every mode, edit included), and the three
`GenerationInterface` racks (Gemini, fal image, aggregator image). Single-model engines
draw no list. Kie's "default" tag still names the catalog's first model.
