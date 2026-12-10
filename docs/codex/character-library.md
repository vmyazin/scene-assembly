# Character library: implementation notes (Phases 1 and 2)

The design is `docs/codex/specs/2026-12-08-character-library-design.md`. Its Decisions
(2026-12-08) override its body. This note covers what Phases 1 and 2 built, where it
lives, and how to run and ship it.

Phase 2 added: Fill with AI for empty angle slots, promoting a Great-rated frame to an
angle, the Runware media id cache (and compiling against the vendor `maxImages` where it
applies), several characters as Kling elements on fal.ai edits, shot chaining in two
tiers, and the agent switch **Allow changing characters** with `add_character_view`,
`fill_character_angle` and `chain` on `generate`.

Phase 3 is not built: no voice step or voice consent, no Seedance audio references for a
character, no per-character Model ranking or consistency default, no voice on `generate`,
no per-Model averages in `get_character`.

## Where things live

| Concern | Files |
| --- | --- |
| Types, rules, handles, thresholds | `lib/characters/{types,rules,handle,thresholds}.ts`. Thresholds live only in `thresholds.ts` |
| Prompt compiler (studio and MCP) | `lib/characters/compile.ts`: `compileScene`, `referenceSupport`, `castDisabledReason`, `viewsSentAlone` |
| Guest storage | `lib/characters/{storage,idb-storage,memory-storage}.ts`. IndexedDB `scene-assembly-characters` |
| Browser store and account client | `store/useCharacterStore.ts`, `lib/characters/account-client.ts`. Scoped to owner and epoch |
| Wizard, library, cast strip, `@` autocomplete | `components/characters/`, `app/characters/`, `lib/characters/{wizard,wizard-deps,master-checks,paid-runs,cast}.ts` |
| Face scoring (shared by browser and container) | `lib/characters/scorer/`. `browser.ts` and `worker.ts` are browser only and dynamically imported |
| Result badges and reroll | `components/characters/ResultMatch.tsx`, `lib/characters/{result-match,reroll}.ts`, `store/useRerollStore.ts` |
| Account routes, R2 bytes, `canAccessCharacter` | `cloud/src/characters.ts`, migration `cloud/migrations/0016_characters.sql` (mirrored in `cloud/src/schema.ts`) |
| Several characters as Kling elements (Phase 2) | Capability `EditReferenceSpec.elements.characters` (`lib/providers/types.ts`), set only on fal.ai Kling O3 Pro and 4K Edit (`lib/fal/catalog.ts`, vendor pages cited). `elementSupport`, `castSupport`, `castModels`, `castEditPlan` and the elements branch of `compileScene` in `lib/characters/compile.ts`; `lib/characters/cast-edit.ts` merges the cast into an edit's files and plan. Studio: cast strip in fal.ai Edit video (`components/FalGenerationWorkspace.tsx`), cast offsets in `components/EditReferenceTray.tsx`. MCP: `compileCast` and `characterModels` in `cloud/src/mcp/tools/request.ts` |
| Shot chaining, Add this frame, Fill with AI (Phase 2) | Compiler `chain` input (`CompiledScene.chain`, `ResultCast.chain`) in `lib/characters/compile.ts`; capability `combinesWithFrames` (`lib/providers/types.ts`), set only on Runware Kling VIDEO 4.0 Flash. Frame check `lib/characters/chain.ts`, studio `lib/characters/chain-browser.ts`, `store/useChainStore.ts`, `components/characters/{ChainActions,ChainChip}.tsx`, wired in `components/ProviderVideoWorkspace.tsx`; `firstFrame` on the browser route and the Runware adapter; Worker `chainError` in `cloud/src/providers.ts` and the frame split in `cloud/src/provider-adapters/aggregators.ts`. Measured admission `lib/characters/admission.ts` and `lib/characters/add-view.ts`; `components/characters/PromoteFrame.tsx`; `fillOptions` in `lib/characters/paid-runs.ts`, `components/characters/FillWithAi.tsx` in the wizard's Angles step and the character detail |
| Provider media cache (Phase 2) | Shared rules `lib/characters/provider-media.ts`; studio `lib/characters/{browser-media,media-release}.ts`; Worker `cloud/src/character-media.ts` with its rows in `cloud/src/characters.ts`, migration `cloud/migrations/0017_character_media.sql` |
| Server-side scoring of agent jobs | `cloud/src/scoring/`, `cloud/containers/face-scorer/` |
| MCP | `cloud/src/mcp/tools/characters.ts` (`list_characters`, `get_character`), `characters` and `chain` in `cloud/src/mcp/tools/request.ts`, `match` in `jobs.ts` and `library.ts`, guide `app/docs/mcp/guide.md` |
| Agent character edits (Phase 2) | Switch `allowCharacterEdits` (migration `cloud/migrations/0018_agent_character_edits.sql`, `cloud/src/mcp/agents.ts`, consent page `components/account/AgentConsent.tsx`, agent settings `components/account/ConnectedAgentsPanel.tsx`). Tools `add_character_view` and `fill_character_angle` in `cloud/src/mcp/tools/character-edits.ts`; `addAgentView` and the `add-view` action of `canAccessCharacter` in `cloud/src/characters.ts`; a fill's admission after save in `cloud/src/scoring/fill.ts` (`admit-fill` step in `cloud/src/generation-runner.ts`). Server-side frame check for `chain`: `POST /frame` on the scorer container (`lib/characters/scorer/service.ts`, `cloud/containers/face-scorer/server.ts`), client `chainFrameFromAsset` in `cloud/src/scoring/client.ts`, staging `stageChainFrame` in `cloud/src/mcp/tools/references.ts` |

