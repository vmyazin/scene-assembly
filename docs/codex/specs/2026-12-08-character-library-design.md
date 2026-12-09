# Character library: reusable characters with a measured match score

**Status:** Proposed design

**Date:** 2026-12-08

Simon's product requirements for this feature are approved. This document is the design that answers them and still needs his review. On 2026-12-08 Simon answered six of its eight open questions; those answers are recorded as decisions in [Open questions for Simon](#open-questions-for-simon) and applied to the sections they touch. Two questions are still open. It changes no code. Paths marked **(new)** do not exist yet; every other path is in the repository at `fc1c4b5`.

## Context

Simon reports a recurring complaint on X about Kling and Higgsfield: a character's face, outfit and voice drift after three or four generations, so people pay for retakes over and over. That is product input from Simon, not something this spec measured.

Scene Assembly can already send identity references. The **Character references** Mode (`ProviderMode` `'reference'` in `lib/providers/types.ts`) sends views through `inputs.referenceImages`, and `docs/codex/specs/2026-08-30-wan3-reference-video-design.md` shipped it for Wan 3.0. That spec listed "reusable or named character libraries, Runware Media Storage UUID persistence, or cross-session reference packs" as non-goals. The research note behind it, `docs/codex/research/2026-08-30-runware-character-reference-video-models.md`, deferred Kling Elements and SkyReels reference groups "until the app has structured, named character assets".

So today a person re-uploads the same views for every clip, retypes the description, and judges by eye whether the face held. Nothing is reused and nothing is measured.

The position of this spec is that consistency is something we measure. Each character has one locked master image. Every result that includes the character gets a numeric face-match score against that master. The score gates what may join the character, flags drifted shots, and over time ranks Models by how well they hold this particular face.

## Goals

- A named, reusable character: locked face description, three to five views, one fixed master image, outfits as swappable looks, an optional voice sample.
- A creation wizard that is quick, shows a "consistency strength" meter throughout, and shows the price before every paid step.
- A face-match score on every result with a character, computed in the browser for results shown in the UI.
- `@Name` in a prompt compiles into the right images, prompt tokens and description for whichever Model is selected.
- Guests keep characters in the browser. Signed-in characters live in account storage, so a connected agent can use them over MCP.
- MCP tools to list and read characters, and `generate` / `estimate_cost` that accept them and compile exactly as the UI does.

## Non-goals