## Rules worth knowing before a change

- **Same compile everywhere.** `cloud/tests/mcp-characters.test.ts` runs one shared scene
  through the browser's `compileScene` and through MCP `estimate_cost` and `generate`, and
  expects identical bytes. Cast images go first. The caller's own references follow at
  `looseReferenceOffset`.
- **Access.** Only `cloud/src/characters.ts` queries the character tables. Each of its
  functions takes a `CharacterActor` and calls `canAccessCharacter`. An agent
  (`via: 'agent'`) may `read` and `reference`, plus `add-view` only when its
  **Allow changing characters** switch is on. Nothing else, ever: no create, no master,
  no description, no delete. Every row is
  `visibility = 'private'`, and a CHECK constraint keeps it that way until sharing is
  designed.
- **Consent.** `assertConsent` in `lib/characters/rules.ts` refuses to save a `photos` or
  `one-image` character without `realPersonConsentAt`. The browser store and the Worker
  both enforce it. `voiceConsentAt` exists in the schema for Phase 3 and nothing writes it.
- **Scores.** Results shown in the studio are scored in the browser (lazy, in a Web
  Worker). Jobs an agent started with a cast are scored by the container after the job is
  saved. If the container is busy or fails, the score stays `pending` and the owner's
  browser fills it in later through `POST /api/account/assets/:id/match`. Only the raw
  cosine and the scorer id (`sface-2021dec-int8@1`) are stored. Embeddings are never
  stored.
- **Model files.** YuNet and SFace (int8) are fetched from Hugging Face URLs pinned to a
  commit and checked against a SHA-256 on every read (`lib/characters/scorer/models.ts`).
  Set `NEXT_PUBLIC_FACE_MODEL_BASE_URL` to a same-origin folder holding the two files to
  serve them from the app's own origin, as the spec asks. The checksum still applies.
  The ORT wasm is copied to `public/ort/<version>/` by `scripts/copy-ort-wasm.mjs` on
  install, dev and build. It is gitignored. `.onnx` files are never committed.
- **Measured admission for generated or promoted views.** A view whose origin is
  `ai-fill` or `result-frame` must carry a measured match against the master image
  (`assertViewJoins` in `lib/characters/rules.ts`, enforced by the browser store and the
  Worker). The bar is `admitsView` in `thresholds.ts` (0.45; profile and full body keep
  the weaker-slot bar). An illustrated master with no face cannot be filled with AI.
- **Capacity by transport.** `referenceSupport` uses the vendor `maxImages` (bounded by
  the Worker's 16-reference job ceiling) only where the catalog entry has `mediaIds` and
  the Provider has a media cache (Runware today). Everywhere else the data-URI cap
  `clientMaxImages ?? min(maxImages, 5)` still applies. A stale cached id falls back to
  the image itself, one retry, never more.
- **Vendor capabilities are read, not guessed.** `mediaIds`, `combinesWithFrames` and
  `EditReferenceSpec.elements.characters` are set only on entries whose vendor page was
  read, with the URL and date in a catalog comment. The readings, including what was left
  off and why, are in the spec under Phases.
- **Chaining never sends a drifted frame.** Tier 1 (the last frame as one more reference)
  and tier 2 (a true first frame plus references, only where `combinesWithFrames`) both
  check the frame against every master of the previous shot first (`lib/characters/chain.ts`,
  the drift line). The studio does it in the browser; MCP `chain` asks the scorer
  container, and refuses with `scorer_unavailable` when it cannot.

## Local development

- Guest flow: `pnpm dev`, then **Characters** in the header or `/characters`.
- Without real face detection: add `?fakeScorer=1` to any URL in a development build. It is
  kept for the tab until `?fakeScorer=0`. It does nothing in production builds.
- Account flow: as `docs/codex/account-development.md` describes. Set `DEV_FAKE_SCORER=1`
  in `cloud/.dev.vars` for deterministic fake scores on agent jobs, because
  `pnpm --dir cloud dev` runs without containers.
  The same flag answers the chain frame check (`/frame`) for MCP `chain` locally.
- Phase 2 surfaces: **Fill with AI** is on each empty angle slot in the wizard's Angles
  step and on the character page (it needs a Connection with a multi-reference image Model,
  FLUX 3.1 Image on Runware first). **Add this frame to …** and **Continue from this
  shot** appear under a finished result that has a cast: the first only once the result is
  rated Great, the second only for a clip while a Runware, Atlas Cloud, PiAPI or CometAPI
  video workspace is open in Text to video or Character references. The chained frame then shows as a chip under the cast strip. Several characters as
  elements: fal.ai, Video, Edit video, Kling O3 Pro Edit or Kling O3 4K Edit.
- Tests never download a model or call a provider. Use
  `tests/characters/scorer/fake-scorer.ts` for scoring and `cloud/tests/mcp-harness.ts` for
  MCP.

## Shipping

1. Apply `cloud/migrations/0016_characters.sql` to production D1 before the Worker deploys.
   The deploy workflow reports a pending migration and stops. Migration 0016 only creates
   tables and indexes. It becomes immutable once applied.
2. The Worker now declares a second container, `FaceScorerContainer`
   (`cloud/containers/face-scorer/Dockerfile`, build context the repository root). Run
   `cloud/containers/face-scorer/smoke.sh` with Docker before the first deploy. See
   `docs/deployment.md`, "Face scorer".
3. The consent page and the MCP guide already state that results an agent makes with a
   character are compared to its master image on Scene Assembly's servers.
4. Phase 2: apply `cloud/migrations/0017_character_media.sql` and
   `cloud/migrations/0018_agent_character_edits.sql` to production D1 before the Worker
   deploys (both additive; 0018 must precede the Worker, which writes the column on every
   new agent). Rebuild and push the face scorer image so it has `POST /frame`; until then
   MCP `chain` answers `scorer_unavailable`. See `docs/deployment.md`, "Face scorer".

## Not verified yet

- The scorer Docker image has never been built, and the container has never run on
  Cloudflare. That covers `image_build_context`, `standard-1` sizing and cold start.
- Threshold calibration on generated faces. 0.36 and 0.45 are the spec's placeholders
  until Simon's manual comparison replaces them.
- Safari, Firefox and phones.
- Whether the two Models without `promptSyntax` read `Image N`.
- Phase 2: Runware's error for an unknown or deleted media id (`isStaleMediaError` is a
  heuristic), and whether Runware expires stored media.
- Phase 2: tier 2 chaining on Kling VIDEO 4.0 Flash rests on the page's shared file budget
  and numbering rule; no vendor example sends `frameImages` and `referenceImages` together.
- Phase 2: the `/frame` route of the scorer container has never run in a built image.
- Phase 2: fal.ai element image limits (at least 300 px a side, aspect 0.4 to 2.5) are not
  checked before upload.