- Training or fine-tuning (LoRA or similar) on a person's face. Characters are reference images plus text.
- Face swap, or replacing a face in an existing clip. `docs/cursor/specs/2026-10-12-describe-source.md` already rules this out for the helper this design reuses.
- Recognising who a real person is. The score compares a result to one master image the user supplied. It never searches across characters or accounts.
- Sharing characters between users. Decided 2026-12-08: no sharing for now. The data model and access checks carry groundwork so sharing can be added later, but no sharing feature or UI ships (see [Sharing groundwork](#sharing-groundwork-ships-with-no-sharing-ui)).
- Timeline or project-level casting. A character belongs to a prompt, not to a timeline track.
- New provider Models. Phase 2 names two integrations that need catalog work; each must be read from vendor documentation first, as `lib/providers/catalog.ts` requires.

## Terms

Provider, Model, Mode and Connection are used as `docs/ui-terminology.md` defines them.

- **Character**: the saved asset described below.
- **View**: one image of the character. The **master** is the front view that is locked and always sent first. The UI always says "master image", never "master" alone, because the image workspace already has a Master prompt (`components/MasterPromptEditor.tsx`).
- **Look**: a named outfit, stored apart from the face.
- **Cast**: the characters attached to the current prompt.
- **Match score**: similarity between a face in a result and the character's master image, shown as 0 to 100.
- **Drift**: a match score below the drift threshold.

## What the code supports today

### Models that take reference images

Read from every `videoInputs.reference` entry in `lib/providers/catalog.ts`. "Sent today" is `clientMaxImages`, or `min(maxImages, 5)` where the entry has none, which is the rule in `components/ProviderVideoWorkspace.tsx`. The token column is what `clipToken` in `lib/providers/reference-clips.ts` writes for the entry's `promptSyntax`.

| Provider | Model | Model id | Vendor max | Sent today | Prompt token |
| --- | --- | --- | ---: | ---: | --- |
| Runware | Wan 3.0 | `alibaba:wan@3.0` | 10 | 5 | `Image 1` |
| Runware | Seedance 2.5 | `bytedance:seedance@2.5` | 30 | 5 | `@Image1` |
| Runware | Seedance 2.5 Flash | `bytedance:seedance@2.5-flash` | 10 | 5 | `@Image1` |
| Runware | HeyGen Video 1.0 | `heygen:video@1.0` | 9 | 5 | none declared |
| Runware | Kling VIDEO 4.0 Flash | `klingai:kling-video@4.0-flash` | 10 | 5 | `<<<image_1>>>` |
| Atlas Cloud | Seedance 2.0 Mini | `bytedance/seedance-2.0-mini/reference-to-video` | 9 | 5 | `Image 1` |
| Atlas Cloud | Seedance 2.0 Fast | `bytedance/seedance-2.0-fast/reference-to-video` | 9 | 5 | `Image 1` |
| Atlas Cloud | Seedance 2.5 | `bytedance/seedance-2.5/reference-to-video` | 30 | 5 | `@Image1` |
| Atlas Cloud | Seedance 2.5 Flash | `bytedance/seedance-2.5-flash/reference-to-video` | 10 | 5 | `@Image1` |
| Atlas Cloud | MiniMax H3 Developer | `minimax/h3-developer/reference-to-video` | 5 (app limit) | 5 | none declared |
| Atlas Cloud | Kling 4.0 | `kwaivgi/kling-v4.0/reference-to-video` | 10 | 10 | `@image_1` |
| Atlas Cloud | Kling 4.0 Flash | `kwaivgi/kling-v4.0-flash/reference-to-video` | 10 | 10 | `@image_1` |
| PiAPI | Kling 3 Omni | `kling-3-omni` | 5 | 5 | `@image_1` |

Notes that matter for characters:

- HeyGen Video 1.0 bills references differently: `referenceRate` is higher than `rate`, and each image after the first two costs $0.04. Reference runs stop at 15 seconds (`maxSecondsByMode`). The price shown for a cast must come from that table.
- MiniMax H3 Developer's limit of 5 is this app's, because the vendor schema publishes no ceiling.
- Two entries declare no `promptSyntax`. `clipToken` falls back to `Image N` for them. Whether those Models actually read that wording is to verify.
- Seedance 2.5 and 2.5 Flash also take reference audio (`referenceClips` in `lib/providers/reference-clips.ts`: 2 to 30 seconds, MP3 or WAV, up to 15 MB). That is the Phase 3 voice path.
- fal.ai, Kie.ai and CometAPI have no Model with a reference Mode today. `FalInputMode` and `KieInputMode` have no `'reference'` member.

### Findings that differ from the research note

- **No Model here combines a first frame with reference images.** `VideoRequest` carries one `images` array and one `inputField`, and `runwareCreateVideo` in `lib/providers/runware.ts` writes that array to a single field. The note's caveat about Gemini Omni Flash and MiniMax H3 not combining `frameImages` and `referenceImages` is moot in the current catalog. Omni is not a Runware entry; it lives in `lib/engines/gemini-video-catalog.ts` as Omni 1.2 Flash and its workspace takes one image. MiniMax H3 on Atlas Cloud uses a different model id per Mode, so the two inputs can never meet. HappyHorse 1.1, which the note says can combine a cast with an opening frame, is in the catalog only on CometAPI with text and image Modes.
- **Kling Elements exist only in edit Mode on fal.ai.** `EditReferenceSpec.elements` (one frontal still plus one to three angles) is declared for Kling O3 Pro Edit and Kling O3 4K Edit in `lib/fal/catalog.ts`, and `lib/providers/edit-references.ts` carries them as indexes. The Runware Kling entries say elements and voices are not offered.
- **SkyReels is not in any catalog.**
- **Seed is exposed only by Kie.ai.** `lib/kie/catalog.ts` lists a `seed` field on Kling 3.0, Seedance 2, Wan 2.7 (text and image), Hailuo 2.3 Pro, Grok Imagine and PixVerse V6, and on four image Models. None of those video Models has a reference Mode, so seed reuse and character references do not overlap on any Model today.
- **Runware Media Storage is already wired**, for video: `runwareStoreMedia` and `runwareDeleteMedia` in `lib/providers/runware.ts`, and `lib/providers/upload-video.ts`.

## The character asset

### What a character holds

- **Name and handle.** The name is free text. The handle is what `@` matches: letters, digits and underscores, unique per owner without regard to case. Handles that collide with vendor tokens are refused (`Image1`, `image_1`, `Video1`, `Audio1`, `Element1`, `actor1` and the same patterns with other numbers), because those strings already mean something in a prompt.
- **Locked face description.** One short paragraph about the face, hair and build. Once locked it is sent word for word in every shot.
- **Views.** One master plus up to four angle slots: three-quarter left, three-quarter right, profile, full body. Five views is the ceiling on purpose. Runware recommends three to five, and the research note caps the UI at the same number.
- **Master image.** Fixed at creation. It cannot be replaced or edited afterwards; a different face is a different character. It is always the first image sent.
- **Looks.** Each look has a label, an outfit description and optionally one image. A look never changes the face description.
- **Voice sample** (Phase 3). One clip of 10 to 30 seconds.
- **Provider cache.** Ids of copies already uploaded to a provider (a Runware media UUID, later a Kling element id if those prove reusable). The id belongs to one provider account, so the cache is scoped to the Connection.
- **Real-person consent.** A timestamp, set when the user ticks the real-person consent checkbox to confirm they may use this likeness. Decided 2026-12-08: the checkbox is part of the wizard.
- **Voice consent** (Phase 3). A separate timestamp, set when the user ticks the voice consent checkbox for the voice sample. Decided 2026-12-08: voice gets its own checkbox.

### Data shape

A design illustration, not final types.

```ts
type ViewSlot = 'master' | 'three-quarter-left' | 'three-quarter-right' | 'profile' | 'full-body';

interface CharacterView {
  id: string;
  slot: ViewSlot;
  mimeType: string; bytes: number; width: number; height: number;
  origin: 'upload' | 'ai-fill' | 'result-frame';
  /** Raw similarity to the master. Null for the master itself. */
  match: number | null;
  addedAt: number;
  blob?: Blob;            // browser copy; the account copy is an R2 object the browser never names
}

interface CharacterLook { id: string; label: string; description: string; viewId?: string }

interface ProviderMediaRef {
  provider: 'runware' | 'fal' | 'atlas' | 'piapi';
  /** Guest: a hash of the API key. Account: connection id plus revision. Never the key. */
  connection: string;
  viewId: string;
  kind: 'media-uuid' | 'kling-element';
  remoteId: string;
  createdAt: number;
}

interface Character {
  id: string;             // stable UUID; also the import id when a guest character is copied to an account
  ownerId?: string;       // account owner (user_id); absent for a guest character held in this browser
  handle: string; name: string;
  origin: 'photos' | 'one-image' | 'text';
  description: string; descriptionLockedAt: number | null;
  masterViewId: string; masterLockedAt: number;
  views: CharacterView[];
  looks: CharacterLook[];
  voice?: { mimeType: string; seconds: number; bytes: number };   // Phase 3
  realPersonConsentAt: number | null;
  voiceConsentAt: number | null;   // Phase 3; its own checkbox, separate from the face consent
  /** Always 'private' for now. Groundwork for sharing later; no sharing UI ships. */
  visibility: 'private';
  /** Which embedding model produced the stored match values. */
  scorer: string | null;
  providerMedia: ProviderMediaRef[];
  revision: number; createdAt: number; updatedAt: number;
}

/** Stored on a result, one per character in the scene. */
interface MatchScore {
  characterId: string;
  scorer: string;         // for example 'sface-2021dec-int8@1'
  cosine: number;         // median over sampled frames that showed the face
  min: number; minAtSeconds?: number;
  framesWithFace: number; framesSampled: number;
  scoredBy: 'browser' | 'server'; scoredAt: number;
}
```

No face embedding is persisted anywhere. The master's embedding is recomputed from the image when a scoring session starts and held in memory. Only numbers (scores) are stored.

### Browser storage for guests

Characters go in a new IndexedDB database, `scene-assembly-characters` (new), behind a `CharacterStorage` port with an in-memory adapter, the same arrangement as `GalleryStorage` in `lib/gallery/storage.ts` and `lib/gallery/memory-storage.ts`.

A separate database rather than a new object store in `scene-assembly-gallery`, for three reasons found in the code:

- `planEvictions` in `lib/gallery/eviction.ts` removes the oldest unpinned records to get under 500 MB, and to satisfy the 500-record ceiling it will remove pinned records too. A character must never be collateral in that.
- "Clear library" in `components/LibraryOverlay.tsx` calls `clear()` on the gallery store. Clearing results must not delete the cast.
- `lib/gallery/idb-storage.ts` is at `DATABASE_VERSION = 1` and rejects when another tab blocks an upgrade. A new database needs no upgrade of the gallery.

When the first character is saved, ask the browser for persistent storage (`navigator.storage.persist()`), which the app does not request today. If the browser declines, the character still saves and the library says plainly that the browser may clear it under storage pressure.

Views are re-encoded through `prepareReferences` in `lib/draft/ingest.ts`, the intake every reference already uses. That function changes the format, not the size, so characters add one step: a cap of about 2048 px on the long edge. A full character is then a few megabytes.

### Account storage for signed-in users

**Recommendation: signed-in characters live in account storage.** Browser-first is fine for guests, but an MCP agent runs in the cloud with no browser present, so anything it may reference has to be in D1 and R2.

Characters get their own tables in a new migration (`cloud/migrations/0016_characters.sql`, new), mirrored in `cloud/src/schema.ts` the way `AGENT_SCHEMA` mirrors `0013_agents.sql`:

- `account_characters`: owner (`user_id`, as on every account table), `visibility` (always `'private'` for now, see Sharing groundwork), handle, name, origin, description, lock timestamps, master view id, real-person consent timestamp, voice consent timestamp, `client_id` (the browser character id, unique per owner, for idempotent import), `revision`, `deleted`.
- `account_character_views`: character, slot, R2 object key, type, bytes, dimensions, origin, match, `deleted`.
- `account_character_looks`.
- `account_character_media`: view, connection id and revision, provider, kind, remote id.
- `account_asset_scores`: asset, character, scorer, cosine, min, frame counts, scored-by.

They are not rows in `account_assets`. That table is the library of results: `kind` is image or video, its `metadata_json` is a job request, `list_assets` returns it, and the PR #41 vote read (`modelVotes` in `cloud/src/job-routes.ts`) groups it. A master photo is none of those things. Scores get their own table for the same reason `CloudAsset.metadata` is kept a pure job request in `lib/account/contracts.ts`, and because a score is written after the asset, by a different actor.

Image bytes go in the existing private `ASSETS` bucket under a `characters/` key prefix and count toward `account_storage.used_bytes`, so the 1 GB quota in `docs/codex/specs/2026-09-04-optional-cloud-accounts-design.md` still bounds everything. Routes go through the same-origin `/api/account` gateway described in `docs/codex/account-development.md`.

In the browser, account characters are held in a store scoped to owner and epoch, the pattern `store/useModelVotesStore.ts` uses, so one account's cast can never appear under another. Image bytes are fetched on demand through short-lived links with an owner check between every await, as `addAccountAssetAsReference` in `lib/account/reference.ts` does. That function's caps apply: 120 MB to open, 20 MB after conversion.

### From guest to account

This follows the existing import rule: sign-in offers an import and never uploads silently, imports are resumable and quota checked, and guest data stays intact (`lib/account/import.ts`).

- After sign-in the character library shows two groups: the account's characters, and "On this browser only" with an **Add to account** action per character.
- Adding is a one-way copy keyed by the character's stable id, so retrying is safe and never duplicates.
- The browser copy stays and stays independent. There is no two-way sync, which removes most conflicts.

The conflicts that remain, and their rules:

- **Handle already used in the account.** Keep both. The incoming one gets a suffix (`mara_2`) and the user is told. Never overwrite, and never merge the views of two characters, because merging would bypass the master lock.
- **The browser copy changed after it was added.** Offer "Replace the account copy", "Keep both" or "Cancel". Replacement is refused if the master differs; that is a different character.
- **Two devices edit the account copy.** The server is the authority. Writes carry `revision`; a stale write is refused and the editor reloads. The master and a locked description cannot change, so only the name, looks and angle slots can collide.

### Sharing groundwork (ships with no sharing UI)

Decided 2026-12-08: characters are not shared for now. Simon asked that the infrastructure be set up so sharing can be added later. The groundwork below is data and access-check plumbing only. It ships with no sharing UI, no share links and no grants, and nothing a user can see changes.

- **Owner.** Every account character has an owner, the `user_id` column on `account_characters`. A guest's browser character has no owner row; it belongs to the browser that holds it, and becomes an account character only through the explicit "Add to account".
- **Visibility.** `account_characters` gains `visibility TEXT NOT NULL DEFAULT 'private'`. Every row is `'private'`, and no route or tool writes anything else. Later values (for example `'link'` or `'shared'`) are added by a later migration when sharing is designed.
- **One access check.** Every read and write of a character, from the `/api/account` routes and from the MCP tools, goes through one function in `cloud/src/characters.ts` (new), `canAccessCharacter(actor, character, action)`. Today it allows access only when the actor is the owner and `visibility` is `'private'`. A later share table or wider visibility plugs into this one function instead of being added to each route and tool.
- **What is not groundwork.** Sharing a likeness needs its own consent and abuse design, as the original question 4 noted. That design is not started here.

### Provider cache

A cached id is used only when its `connection` matches the Connection the job will run on. For an account that is `account_connections.id` plus `revision`, which changes when the key is replaced. For a guest it is a hash of the key held in `store/useAppStore.ts`. A mismatch means the cache entry is ignored and the image is sent directly.

Deleting a character, or a view, deletes the provider copies it knows about on a best-effort basis (`runwareDeleteMedia`). Whether Runware expires stored media on its own, and whether Kling element ids are reusable across requests at all, are to verify.

## The creation wizard

One dialog, six short steps, most of them skippable. The strength meter and its one line of advice stay pinned under the step bar from the first screen to the last.

```
+----------------------------------------------------------------------------------+
| New character                                                              [ x ] |
| Name > Master photo > Angles > Look > Voice > Test shot                          |
+----------------------------------------------------------------------------------+
| Consistency strength  [#########...............]  Good            1 of 5 views   |
| 3-5 clear views of the same face give the best results. More than that           |
| doesn't help.                                                                    |
+----------------------------------------------------------------------------------+
|  +----------------------+    Master photo checks                                 |
|  |                      |    [ok] One face                                       |
|  |    (master photo)    |    [!!] Face is too small, crop closer     [ Crop ]    |
|  |                      |    [ok] Sharp                                          |
|  |                      |    [ok] Even lighting                                  |
|  +----------------------+    [ok] Nothing covering the face                      |
|  [ Replace photo ]                                                               |
|                                                                                  |
|  This becomes the master image. It is locked when you continue and is always     |
|  sent first.                                                                     |
+----------------------------------------------------------------------------------+
|  Stored in this browser only.                        [ Back ]  [ Lock master ]   |
+----------------------------------------------------------------------------------+

Angles step, same frame:

| Consistency strength  [################........]  Great           3 of 5 views   |
|                                                                                  |
|  MASTER (locked)  3/4 LEFT       3/4 RIGHT      PROFILE          FULL BODY       |
|  +----------+     +----------+   +----------+   +- - - - - -+    +- - - - - -+   |
|  |  photo   |     |  photo   |   |  photo   |   | silhouette |   | silhouette |  |
|  +----------+     +----------+   +----------+   +- - - - - -+    +- - - - - -+   |
|   front            Match 91       Match 84      [ Add photo ]    [ Add photo ]   |
|                                                 [ Fill with AI  $0.03 ]          |
|                                                                                  |
|  Not added: IMG_2291.jpg looks like a different person (match 38).  [ Dismiss ]  |
```

The meter reads **Good** with a master that passes its checks, **Great** at three views, **Best** at five. The footer always states where the character is stored: "Stored in this browser only" for a guest, "Saved to your account" when signed in.

**1. Start.** Name the character, then choose a starting point: photos you have, one image, or a text description. Text generates a master portrait with an image Model; the price is shown first and the user approves the portrait or redoes it. Starting from photos or one image shows the real-person consent checkbox. Decided 2026-12-08: this checkbox is part of the wizard.

**2. Master photo.** Checks run live in the browser as soon as an image is dropped. Each has a fix hint:

| Check | How | Hint when it fails |
| --- | --- | --- |
| Exactly one face | Face detector count | "More than one face. Crop to one person." |
| Face size in frame | Face box against image area | "Face is too small, crop closer." |
| Sharpness | Edge variance inside the face box | "This looks blurry. Try a sharper photo." |
| Even lighting | Brightness of the two halves of the face | "One side is in shadow. Try even light." |
| Nothing covering the face | Detector and landmark confidence, eye-region contrast | "Sunglasses or hair cover the face." |

"Exactly one face" blocks. The others warn and lower the meter, because a stylised or illustrated character can fail them and still be usable. The occlusion check is the least certain of the five and needs a prototype before its copy is trusted.

**3. Angles.** Four slots with silhouette guides. Each new image is compared to the master before it is accepted. A rejected image is not added and gets a plain reason: "looks like a different person", "too dark", "no face found", "this is a front view, not a profile". The profile and full-body slots use a lower bar than the others, because face models are weaker at full profile and small faces (see the engine below); a full-body image with no usable face is accepted as an outfit reference and marked "not face-checked".

An empty slot offers **Fill with AI**. It runs a multi-reference image Model on the master and the views so far. The default is FLUX 3.1 Image (`bfl:flux@3.1-image`), which takes up to 10 references. Its catalog list price is $0.03 per image at 1K in Quality and $0.015 in Fast, and references cost the same as text runs. Quality is the default because the catalog note says it is better at keeping many references consistent. Runware's launch sale halves both until `2026-12-17T16:00:00Z`; the button reads its price through `withModelSale` in `lib/providers/model-promotions.ts`, never from a constant. Without a Runware Connection the wizard uses the cheapest connected image Model that takes two or more references, or explains which Connection is needed. Each generated angle is match-checked, shown for approval, and can be redone at the same shown price.

**4. Look.** The face description is written by the existing Describe source helper and is editable until the user locks it. The helper needs one addition: `describeSourceTask` in `lib/describe-source/prompt.ts` writes a 40 to 120 word scene paragraph, so characters need a third target that describes only the face, hair and build, and leaves out clothing, setting and camera. Outfits are added here as looks, each with its own short description and optional image.

This step sends the master image to a vision model through `app/api/describe-source/route.ts`. That is the one place in the wizard where the face leaves the browser before a generation, so the step says so and offers "Write it myself" beside it.

**5. Voice.** Optional clip of 10 to 30 seconds, or skip. Ships in Phase 3; until then the step is absent. Adding a clip shows its own voice consent checkbox, separate from the real-person checkbox in step 1 (decided 2026-12-08).

**6. Test shot.** A short, cheap clip on the recommended Model for the Connections the user has, with the price on the button. When it finishes, the result sits beside the master image with its match score. From there: **Save character**, or, if the score is low, a pointer to the weakest slot ("The profile view matches least. Replace it?"). The test shot can be skipped; the character saves without a baseline score.

Every paid step (portrait, AI fill, test shot) shows its price before the click, using the same estimate the run-cost button uses (`docs/claude/specs/2026-09-07-run-cost-on-button-design.md`).

## Consistency engine

### (a) The master is locked

The master image never changes. A new view joins the character only if its match to the master clears the **admission threshold** (0.45 raw cosine, a placeholder kept for now, decided 2026-12-08; see (b)). Comparison is always against the master, never against a view that was itself added later. That is what prevents drift creep: without it, each accepted image could be slightly further from the original than the last, and the character would walk away from itself.

### (b) Automatic scoring

A face-embedding model in the browser compares each result to the master. Results show the score, and a score under the **drift threshold** is flagged.

**Starting thresholds (decided 2026-12-08: keep the placeholders for now).** In raw cosine similarity for SFace: drift is flagged below 0.36, OpenCV's published same-person threshold on LFW (0.363), and a view is admitted at 0.45, deliberately stricter. The manual comparison in the test plan replaces them: collect same-character and different-character scores on generated results, then set admission where different-person acceptance is about 1% and drift where correct shots are rarely flagged. Because only the raw cosine and the scorer id are stored, changing the thresholds does not need rescoring.

- **Images:** detect faces, embed each, and give each character in the cast its best-matching face.
- **Video:** sample a few frames, not every frame. Five frames for a clip up to 15 seconds (first, quarter, half, three-quarter, last), one per three seconds beyond that, at most ten. The clip's score is the median over frames where the face was found; the lowest frame and its time are kept so the UI can point at where drift happened. Frames are read the way `sampleVideoStills` in `lib/video-frame.ts` reads them, from a Blob through an object URL, so the canvas is never tainted.
- **Display:** the stored value is the raw cosine similarity plus the scorer's id. The 0 to 100 number is a calibrated mapping of it, so thresholds can be tuned later without rescoring. Bands are green (holds), amber (check), red (drifted).
- **Not scored** is a real state, shown as such: no face in any sampled frame, the clip is too large to fetch, or the character is illustrated and the detector finds no face. The character still works; only the number is missing.

Scoring runs in a Web Worker so the studio stays responsive. Model files load only when a character is first used and are served from the app's own origin, so no third-party host sees a request.

**Requirement: for results shown in the UI, faces never leave the browser for scoring.**

#### Candidate libraries

| | face-api.js | MediaPipe (`@mediapipe/tasks-vision`) | ONNX Runtime Web + InsightFace ArcFace | ONNX Runtime Web + OpenCV Zoo YuNet and SFace |
| --- | --- | --- | --- | --- |
| Gives an identity embedding | Yes, 128 values | No. Detection and landmarks only | Yes | Yes |
| Download | About 6.2 MB recognition, 190 KB tiny detector, 80 to 350 KB landmarks, plus TensorFlow.js | Small detector models; runtime size to verify | Runtime about 12 MB (to verify). The ResNet weights are far larger; exact sizes to verify | Runtime about 12 MB (to verify), SFace 9.9 MB quantised or 38.7 MB full, YuNet small (size to verify) |
| Quality | 99.38% on LFW (project README) | Not applicable | Strongest of the four by reputation; figures to verify | 99.60% on LFW, 94.80% on the frontal-to-profile set CFP-FP (OpenCV tutorial) |
| Code licence | MIT | Apache 2.0 (to verify per package) | ONNX Runtime MIT, InsightFace code MIT | ONNX Runtime MIT |
| Weights licence | dlib model; terms to verify | Per model card; to verify | **Non-commercial research only.** Commercial use needs a licence from InsightFace | SFace directory Apache 2.0, YuNet directory MIT. Training data not stated |
| Maintenance | Original has no releases listed. The maintained fork `@vladmandic/face-api` was archived on 2025-02-05 | Active | Active | Active |
| Privacy | Runs locally | Runs locally | Runs locally | Runs locally |

All four keep images in the browser, so privacy does not separate them. Licensing and maintenance do.

- **InsightFace ArcFace weights are out.** The InsightFace README says the code is MIT with no limits, but models downloaded from the repository or through its library are "for non-commercial research purposes only", and it names an address for licensing the open-sourced recognition models. Scene Assembly is a product, so these weights cannot ship unless Simon buys a licence. The ONNX Model Zoo's ArcFace derives from the same project; its terms are to verify and it should be treated as not cleared.
- **face-api.js works but is a dead end.** Its fork is archived and it brings TensorFlow.js as a second runtime.
- **MediaPipe cannot score identity.** It has no recognition model. It would only ever be the detector half.

**Recommendation: ONNX Runtime Web with OpenCV Zoo's YuNet (detection, five landmarks) and SFace (embedding), quantised.** It is the only candidate that has an identity model, permissive licences on both code and weights, and active upstreams. One runtime serves both models, and the same two files can run unchanged on a server for MCP jobs, which keeps browser and server scores comparable. SFace's published accuracy is lower than a large ArcFace network, and this design needs "same person or not" on a handful of frames, not recognition among millions. If calibration shows it is not good enough on generated faces, the fallback is a paid InsightFace licence behind the same scorer interface, not a different architecture.

The SFace README does not name its training data. Simon accepted this on 2026-12-08 as fine, so SFace stays the recommendation and no licensed alternative is priced.

Adding `onnxruntime-web` is a new dependency and follows `docs/codex/dependency-updates.md`.

### (c) Shot chaining

The aim is that shot N+1 opens where shot N ended and still looks like the same person. Three ingredients were asked for. What today's code allows for each:

- **Last frame as the next first frame.** The hand-off exists: `store/useSeedFrameStore.ts` and `lib/use-last-frame.ts` pass a clip's final frame to the next image-to-video draft. But that draft is image Mode, and no Model here can take a first frame and reference images in one request (see Findings). Chaining through a first frame alone is exactly how drift compounds, since each hop copies a copy.
- **Seed reuse.** Only Kie.ai Models expose a seed, and none of them has a reference Mode. Seed reuse can only help Kie image-to-video chains for now. Kie's default of 0 means random, so a chain picks a non-zero seed for its first shot and reuses it.
- **Identical description text.** This works everywhere today. The compiler emits the locked description byte for byte.

The design, in two tiers:

1. **Chained reference (Phase 2, no new provider contract).** In Character references Mode, the previous shot's last frame is added as one more reference, after every master, with a fixed line that names it by its token: "Continue from `Image 4`: same framing, lighting and outfit." It carries the look forward, not exact frame continuity. The frame is match-checked first. A drifted last frame is never chained; the UI offers the last sampled frame that passed, or a reroll of the previous shot.
2. **True first frame plus references (Phase 2, per Model, after verification).** `VideoRequest` gains the ability to carry both arrays, and `ProviderVideoInputCapability` gains a flag such as `combinesWithFrames`, set only where the vendor's documentation confirms it. Candidates to verify: Seedance 2.5 and Kling VIDEO 4.0 Flash on Runware, and HappyHorse 1.1 if it is added on Runware. The Runware Seedance 2.5 entry already notes that frame images cannot be combined with reference video; whether they combine with reference images is not stated in the catalog.

Continuing from a last frame on a Model with neither option remains possible and is labelled "Continues without character references. Expect more drift."

### (d) Per-character Model ranking

For each character, keep the average match score per Provider and Model, from the stored scores. A Model is ranked once it has three scored results for that character.

It is shown **alongside** the PR #41 order, not blended into it. Votes (`lib/models/vote-order.ts`: 2 × Great + 1 × Good − 1 × Miss, browser and cloud summed) say "I liked what this Model made". The match average says "this Model kept this face". One number mixing the two would explain neither. When a cast is present the picker gains a Match column ("86 · 7 runs") and sorts by it, with ties and unranked Models falling back to vote order, then catalog order. With no cast, nothing about `docs/claude/specs/2026-12-08-model-vote-order.md` changes.

The default Model for a character is its most consistent one, applied only when the user has not picked a Model themselves, so saved selections are preserved. Until any Model has three results, the default is a fixed per-Provider choice from the manual comparison in the test plan. Wan 3.0 is the starting default on Runware, as the research note recommends.

**Models without reference support cannot be selected while a character is in the scene.** Today the Character references Mode filters the list to capable Models. With a cast, incapable Models stay visible and disabled, so people can see what is excluded and why. `ModelListboxRow` in `components/ModelListbox.tsx` has no disabled state yet; it gains one, with the reason as visible text on the row and in its accessible description: "No reference images. Remove Mara from the scene to use this Model." A Provider with no capable Model shows the same reason at the Provider selector.

Any scene with a cast carries references, so it runs at the Standard filter (`lib/moderation/`: a reference forces Standard).

### (e) Reroll a drifted shot

A flagged result gets **Reroll this shot**. It resubmits the stored request unchanged: same cast, same views, same compiled prompt, same settings, and the same seed where one exists. Only that shot is paid for again, and the button shows its price. This needs the result to remember its cast, so `GalleryRecord` and the account job request gain an optional `cast` field (no IndexedDB migration, like `rating`).

### (f) Promote a frame to an angle

A result the user rated Great (`lib/results/rating.ts`) that also passes the admission threshold can be offered as a new angle: "Add this frame to Mara". The user picks the frame and the slot. It replaces an empty slot or, with confirmation, a weaker one, and never the master. Both conditions are required: the rating is the human saying it looks right, and the score is the guard against drift creep.

## Using characters in prompts

Two ways to cast, both giving the same result:

- Type `@` in the prompt for an autocomplete of handles.
- A cast strip above the prompt: one chip per character with the master thumbnail, the selected look, and a count of views that will be sent ("3 of 5").

```
Cast  [ (o) Mara · Rain coat · 3 of 5 ]  [ (o) Tomas · 2 of 3 ]  [ + Add character ]
+--------------------------------------------------------------------------------+
| @Mara hands @Tomas the umbrella outside the station.                           |
+--------------------------------------------------------------------------------+
```

### One compiler

At submit, a pure function turns prompt plus cast plus Model into what is sent. It lives in `lib/characters/compile.ts` (new) and imports only the catalog and types, with relative imports. That is the convention that already lets the Worker import shared code: `cloud/src/mcp/tools/request.ts` imports `lib/account/model-schema.ts` by relative path. The UI and MCP therefore run the same code.

It returns image ids, not bytes. The caller resolves them: the browser to Blobs or cached provider ids, the Worker to R2 objects staged as job inputs.

Steps:

1. **Capacity.** Read the Model's reference capability with `resolveVideoInput`. Capacity is `clientMaxImages` (or `min(maxImages, 5)`), minus any loose references the user attached themselves.
2. **Choose views.** Every character's master first, in cast order. Then one image for each selected look that has one. Then remaining angles round-robin across characters in a fixed order: three-quarter left, three-quarter right, profile, full body. Stop at capacity.
3. **Rewrite the prompt.** A cast line per character goes first, then the user's prompt with each `@handle` replaced by the name and its master token.
4. **Inject the locked description** and the look's description, verbatim, in the cast line.
5. **Elements.** Where the Model declares `EditReferenceSpec.elements`, a character becomes one element: master as the frontal still, up to three angles (Phase 2).

For "`@Mara` walks through a market" with three views, the compiled prompt differs only in its tokens:

| `promptSyntax` | Compiled opening |
| --- | --- |
| `image-index` | Mara is the person in `Image 1`, also shown in `Image 2` and `Image 3`. *(locked description)* Mara (`Image 1`) walks through a market |
| `at-image-index` | Mara is the person in `@Image1`, also shown in `@Image2` and `@Image3`. *(locked description)* Mara (`@Image1`) walks through a market |
| `at-image-underscore-index` | Mara is the person in `@image_1`, also shown in `@image_2` and `@image_3`. *(locked description)* Mara (`@image_1`) walks through a market |
| `triple-angle` | Mara is the person in `<<<image_1>>>`, also shown in `<<<image_2>>>` and `<<<image_3>>>`. *(locked description)* Mara (`<<<image_1>>>`) walks through a market |

The exact wording of the cast line is a starting point to tune in the manual comparison. Tokens come from `clipToken`, so the compiler cannot disagree with the labels the reference tray already shows.

### When slots run out

- **More characters than slots:** submission is blocked. "This Model takes 5 reference images and the scene has 6 characters. Remove a character or choose a Model with more."
- **Masters fit, angles do not:** it runs, with a note on the chip ("Mara: 2 of 4 views sent").
- **No token syntax and more than one character:** it runs with a warning that this Model cannot be told which image is which person.
- **Prompt too long** after injection (`maxPromptLength`): blocked, naming the overage.

The picker marks which Models work with characters (a "Characters" tag from the catalog capability) at all times, so the choice is visible before a cast is added. Phase 1 compiles against `clientMaxImages`. Once views are sent as cached Runware media UUIDs instead of data URIs, the request-size reason for the cap of 5 no longer applies to them, and Phase 2 can compile against the vendor `maxImages`.

## MCP support

Simon added this requirement: connected agents must be able to use characters. Grounding: tools are defined with `defineTool` in `cloud/src/mcp/tools/`, listed in `cloud/src/mcp/tools/index.ts` (14 today), and registered by `createServer` in `cloud/src/mcp/server.ts`, which skips a tool whose `available(ctx.agent)` is false. Consent is `AgentSettings` in `cloud/src/mcp/agents.ts`: `budgetUsd`, `allowUnknownCost`, `allowDelete`. The public contract is `app/docs/mcp/guide.md`; the design is `docs/claude/specs/2026-09-28-agent-mcp-design.md`.

### Read tools

Two new tools, both `kind: 'read'` (300 calls a minute) and read-only.

- **`list_characters`**: the account's characters. Each has `characterId`, `name`, `handle`, `description`, `looks` (`lookId` and `label`), view count and strength, and `master` with a `thumbnailUrl` and `expiresAt`.
- **`get_character`**: one character in full, with the master returned inline as a small WebP through the `IMAGES` binding, the way `view_asset` returns previews in `cloud/src/mcp/tools/library.ts`, plus `models`: every Model on a connected, enabled Provider that can take this character, with `provider`, `modelId`, `label`, `referenceCapacity` and `viewsSent`.

The thumbnail link is minted by `mediaAccess` in `cloud/src/media.ts` like existing download links: ten minutes, usable by whoever holds it. A face is more sensitive than a generated image, so the thumbnail is a reduced size and the tool description repeats the "do not share links" instruction from `serverInstructions`.

### Referencing characters in `generate` and `estimate_cost`

`requestShape` in `cloud/src/mcp/tools/request.ts` is shared by both tools, so one addition covers both:

- `characters`: an optional array of `{ characterId, lookId? }`.
- `@handle` in `prompt` resolves against the account's characters, without regard to case. An `@word` that matches no character is left as text, because `@Image1` and `@Video1` are legitimate vendor tokens.

`prepareRequest` runs the shared compiler before it builds the `CloudJobRequest`. So:

- A cast requires `inputMode: "reference"` on a Model that has it. Anything else is `invalid_field` with the allowed values, the same shape as today's refusals.
- Character views take reference slots ahead of the agent's own `references`. `checkReferences` counts the total.
- `estimate_cost` echoes what will be sent in a `compiled` block: the final prompt, which view of which character sits in which slot, and anything dropped. This parallels how it already echoes defaulted `values`, and it lets an agent see the compilation before paying.
- `generate` copies the chosen views into staged job inputs at accept time, as `copyAssetToUpload` does for library files in `cloud/src/mcp/tools/references.ts`. A job already accepted is unaffected if the character is edited or deleted later.
- The job stores the compiled prompt as `prompt`, so adapters, validators, the request digest and `sameRun` idempotency are unchanged. The prompt as written and the cast go in the new optional `cast` field. Optional matters: `lib/account/contracts.ts` notes that the browser and the Worker deploy separately.

An unknown `characterId` or one from another account is `not_found`. No new refusal codes are needed in Phase 1.

### Can agents create or change characters?

Decided 2026-12-08: agents do not create characters for now. Agents can list, read and reference characters only, and the Phase 2 **Allow changing characters** switch stays as written below.

Reasoning from the consent model:

- Reading and referencing fits what is already approved. The guide tells the person "An agent sees the whole account's work". Characters join that sentence, and the consent page names them.
- Creating a character from photos requires the real-person consent, which is a statement by a human. An agent can fetch any public image through `add_reference`. Letting it also mint a persistent likeness would turn the consent checkbox into something a script ticks.
- Adding angles weakens the master lock if the admission check is skipped, and costs money if the angle is generated.
- Deleting is destructive. `allowDelete` was approved as "deleting files from your library". It should not silently widen to cover the cast.

**Plan (decided 2026-12-08):**

- **Phase 1:** agents may list, read and reference characters. No new switch. Creating, editing and deleting are browser-only.
- **Phase 2:** one new consent switch, off by default: **Allow changing characters** (`allowCharacterEdits`, a column on `account_agents` and a field in `AgentSettings` and `parseAgentSettings`). It reveals two tools through `available`: `add_character_view`, which proposes one of the account's own results as an angle and is refused unless it passes the admission threshold, and `fill_character_angle`, which is `kind: 'submit'`, is charged through `reserveCharge` in `cloud/src/mcp/budget.ts`, and obeys `allowUnknownCost` like any job.
- **Not offered to agents in any phase here:** creating a character, replacing a master, editing a locked description, deleting a character.

### Match scores on results

`get_job` outputs and `list_assets` / `view_asset` entries gain `match`: one entry per character in the scene, with `characterId`, `name`, `score` (0 to 100), `drifted`, `status` (`scored`, `pending` or `unavailable`) and, for video, the time of the weakest frame. `get_job` with `waitSeconds` treats a pending score resolving as a change worth returning for.

### Where MCP results are scored

An MCP job is produced in the cloud and no browser is present, so the in-browser scorer cannot run when the job finishes. Three options:

| Option | How | For | Against |
| --- | --- | --- | --- |
| A. Dedicated container | A new Cloudflare Container with ffmpeg and ONNX Runtime extracts a few frames and runs YuNet and SFace; the Worker writes `account_asset_scores` | The agent gets a score seconds after the save and can reroll a drifted shot unattended. Same model files as the browser | A second container to build, deploy and pay for. Faces are processed on the server |
| B. Lazy, in the browser | The next time the owner's browser is open, it scores unscored account results and posts the numbers | No server component, no server-side face processing | The agent sees `pending` until a human opens the app, so it cannot correct drift itself |
| C. ONNX Runtime inside the Worker | Run the models in the Worker isolate | No container | A Worker cannot decode video. Cloudflare documents 128 MB per isolate, which runtime plus model plus decoded frames would crowd. Feasibility to verify |

On reusing the YouTube importer (`cloud/containers/youtube/`, driven by `cloud/src/youtube/importer.ts`): it has ffmpeg, but `cloud/wrangler.jsonc` sizes it at `standard-4` with `max_instances: 3` as the global cap for imports, and its image is rebuilt whenever yt-dlp breaks. Scoring load should not compete with imports or ride that rebuild cycle. The scorer copies its Dockerfile pattern instead.

**Decision (2026-12-08): server-side scoring of agent jobs is approved.** So A, the dedicated scorer container, ships in **Phase 1**, together with the MCP character tools. The earlier plan of B first and A in Phase 2 would have left agents on `pending` in the phase that introduces them, which no longer fits an approved server-side scorer. Promoting A into Phase 1 also keeps one phase for all of the MCP groundwork that needs a container and a consent-page statement. The scorer stays a separate container from the YouTube importer, as above.

- **Phase 1 ships A** for jobs an agent started, **with B as the fallback** when the container is busy or fails. B costs nothing on the server, so the fallback is cheap, and it scores an account result the container missed the next time the owner's browser is open. Results from jobs the user started in the UI are still scored by the browser that shows them, which keeps the requirement above intact.
- `pending` now means "the scorer has not finished yet, or the fallback has not run", not "waiting for a human to open the studio".

Details for A:

- **What leaves where.** Nothing new leaves the account. The master is already in R2 because the character is in the account, and the result is already in R2 because the job saved it. The container reads both through scoped links, returns numbers, and keeps nothing. No embedding is stored.
- **Cost and limits.** A few frames at 112 px per face is light work; the ffmpeg seek is the larger part. The instance type should be measured the way the importer's was, not guessed. Container pricing is to verify. A scoring run that fails or times out leaves the score `pending` for the lazy in-browser fallback. If the fallback cannot score it either (no face found, or the clip is too large), it is `unavailable`. Scoring never affects the job's `saved` state.
- **Licensing.** The same YuNet and SFace files as the browser, so the same terms. The InsightFace restriction applies equally on a server.
- **Local development.** `pnpm dev` runs with `enable_containers: false`, so the Worker needs a deterministic fake scorer, in the spirit of `DEV_FAKE_GENERATION` in `docs/codex/account-development.md`.
- **Consent wording.** The consent page states that results an agent makes with a character are compared to that character's master image on Scene Assembly's servers.

### Auth and permission scoping

- Every tool call already runs as one agent of one account: an OAuth 2.1 token per connection, checked against `account_agents` on each request by `activeAgent`. Character queries filter on `ctx.agent.user_id`, as `getAsset` does.
- Characters are account-scoped. There is no cross-account read. A foreign id and a missing id return the same `not_found`.
- Every character read and write, from account routes and MCP tools alike, passes through the one `canAccessCharacter` check described in [Sharing groundwork](#sharing-groundwork-ships-with-no-sharing-ui). For now it allows only the owner, and `visibility` is always `'private'`.
- Revoking an agent stops its access on the next call, as now.
- Deleting a character soft-deletes its rows, queues its R2 objects through `account_object_deletions`, and removes provider copies best-effort. Saved jobs keep the name they were made with; their scores remain (proposed; still open, see question 8).
- Deleting the account cascades through `user_id`, as every account table does.

### Documentation and tests to update when tools are added

Implementation notes, not done here. `app/docs/mcp/guide.md` states "The server offers 14 tools" and has a row per tool; `cloud/tests/mcp-docs.test.ts` fails if a tool or a refusal code exists without a line in the guide. Adding tools means updating the guide's count, table, "What you approve" list, rate-limit sentence and security notes, plus `serverInstructions` and the consent page (`app/connect-agent/page.tsx`). `cloud/tests/agent-consent.test.ts` covers the settings and gains cases for the new switch.

## Phases

**Phase 1: the library and the number.**

- Character library and wizard: all three starting points (a text description is an ordinary text-to-image run with approval), master photo with checks, angles from the user's own photos, look with locked description, test shot. Master lock and admission threshold.
- In-browser match scoring on results, drift flag, reroll of a drifted shot.
- `@handle` and the cast strip, compiled to the thirteen existing `referenceImages` Models. Disabled-with-reason for the rest.
- Browser storage for guests; account storage and "Add to account" for signed-in users.
- Real-person consent checkbox.
- Sharing groundwork: `visibility` column and the single `canAccessCharacter` check, with no sharing UI.
- MCP: `list_characters`, `get_character`; `characters`, `@handle` and `lookId` on `generate` and `estimate_cost`; `match` on results, scored by the dedicated scorer container for jobs an agent started (separate from the YouTube importer), with lazy in-browser scoring as the fallback. Agents stay read and reference only.

**Phase 2: more views, more characters, continuity.**

- Fill with AI for empty angle slots.
- Promote a Great-rated frame to an angle.
- Runware media UUID cache, then compiling against the vendor `maxImages`.
- Multi-character with Kling Elements, in edit Mode on the fal.ai Models that declare them, and SkyReels tagged groups once a catalog entry has been read from vendor documentation.
- Shot chaining, both tiers.
- MCP: the **Allow changing characters** switch with `add_character_view` and `fill_character_angle`; a chain parameter on `generate` that names the previous job.

**Phase 2 multi-character: what the vendor pages say (read 2026-12-08).** Public pages only, no API calls.

- **Enabled: fal.ai Kling O3 Pro Edit and Kling O3 4K Edit.** https://fal.ai/models/fal-ai/kling-video/o3/pro/video-to-video/edit/llms.txt, the 4K page, and the queue OpenAPI for each (`https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=…`): `elements` are "Elements (characters/objects) to include. Reference in prompt as @Element1, @Element2"; each is `frontal_image_url` plus `reference_image_urls` ("1-3 images supported. At least one image is required"); "Maximum 4 total (elements + reference images) when using video"; images at least 300 px a side, aspect 0.4 to 2.5. The capability is `EditReferenceSpec.elements.characters: 'at-element-index'`. A character with no angle cannot be an element and goes as one plain image, with a note; a look's image is a plain image, never an angle.
- **Left off: Runware Kling VIDEO 4.0 Flash** (https://runware.ai/docs/models/klingai-video-4-0-flash.md). `inputs.elements` is documented, but an element `id` "create[s] a new element or reference[s] a previously created one" with no scope or lifetime, so reusing an id could bring back another face; `<<<element_1>>>` is numbered "in order of appearance" without saying array or prompt order; and element images name no accepted formats.
- **Left off: Runware Kling VIDEO 3.0 Omni 4K** (https://runware.ai/docs/models/klingai-video-3-0-omni-4k.md). Elements are documented, but not for the `video` edit this entry offers.
- **Left off: Atlas Cloud Kling 4.0 and Kling 4.0 Flash reference-to-video** (`https://www.atlascloud.ai/models/kwaivgi/kling-v4.0{,-flash}/reference-to-video/llms.txt`). `elements` (`@element_N`, array order) create a subject stored in the person's Atlas account, with no documented delete, against the deletion rule under Risks.
- **Not offered: PiAPI Kling 3 Omni** (https://piapi.ai/docs/kling-api/kling-3-omni-api.md). `images` only, no elements.
- **SkyReels V4 not added** (https://runware.ai/docs/models/skywork-skyreels-v4.md). The shape is clear: `inputs.referenceImages` is 1 to 3 groups of `{ type: 'image' | 'grid', tag: '@actor1', images: 1–5 }`. It stays out of the catalog because the page prices text and image runs and video-to-video runs but not reference runs (its own reference example, $3.77 for 8 s at 1080p, matches neither rate), and it requires every image to be at least 1.87 MP, which a 1024 px view is not.

**Phase 2 media ids: what the vendor pages say (read 2026-12-08).** Public pages only, no API calls.

- **Enabled: Runware Wan 3.0, Seedance 2.5, Seedance 2.5 Flash, HeyGen Video 1.0 and Kling VIDEO 4.0 Flash** (`https://runware.ai/docs/models/alibaba-wan3-0.md`, `bytedance-seedance-2-5`, `bytedance-seedance-2-5-flash`, `heygen-video-1-0`, `klingai-video-4-0-flash.md`, with https://runware.ai/docs/models-api/media-storage.md). Each page lists `inputs.referenceImages` as "List of reference images (UUID, URL, Data URI, or Base64)", and `mediaStorage` returns a `mediaUUID` to "reuse as input anywhere in the API". The capability is `ProviderVideoInputCapability.mediaIds`; with it, a cast compiles against the vendor `maxImages`, bounded by the Worker's 16-reference job ceiling. Not stated: an error for an unknown or deleted id, retention or expiry, upload size limits.
- **Not set: Atlas Cloud, PiAPI, CometAPI.** No media cache exists for them here; they keep `clientMaxImages`.

**Phase 2 shot chaining tier 2: what the vendor pages say (read 2026-12-08).** Public pages only, no API calls.

- **Enabled: Runware Kling VIDEO 4.0 Flash** (https://runware.ai/docs/models/klingai-video-4-0-flash.md). The page lists no dependency against combining the two, gives one budget ("Files (total): up to 10 across frameImages, referenceImages") and one numbering ("Images are numbered across `frameImages` then `referenceImages`"); `frameImages` is the first frame only. No example request sends both. The capability is `ProviderVideoInputCapability.combinesWithFrames`. A tier 2 shot names the frame `<<<image_1>>>` and every reference one higher.
- **Off: Runware Seedance 2.5, Seedance 2.5 Flash, Wan 3.0 and HeyGen Video 1.0** (their pages under https://runware.ai/docs/models/): each says "`frameImages` cannot be used with `referenceImages`". These chain by tier 1 only.
- Atlas Cloud, PiAPI and CometAPI reference Models were not read for this; they chain by tier 1 only.

**Phase 3: voice and ranking.**

- Voice step in the wizard, with its own voice consent checkbox. Seedance 2.5 audio references through `referenceClips`; Kling voices if a vendor reading supports them.
- Per-character Model ranking and the consistency default.
- MCP: `get_character` returns each Model's average match and run count; `generate` accepts a flag to attach the character's voice.

## Scope and implementation boundary

New code belongs in `lib/characters/` (new: storage port, compiler, scorer interface, thresholds), `store/useCharacterStore.ts` (new), `components/characters/` (new), `cloud/src/characters.ts` (new) and `cloud/src/mcp/tools/characters.ts` (new).

Existing files that gain small, additive changes: `lib/providers/types.ts` (capability flag in Phase 2), `lib/describe-source/prompt.ts` (a character target), `components/ModelListbox.tsx` (disabled row), `components/ProviderVideoWorkspace.tsx` (cast strip, compile at submit), `lib/gallery/storage.ts` and `lib/account/contracts.ts` (optional `cast` and `match`), `cloud/src/mcp/tools/request.ts`, and the MCP guide.

Not touched: provider adapters' request bodies in Phase 1 (a compiled scene is an ordinary reference request), gallery eviction, the vote order, pricing tables, and the timeline.

## Risks

- **Biometric data.** A face image used to compute a similarity is biometric data in several jurisdictions, and a voice sample is too. Mitigations in this design: scoring for UI results stays in the browser, no embedding is ever stored, the cloud holds only images the user chose to save plus numbers, deletion removes provider copies, and real-person use needs explicit consent. Whether that is sufficient is a legal question, not an engineering one, and needs review before launch.
- **Likeness misuse.** Reusable characters make it easier to put a real person in scenes they did not agree to. The consent checkbox, the Standard filter on every cast scene, and the existing hard floor in `lib/moderation/floors.ts` are the controls. Agents cannot create characters.
- **Licensing.** The recommended weights are permissively licensed but their training data is not stated; Simon accepted that on 2026-12-08. The better-known alternative is non-commercial. A licence change upstream would force a swap; the `scorer` id on every score makes old and new scores distinguishable.
- **Model and Provider changes.** Reference limits, prompt tokens and prices change, and Models retire (`ProviderModel.retirement`). The compiler reads only the catalog, so a catalog edit is the whole fix. A cached provider id can go stale; a failed id falls back to sending the image.
- **False drift flags.** A turned head, a small face, heavy motion blur or a stylised render can score low on a correct result. Mitigations: median over frames, a lower bar for profile, "not scored" instead of a bad number, and wording that says "check" before it says "drifted". The score never blocks or deletes anything on its own.
- **False passes.** Two similar-looking people can clear the threshold. The admission threshold is stricter than the drift threshold for this reason, and promotion to an angle also needs a human Great.
- **Drift creep.** Covered by comparing only to the master. The risk returns if anyone later "improves" scoring by comparing to all views; the test plan pins this.
- **Illustrated characters.** Face models are trained on photographs. A cartoon or creature may never be detected. The feature must degrade to "works, not scored", and the wizard must say so early.
- **Storage quota.** Browser storage can be cleared by the browser if persistence is not granted. Account characters count against the 1 GB library; a full library blocks "Add to account" with the same message as other imports.
- **Account and owner guards.** Characters are personal. Every account read and write is scoped to owner and epoch like `store/useModelVotesStore.ts`, with the owner re-checked after each await as in `lib/account/reference.ts`. Sign-out clears the account cast from memory. A guest's characters are never uploaded without the explicit action.
- **Vision call in the Look step.** The master goes to a vision model to draft the description. It is disclosed and skippable, and it is the one exception to "the face stays in the browser until you generate".
- **Download weight.** Roughly 22 MB of runtime and model on first use of a character (to verify). It is loaded lazily and cached, and never on the path of someone who has no characters.

## Test plan

No automated test makes a paid generation.

- **Compiler** (`tests/characters/`, new): one case per `promptSyntax` (`Image 1`, `@Image1`, `@image_1`, `<<<image_1>>>`) and one for a Model with none; master always first; the round-robin order; capacity with loose references; more characters than slots; prompt length; the description emitted byte for byte; reserved handles; `@Image1` left alone. A catalog-wide case compiles a one-character scene against every Model that declares `videoInputs.reference`, so a new catalog entry is covered without editing the test.
- **Storage adapters:** the store's logic against an in-memory `CharacterStorage`, as the gallery tests do against `createMemoryGalleryStorage`. The IndexedDB adapter is checked in a browser, since jsdom has none. A test asserts that gallery `clear()` and `planEvictions` cannot reach a character.
- **Scoring:** fixture images that are synthetic or licensed for the repository, never a real person's photo taken from elsewhere. Same face in two poses passes; two different faces fail; no face gives "not scored"; a two-character frame assigns each face once. The frame schedule is tested as a pure function like `descriptionSampleTimes`. A test pins that admission compares to the master only.
- **Wizard UI:** testing-library tests with a fake scorer: the meter moves Good, Great, Best as slots fill; each check shows its hint; a rejected angle shows its reason and is not added; every paid button shows a price before it is enabled; the consent checkbox gates saving for photo origins, and the Phase 3 voice step's own checkbox gates adding a clip; the footer states the storage location.
- **Model picker:** a Model without references is disabled with its reason when a cast is present and selectable when it is not; saved selections survive.
- **Account:** migration and schema parity (the pattern of `cloud/tests/agent-schema.test.ts`), owner isolation, idempotent import by client id, revision conflict, quota refusal, deletion queuing R2 objects; `visibility` defaults to `'private'`, and `canAccessCharacter` refuses every non-owner on the account routes and the MCP tools alike.
- **MCP** (through `cloud/tests/mcp-harness.ts`): `list_characters` and `get_character` shapes; another account's id is `not_found`; `estimate_cost` and `generate` compile identically to the browser for the same input (a shared fixture run through both); `match` is `pending` then `scored` from the scorer container, and the lazy fallback scores it when the container fails; the Phase 2 tools are absent without the switch and present with it; `cloud/tests/mcp-docs.test.ts` passes with the guide updated.
- **Manual comparison, separate and paid, run once by Simon's decision:** the research note's verification plan, with the match score added. One fixed character pack, the same six-second 720p prompt, three runs per Model across the reference-capable Models he has Connections for. Record match score, latency and returned cost. It picks the default Model per Provider, calibrates the thresholds, and settles the cast-line wording.

## Open questions for Simon

### Decisions (2026-12-08)

Simon answered six of the eight questions on 2026-12-08. They keep their original numbers; the two still open follow.

2. **Decided: yes to the consent checkboxes for real faces and for voice.** The real-person checkbox is required when a character starts from photos or one image and is stored as `realPersonConsentAt`. The voice sample gets its own checkbox in the Phase 3 voice step, stored as `voiceConsentAt`. (See The character asset, The creation wizard steps 1 and 5.)
3. **Decided: keep the placeholder thresholds for now.** Drift is flagged below 0.36 raw cosine and a view is admitted at 0.45. The manual comparison replaces them. (See Consistency engine (a) and (b).)
4. **Decided: no sharing for now, with groundwork for later.** No sharing between users, and no sharing UI. The data model gets an owner (`user_id`) and a `visibility` field that is always `'private'`, and every access check goes through one `canAccessCharacter` function, so sharing can be added later. The account's own connected agents may still read and reference its characters; that is the MCP requirement, not sharing. (See Non-goals, Sharing groundwork, Auth and permission scoping.)
5. **Decided: agents do not create characters for now.** Agents can list, read and reference characters only. The Phase 2 **Allow changing characters** switch, off by default, stays as written. (See Can agents create or change characters?)
6. **Decided: server-side scoring of agent (MCP) jobs is approved.** The dedicated scorer container, separate from the YouTube importer, moves into Phase 1 with the MCP character tools, and lazy in-browser scoring stays as its fallback. The consent page states it. (See Where MCP results are scored, Phases.)
7. **Decided: SFace with unstated training data is fine.** Closed. No licensed alternative is priced. (See Candidate libraries, Risks.)

### Still open

1. **Browser-only or account sync?** Recommendation, updated for the MCP requirement: browser-first for guests, and signed-in characters live in account storage, because agents must be able to reference them. A one-way, explicit "Add to account" replaces sync. Confirm.
8. **Deleting a character.** Should saved results keep their match scores afterwards (proposed), or should scores go with the character?

## Could not verify

- The complaint on X is Simon's report; this spec did not survey it.
- Vendor capabilities not in the catalog: whether Kling element ids persist across requests; SkyReels V4's request shape; whether Seedance 2.5 or Kling VIDEO 4.0 Flash accept a first frame together with reference images; Kling voices; whether Runware expires stored media; whether the two Models with no `promptSyntax` respond to `Image N` wording.
- Library facts marked "to verify" above: the ONNX Runtime Web download size for the version that would be pinned (about 12 MB comes from one third-party copy), YuNet's file size, the licence of the dlib weights in face-api.js, MediaPipe's per-model licences and runtime size, sizes and accuracy of the InsightFace networks, the ONNX Model Zoo ArcFace terms, and SFace's training data.
- SFace's accuracy on AI-generated faces, at video resolution, in a browser. No scorer was run for this spec.
- Cloudflare Containers pricing and the right instance size for a scorer; whether ONNX Runtime fits a Worker isolate.
- Dependencies are not installed in this worktree, so the catalog table was built by reading `lib/providers/catalog.ts`, not by running it, and no test suite was run.
- Nothing here is legal advice on biometric or likeness law.

## Sources

Repository: the files cited inline, read at `fc1c4b5`.

External, read 2026-12-08:

- https://github.com/deepinsight/insightface — code MIT; pretrained models for non-commercial research only.
- https://github.com/opencv/opencv_zoo/tree/main/models/face_recognition_sface — Apache 2.0; MobileFaceNet trained with SFace loss.
- https://huggingface.co/opencv/face_recognition_sface/tree/main — file sizes.
- https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet — MIT.
- https://github.com/opencv/opencv/blob/4.x/doc/tutorials/dnn/dnn_face/dnn_face.markdown — SFace thresholds and accuracy table.
- https://github.com/justadudewhohacks/face-api.js — MIT; model sizes; 99.38% on LFW.
- https://github.com/vladmandic/face-api — archived 2025-02-05.
- https://developers.google.com/edge/mediapipe/solutions/vision/face_detector — detection and keypoints only.
- https://developers.cloudflare.com/workers/platform/limits/ — 128 MB per isolate.
