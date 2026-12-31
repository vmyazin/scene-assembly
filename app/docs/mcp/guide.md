# Connect an agent to Scene Assembly

Scene Assembly runs an MCP server, so an AI agent such as Claude Code, Claude or Cursor can generate images and video with the provider keys connected to your account. Every result lands in your library, each agent has a spend limit you set, and the agent never sees your keys.

## Before you start

You need a Scene Assembly account with at least one provider key connected. Sign in at {{SITE_URL}}/account and add a key under your provider connections. The agent can use only the providers whose keys are connected there, and it cannot add or read keys itself.

## The MCP URL

```
{{MCP_URL}}
```

The Connected agents panel on your account page ({{SITE_URL}}/account) shows the same URL with a copy button.

## Connect your client

Each client opens a Scene Assembly page in your browser the first time it connects. Sign in if asked, choose a spend limit and two permissions (see [What you approve](#what-you-approve)), and approve. Finish in the browser that opened the page: a link copied to another browser will not complete the connection.

### Claude Code

```
claude mcp add --transport http scene-assembly {{MCP_URL}}
```

Then run `/mcp` inside Claude Code, choose `scene-assembly` and sign in.

### Claude.ai and Claude Desktop

Custom connectors are available in Claude on the web and in Claude Desktop. On a Free, Pro or Max plan (Free allows one custom connector):

1. Open Customize → Connectors (claude.ai/customize/connectors).
2. Click **+**, then **Add custom connector**.
3. Paste the MCP URL and click **Add**. Leave Advanced settings empty: Scene Assembly registers the client itself.
4. Connect it, and Claude opens the Scene Assembly page.

On a Team or Enterprise plan, an Owner adds the connector first: Organization settings → Connectors (claude.ai/admin-settings/connectors), **Add**, hover over **Custom** and choose **Web**, paste the MCP URL and click **Add**. Each member then opens Customize → Connectors, finds the connector and clicks **Connect**.

### Cursor

Add the server to `~/.cursor/mcp.json`, or to `.cursor/mcp.json` in a project:

```json
{
  "mcpServers": {
    "scene-assembly": {
      "url": "{{MCP_URL}}"
    }
  }
}
```

Then follow Cursor's prompt to log in to the server, which opens the Scene Assembly page.

### Any other client

The server speaks Streamable HTTP and uses OAuth 2.1 with dynamic client registration and PKCE. A client that supports remote MCP servers with OAuth needs only the URL: an unauthenticated request gets a 401 whose `WWW-Authenticate` header points at the protected-resource metadata, and discovery goes from there.

### Reconnecting

A connection lasts 30 days from the day you approve it and is not extended by use, so expect to reconnect about once a month. When it lapses, the agent's calls fail with HTTP 401; connect again the same way you did the first time. Each approval creates a new entry in the Connected agents panel with its own limit; the lapsed one leaves the panel on its own. Each entry shows when it was connected and last used, which tells a working connection from an old one with the same name.

## What you approve

The consent page shows the name the client gave itself, marked unverified, and the address it returns to. It lists what the agent will be able to do: start image and video jobs with your connected keys; cancel, resume or stop tracking jobs, including ones you started in the browser; copy files from any web link into your account's temporary storage; see your jobs, library and spend; see your characters and use them in scenes; and read your providers' remaining balances. It cannot see or change your provider keys, and it cannot create or delete characters. It changes a character only if you allow it, below.

Results an agent makes with one of your characters are compared to that character's master image on Scene Assembly's servers, to give each result a match score. Only the score is kept. Results you make in the browser are still scored in your browser.

You choose four things:

- **Spend limit per 24 hours.** In US dollars, from $0.50 to $500. The default is $5. A job that would go over the limit is refused before it starts.
- **Allow models without a published price.** Off by default. Some models have no price Scene Assembly can know before they run: every model from Kie.ai, Runware, CometAPI, Cloudflare and Pollinations, and some fal.ai and Atlas Cloud models. These runs count toward the limit only once the provider reports what they cost, so the limit cannot stop them in advance. That is why the default is off. The consent page names the connected providers this affects.
- **Allow deleting files from your library.** Off by default. Without it the agent is not offered `delete_asset` at all.
- **Allow changing characters.** Off by default. With it the agent is offered `add_character_view` and `fill_character_angle`, which add an angle to an empty slot of one of your characters: an image from your library, or one the agent generates and pays for within the spend limit. Each must match the character's master image before it joins. Even with this on, an agent can never create or delete a character, replace an angle that already has an image, or change the master image or the description. Without it neither tool is offered.

To change these later, open the Connected agents panel on your account page, edit the limit or the switches, and save. The change applies to the agent's next call, though a client may keep showing an old tool list, with or without `delete_asset`, `add_character_view` and `fill_character_angle`, until it reconnects. Disconnect is in the same panel and also takes effect on the agent's next call, which fails with HTTP 401. Jobs the agent already started keep running and stay in your library.

## The usual loop

Each step is one tool call. The arguments are examples.

1. **See what can run.** `list_models` with no arguments returns a compact list of the models your connected providers offer. A model the vendor has deprecated still runs. The list sets `deprecated` to true on it and leaves `label` as the name a saved job already uses.

   ```json
   {}
   ```

2. **Read one model's settings.** `list_models` with `provider` and `modelId` returns each input mode with its fields, options, bounds and defaults, and how many reference images it takes.

   ```json
   { "provider": "gemini", "modelId": "gemini-nano-banana-2.1" }
   ```

3. **Price it.** `estimate_cost` takes the same fields as `generate` and checks the result against the agent's limit. Settings you leave out take the model's defaults, and the response echoes them in `values`.

   ```json
   { "provider": "gemini", "modelId": "gemini-nano-banana-2.1", "mediaType": "image", "inputMode": "text", "prompt": "A paper kite over a harbour at dawn", "values": { "aspectRatio": "16:9" } }
   ```

4. **Start the job.** `generate` with an `idempotencyKey`. It returns at once with a `job`, the estimate and the agent's remaining budget.

   ```json
   { "provider": "gemini", "modelId": "gemini-nano-banana-2.1", "mediaType": "image", "inputMode": "text", "prompt": "A paper kite over a harbour at dawn", "values": { "aspectRatio": "16:9" }, "idempotencyKey": "harbour-kite-1" }
   ```

5. **Wait for it.** `get_job` with `waitSeconds` (up to 25) holds the call until the job's state changes. Call it again until the state is `saved`, `failed`, `cancelled` or `needs_attention`. A saved job lists its `outputs`, each with an `assetId` and a download link.

   ```json
   { "jobId": "<job.id from generate>", "waitSeconds": 25 }
   ```

6. **Look at the result.** `view_asset` returns an image inline as a WebP no larger than 1024 px, with a download link. A video comes back as the link only.

   ```json
   { "assetId": "<outputs[0].assetId from get_job>" }
   ```

### Library storage

The cloud library holds 1 GB. Automatic removal is off unless Google Drive backup is connected. When a job, result, import or saved YouTube clip needs space, Scene Assembly can remove files from Cloudflare only if it has recorded a completed copy on the current Drive. Copies stay in Drive.

Eligible videos go before images. Within each group, unrated and Down files go before Good and Great files, oldest first in each tier. Scene Assembly skips files under 24 hours old, temporary results, character views, active or recently finished job outputs, and files being backed up or awaiting verification. If the eligible files cannot cover the shortfall, nothing is removed. The request may be refused or the result kept temporarily.

`generate` and `get_job` list the files removed for that job in `purged` (`assetId`, `kind`, `bytes`, `reason`, `purgedAt`, `createdAt`, `keptInDrive`), and `list_assets` lists those removed in the last seven days in `recentlyPurged`. A removed file's `assetId` no longer works anywhere.

### Cheapest provider and fallback

Many models are sold by more than one provider. Nano Banana 3, for example, runs on Atlas Cloud, CometAPI, fal.ai, Google Gemini, Kie.ai and Runware, at different prices. Leave out `provider` on `estimate_cost` and `generate` and Scene Assembly runs the job on the cheapest connected provider that can make the same output:

```json
{ "modelId": "nano-banana-3", "mediaType": "image", "inputMode": "text", "prompt": "A paper kite over a harbour at dawn", "values": { "aspectRatio": "16:9", "resolution": "2K" }, "idempotencyKey": "harbour-kite-2" }
```

- **`modelId`** is any provider's model id from `list_models`, or the model's `family` id (`list_models` gives one for every model). `families` in `list_models` lists, for each model more than one of your providers sells, its routes cheapest first at default settings.
- **Settings** may use any provider's names (`aspectRatio` or `aspect_ratio`, `resolution` or `imageSize`, `size: "720p · 16:9"` or `size` and `aspectRatio`, `durationSeconds` or `duration`). Every route is priced for the same output: the same size, length, ratio and sound. A route that cannot make that output, or does not have a setting you passed, is left out and listed with the reason. A setting only one provider has (a thinking level, a seed) keeps the job on that provider.
- **Prices** are the ones the spend ledger uses, at the moment of the call, so a dated sale wins while it runs and stops winning when it ends. Where a provider reports its price only after the run (Runware) or never (Kie.ai), the route is ranked by its published list price (`priceBasis: "list"`) and runs only if you allowed models without a published price.
- **`routing`** in the response names the `chosen` route with its price, every route compared (`alternatives`, ranked, with prices, reliability and any open sale), and the `fallback`.
- **Fallback.** If the chosen provider cannot accept the job (no response, a timeout, rate limiting or a server error, before it starts), the job moves once to the fallback route: the next cheapest one that costs at most 1.5 times as much and is at least as reliable. There is no fallback for a refusal (bad settings, the content filter), for a job the provider has already started, or beyond 1.5 times the price. The spend limit holds only the route that runs, and it must still fit; the failed attempt is not charged. `get_job` reports `routing.fallbackOccurred` and why. Pass `allowFallback: false` to turn it off.
- **Naming a provider** keeps the job on it, exactly as before. `routing` still shows the other routes and what they cost. Add `allowFallback: true` to allow one fallback from it.
- A provider that failed on its own side on two or more of your recent jobs (at least half of them in the last day) is passed over for the next cheapest one within 1.5 times the price.
- Characters and chained shots are compiled for one model, so they never fall back.

### Idempotency

The `idempotencyKey` is any string you choose, up to 200 characters, and it belongs to this agent only. Reuse the key when you retry the same request, for example after a timeout: you get the same job back and are not charged again. A new key, or no key at all, starts a new job and a new charge. Reusing a key with a different request, or with a job that was removed, is refused with `token_conflict`. A request without `provider` is the same request when its fields are the same, even if a different provider is now cheapest or the job has moved to its fallback: you get the job that already started. If the first call with a key is still starting, a second one is refused with `request_in_progress`; wait a few seconds and retry, or call `list_jobs`. Both refusals are described under [Errors](#idempotency-2).

## References

Some input modes take reference images, and edit mode takes a source video. Models that list reference video or audio (Seedance 2.5 and FLUX 3.1 Video on Runware, and the Atlas Seedance reference-to-video models) also take `referenceVideos` and `referenceAudios` on `generate`. FLUX 3.1 Video takes at most 8 references in total across images, videos and audio (`clips.maxFiles` when `list_models` is given its `provider` and `modelId`), and its Fast/Quality switch is `values.quality` (`fast` or `quality`). On LTX-2.3 Pro (Runware) one `referenceAudios` clip is the soundtrack, not a reference (`clips.drivingAudio`): the video follows it and lasts as long as it, alone or beside a first frame or first and last frames, so leave out `durationSeconds` and `audio` with it. It may run 2–20 seconds, 10 at most at 2K and 4K. On Vidu Q4 Preview (Runware) each `referenceAudios` clip is the voice of the reference image in the same position (`clips.voicesForImages`), so two clips need at least two reference images; up to 3 clips of 3–12 seconds, in reference mode only. Stage a file with `add_reference`, then pass the `uploadId` it returns.

**From a link.** Scene Assembly downloads the file straight away.

```json
{ "url": "https://example.com/cat.png" }
```

- The URL must be public `https`, with a hostname rather than an IP address and no user name or password in it.
- It cannot point at Scene Assembly itself. Pass `{ "assetId": … }` for a file already in the library.
- Up to 3 redirects are followed, each checked by the same rules. The download times out after 20 seconds.
- The type is read from the file's bytes, not its headers: PNG, JPEG, WebP or AVIF images up to 20 MB, an edit-source MP4 up to 200 MB, WebM up to 100 MB, and MP3 or WAV audio up to 15 MB. WebM staged from a link is an edit source only. A reference video is MP4 up to 100 MB, or a MOV uploaded with `video/quicktime`. QuickTime and HEIC files are refused from a link, because those brands are not stored from a sniff.

**From a file you have.** Ask for an upload link with the file's type and its exact size in bytes:

```json
{ "upload": { "mimeType": "image/png", "bytes": 482113 } }
```

The response has a `putUrl`. PUT exactly that many bytes there within 15 minutes, with the same `Content-Type`:

```
curl -T cat.png -H "Content-Type: image/png" "<putUrl>"
```

A different type or byte count is refused by the upload link itself with an HTTP 400, not by a tool; ask for a new link with the right figures.

`mimeType` is one of `image/png`, `image/jpeg`, `image/webp`, `image/avif`, `video/mp4`, `video/webm`, `video/quicktime`, `audio/mpeg`, `audio/mp3`, `audio/wav`, `audio/wave` or `audio/x-wav`. Images stop at 20 MB, audio at 15 MB, and video at 100 MB. `video/webm` is an edit source. A reference video is `video/mp4` or `video/quicktime`.

**From a YouTube video.** For edit mode, Scene Assembly can cut a section of a YouTube video into the source clip:

```json
{ "youtube": { "url": "https://youtu.be/aqz-KE-bpKQ", "startSeconds": 62, "endSeconds": 74.4, "provider": "runware", "modelId": "bytedance:seedance@2.5" } }
```

- Times are seconds to one decimal place. With `provider` and `modelId`, the section must fit that model's edit source length (`list_models`); without them, 1–30 seconds.
- Only that section is downloaded, at 720p or above, and staged as an MP4 for 24 hours.
- Add `"saveToLibrary": true` to also keep it in your library. The response then has `assetId` and `savedToLibrary: true`; pass `{ "assetId": … }` as `sourceVideo` for any later edit instead of importing again. The saved clip counts against your library storage. If the library is full the import still succeeds for this edit, with `savedToLibrary: false` and a `libraryNotice` saying so. In `list_assets` a saved clip has `origin` (`site`, `videoId`, `startSeconds`, `endSeconds`, `title`).
- The response gives the clip's `durationSeconds`, `width` and `height`; check them against the model before calling `generate`.
- Private, members-only, age-restricted and live videos cannot be imported. An account can import 10 sections an hour, one at a time, shared with the browser.
- The call returns when the clip is ready, usually within 40 seconds and up to about 2 minutes, so set your client's tool timeout to at least 130 seconds (many default to 60).

**Using it.** An `uploadId` lasts 24 hours. It is cleaned up soon after the jobs that used it finish, so stage the file again for a later job. A file already in your library needs no staging: pass its `assetId`. The refusals these steps can return are listed under [Errors](#references-2).

```json
{ "provider": "gemini", "modelId": "gemini-nano-banana-2.1", "mediaType": "image", "inputMode": "image", "prompt": "The same kite, in watercolour", "references": [{ "uploadId": "<from add_reference>" }, { "assetId": "<from list_assets>" }], "idempotencyKey": "harbour-kite-watercolour" }
```

References go in order. `list_models` gives each mode's minimum and maximum count, and whether that mode accepts reference video or audio. In edit mode, pass the clip as `sourceVideo` instead of in `references`. Reference video and audio are separate arrays, not extra images. A reference video is MP4 or MOV. WebM is an edit source only. A Seedance draft may include them; `finalize_draft` does not resend them. An account can hold up to 32 staged references, 256 MB in all, across the browser and every agent.

## Characters

Characters are reusable people you set up in the Scene Assembly studio: a locked face description, a master image, up to four angle views, and optional looks (outfits). An agent can list them, read them and put them in a scene. It cannot create or delete them; that happens in the studio only. If you allowed it to change characters, it can also add angles (see [Adding angles](#adding-angles)). Only characters saved to your account are visible to agents. A character kept only in your browser is not.

1. **Find one.** `list_characters` returns each character's `characterId`, `name`, `handle`, `description`, `looks` (`lookId` and `label`), how many `views` it has, its `strength` (`good`, `great` or `best`), and `master` with a short-lived `thumbnailUrl` to a 256 px image. `get_character` returns one in full: each look's outfit description, its view slots, the master inline as a small WebP, and `models`, every model on a connected provider that can take it, with the `inputMode` to run it in, `referenceCapacity` and `viewsSent` (how many of its images that model is sent when it is the only character in the scene). A model with `characterGroups: "elements"` is a fal.ai edit model that takes each character as its own element: it runs in `edit` mode on a `sourceVideo`, and `referenceCapacity` counts characters and your own reference images together.

   ```json
   { "handle": "Mara" }
   ```

2. **Price the scene.** Pass `characters` to `estimate_cost`, or write `@handle` in the prompt; both give the same result. Each entry is `{ "characterId": … }` or `{ "handle": … }`, with an optional `lookId`. The run must use the `inputMode` that `get_character` lists for the model: `reference`, or `edit` on an element model. The response has `compiled`: the prompt that will be sent, which view of which character sits in which reference slot (`slots`), how many views each character gets (`characters`), anything that did not fit (`dropped`), warnings, and `referencesStartAt`, where your own `references` begin.

   ```json
   { "provider": "runware", "modelId": "alibaba:wan@3.0", "mediaType": "video", "inputMode": "reference", "prompt": "@Mara hands @Tomas the umbrella outside the station.", "characters": [{ "characterId": "<from list_characters>", "lookId": "<from list_characters>" }] }
   ```

3. **Generate it** with the same fields and an `idempotencyKey`. The character images are copied into the job when it is accepted, so the job is not affected if the character changes later.

How a scene is compiled, the same way the studio does it:

- Each character's master image goes first, in cast order, then the image of each chosen look, then the angle views, one per character in turn, until the model's reference slots are full. Your own `references` take slots too and come after the character images.
- On Runware models that accept stored media, each character image is uploaded once to the media storage of the account's connected Runware key and sent by id after that, so those models take as many images as Runware lists for them, up to 16 a job. `referenceCapacity` already counts this. Removing a view or deleting the character in the studio deletes those copies. If Runware no longer has a copy, the image is sent directly instead.
- The prompt starts with one line per character naming the image tokens that show them, followed by the locked face description and the look's outfit description, word for word. Each `@handle` in your prompt becomes the name and its master image token. An `@word` that names no character, such as `@Image1`, is left as written.
- If a model cannot take the scene, the call is refused with `invalid_field` before anything is charged: a model without reference images (the message is the same one the studio shows), a mode other than the one `get_character` lists, more characters than reference slots, or a prompt too long once the character lines are added. `field` says which argument to change. An unknown `characterId`, `handle` or one from another account is `not_found`.
- On an element model each character becomes one element: the master as its front view and up to three angle views, named `@Element1`, `@Element2` in cast order, so several people in one edit stay apart. A character with no angle view cannot be an element and is sent as one reference image instead, with a warning. A look's image is a plain reference image. `compiled.elements` lists each element's token and slots, and `compiled.referencesFirstToken` is the token your own first reference image gets.
- A model with no image-token syntax gets plain `Image 1` wording. With more than one character it may not be able to tell which image is which person, and `compiled.warnings` says so.

**Match scores.** A saved result made with characters has `match` in `get_job` outputs, `list_assets` and `view_asset`: one entry per character with `characterId`, `name`, `score` (0 to 100), `drifted`, `status` and, for video, `weakestAtSeconds`. `status` is `pending` until the result has been scored, `scored` once it has a number, and `unavailable` when it cannot be scored (no face was found, or the character has been deleted). `drifted` means the face may not be the character's: look at the shot before using it, and generate again if it is wrong. For a job that is already saved, `get_job` with `waitSeconds` waits for a pending score instead of returning straight away. If the server cannot score a result, it stays `pending` until you next open that result in the studio, which scores it in the browser.

**Continuing a shot.** Pass `chain: { "jobId": … }` to `generate` (and `estimate_cost`) to continue from an earlier shot: a saved video job on this account made with characters, in `reference` mode on a model `get_character` lists. Without `characters` or an `@handle` naming a character, the earlier shot's characters and looks are used. A chained shot has exactly the earlier shot's characters (looks may change), because the frame is checked against their master images only; anything else is `invalid_field` on `characters`. When `generate` runs, the earlier shot's last frame is compared to every character's master image on Scene Assembly's servers first. A frame where someone has drifted or is missing is never chained: the call is refused with `chain_drifted`, nothing is charged, and `matches` says who. If an earlier sampled frame still holds, the refusal gives `earlierFrameAtSeconds`, and `chain.useEarlierFrame: true` continues from that frame instead. If none holds, generate the earlier shot again. The frame is sent in one of two ways (`chain.tier`):

- `first-frame`: the new shot opens on that frame and the characters are still sent as references. Only on a model whose `get_character` entry has `chainFirstFrame: true` (today Kling VIDEO 4.0 Flash on Runware). This is the default there.
- `reference`: the frame is one more reference image, right after the character images, with the line "Continue from Image N: same framing, lighting and outfit." It carries the look forward rather than exact continuity. The default everywhere else.

The frame takes one reference slot of its own, so one fewer angle view may fit. `estimate_cost` counts it and shows `compiled.chain` with its token and line; the frame itself is checked only by `generate`.

### Adding angles

Only when you allowed the agent to change characters. Agents fill empty angles only (`three-quarter-left`, `three-quarter-right`, `profile`, `full-body`); the master image is never replaced.

- **`add_character_view`** takes a library image (`assetId`, PNG, JPEG or WebP) and a `slot`. The image is compared to the character's master image only, never to another angle, and joins only if it scores at least 60 (50 for `profile` and `full-body`, where faces are harder to read). A lower score, or no face, is refused with `below_admission` and nothing changes. The same file joins a character at most once, and a file you removed from a character cannot be added back by an agent.
- **`fill_character_angle`** draws the missing angle with an image model from the master image and the angles the character already has. It is a paid job, priced and charged against the spend limit like `generate`, and an unpriced model needs "Allow models without a published price". `get_character` lists the empty slots and the models it can use with their price under `fill`; the default is FLUX 3.1 Image on Runware when connected, otherwise the cheapest priced model. When the job is saved, the image is compared to the master and added only at the same bar. `get_job` reports `fill`: `added`, `pending` (waiting for its match score), `refused` with the score, `not_added` (it matched, but the slot was filled meanwhile or the switch was turned off; `add_character_view` with its `assetId` tries again) or `removed`. The image stays in the library whatever the outcome.

## Budget

- **The window rolls.** The limit covers the last 24 hours, counted back from each call, not a calendar day.
- **A job is charged when it is accepted**, at its estimate, before the provider starts it. When the job finishes, the charge settles to the cost recorded in your spend ledger.
- **A cancel releases the charge only when the provider never ran the job.** `cancel_job` works only while a job is still queued. A job that fails, or that you stop tracking, keeps its charge, because the provider may have billed for it.
- **Models without a published price** book $0 when they start, and count at their real cost once the provider reports it. They run only if you allowed them.
- **When a job would not fit**, `generate` is refused with `budget_exceeded`, and `roomAt` says when enough earlier charges leave the window. `estimate_cost` answers the same question without starting anything.
- **`get_spend`** returns the account's spend totals (browser runs included), this agent's limit, what it has used and what is left, and optionally the latest ledger entries and live balances from providers that publish them.

## Tools

The server offers 18 tools. `delete_asset` is offered only when you allowed the agent to delete files, and `add_character_view` and `fill_character_angle` only when you allowed it to change characters. No tool creates or deletes a character.

| Tool | What it does | Key inputs |
| --- | --- | --- |
| `list_models` | Models your connected providers can run, each with its `family`, and `families`: each model more than one provider sells, its routes cheapest first. Filter by provider or model (or family id) to get each mode's settings. | `provider`, `modelId`, `mediaType`, `inputMode` (all optional) |
| `list_characters` | The account's characters, with handles, looks, how many views each has, and a short-lived thumbnail link. | None |
| `get_character` | One character in full, its master inline, and the connected models that can take it. With "Allow changing characters", also its empty angles and the fill models with their price. | `characterId` or `handle` |
| `add_character_view` | Adds a library image to an empty angle of a character, only if it matches the master image. Hidden unless you allowed changing characters. | `characterId` or `handle`, `slot`, `assetId` |
| `fill_character_angle` | Draws an empty angle with an image model and charges it to the agent's limit; it joins only if it matches the master image. Hidden unless you allowed changing characters. | `characterId` or `handle`, `slot`, `provider` and `modelId` (optional), `idempotencyKey` |
| `estimate_cost` | Prices a request and checks it against the agent's limit, without running it. Without `provider`, shows the route `generate` would choose and every route compared (`routing`). With characters, also returns the compiled prompt and which image goes in which slot. | The same fields as `generate` |
| `add_reference` | Stages a reference image, reference video, reference audio, or a source video for edit mode (from a file, a link, or a section of a YouTube video), and returns an `uploadId`. | `url`, `upload` with `mimeType` and `bytes`, or `youtube` with `url`, `startSeconds` and `endSeconds` |
| `generate` | Starts an image or video job and charges its estimate to the agent's limit. Returns at once. Without `provider`, runs on the cheapest connected provider for that model and those settings, with one fallback (`routing`). Seedance 2.5 draft is `values.draft: true` and is off unless you set it. | `provider` (optional), `modelId`, `mediaType`, `inputMode`, `prompt`, `values`, `references`, `referenceVideos`, `referenceAudios`, `sourceVideo`, `characters`, `chain`, `allowFallback`, `idempotencyKey` |
| `finalize_draft` | Renders one Seedance 2.5 draft at 1080p. A new job and a separate charge. Do not resend the prompt or media. The length is the one saved on that draft; a different `durationSeconds` is refused. | `jobId` or `draftId`, `idempotencyKey` |
| `get_job` | A job's state and, once saved, its outputs with download links and, for a scene with characters, `match`. A Seedance draft includes `draftId`. A job `generate` routed has `routing`, with `fallbackOccurred` and why. `purged` lists older library files removed to make room for it. Can wait for a change, including a pending match score. | `jobId`, `waitSeconds` (0 to 25) |
| `list_jobs` | The account's recent jobs, newest first, including ones started in the browser. | `state` (`active`, `needs_attention`, `finished` or `all`), `limit` (up to 100) |
| `cancel_job` | Cancels a job that is still queued and releases its charge. | `jobId` |
| `resume_job` | Tries again on a job that needs attention, when its `failureReason` can be fixed by trying again. At most three times. | `jobId` |
| `dismiss_job` | Stops tracking a job that needs attention. The provider may still finish it and charge for it. | `jobId`, `remove` (also takes it off the list) |
| `list_assets` | The library's saved images and videos, newest first, 50 at a time, with the prompt, provider and model that made each one, and `match` for results made with characters. `recentlyPurged` lists files removed automatically in the last seven days. | `kind`, `temporaryOnly`, `cursor` |
| `view_asset` | One saved file: an image inline as a WebP up to 1024 px plus a download link, or a video's download link. | `assetId` |
| `delete_asset` | Permanently deletes a file from the library. Hidden unless you allowed it. | `assetId` |
| `get_spend` | Account spend totals, this agent's limit and what is left, and optionally ledger entries and provider balances. | `entries` (up to 50), `balances` |

Each agent can make 300 read calls, 60 write calls (`add_reference`, `cancel_job`, `dismiss_job`, `delete_asset`, `add_character_view`) and 10 submissions (`generate`, `finalize_draft`, `resume_job`, `fill_character_angle`) per minute. An account runs at most 10 jobs at a time, shared with the browser.

### Seedance drafts

Seedance 2.5 on Runware can render a 480p draft (`values.draft` set to `true` on `generate`; the default is off) and later render that same preview at 1080p with `finalize_draft`. `get_job` and `view_asset` return `draftId` when the preview has one. Finalize does not take a prompt, references, reference video, reference audio, or a source video — those stay on the draft — and it is budget-checked on its own, using the documented 1080p rate. Runware does not publish a separate finalize price, so that figure is an estimate until the provider reports a cost.

Pass `jobId` and the length is taken from that draft (`durationSeconds`, or `sourceDurationSeconds` on an edit). You can omit `durationSeconds`. Passing a length more than a second off the saved one is refused, and nothing is reserved. A bare `draftId` is matched to the draft job on this account and priced the same way. A `draftId` that matches no job here is reserved at the longest length (30 seconds) and the costliest input mode, since there is no saved draft to read.

An edit draft is priced from the source clip. The Worker reads the duration out of the file before it reserves. `sourceDurationSeconds` is optional and, when you pass it, must be within a second of that length. If the length cannot be read, the draft is refused instead of priced as unknown.

## Errors

A refusal arrives as a normal tool result with `isError: true`. Its `structuredContent` is `{ code, message, retryable, … }`: `message` is a sentence you can pass on, `retryable` says whether sending the same call again later can succeed, and some codes carry more fields. Read `code`, not the message.

An HTTP 401 from the server is not a refusal. It means the connection was disconnected from the Connected agents panel or has expired, and the person has to reconnect from their client.

### Requests and settings

| Code | Retryable | What it means and what to do |
| --- | --- | --- |
| `invalid_field` | No | An argument is wrong. `field` names it, and `allowed`, `min` or `max` say what it accepts. Fix it, calling `list_models` for the model's settings. |
| `invalid_settings` | No | The provider's own check rejected the settings. Compare them with `list_models` for that model and mode. |
| `content_floor` | No | The request violates a content restriction that applies to every filter level. Explain the refusal; do not retry the same request or try another filter level. |
| `invalid_request` | No | The request was malformed, for example a `cursor` that did not come from `list_assets`. |
| `invalid_references` | No | The same reference was passed twice, or a file is in the wrong role: images go in `references`, reference videos in `referenceVideos`, reference audio in `referenceAudios`, and an edit source in `sourceVideo`. WebM passed as a reference video is refused: it is an edit source. A clip over that model's own size or length is refused before the job is reserved. |
| `invalid_token` | No | Scene Assembly built an invalid submission token. This should not happen; report it. |
| `not_found` | No | No job, file or character with that id on this account. A character from another account is `not_found` too. For a character in `generate`, it can also mean the character or one of its images was removed after `estimate_cost`: call `list_characters` again. |
| `draft_unavailable` | No | That job is not a Seedance 2.5 draft, or it has no `draftId` yet. Generate a 480p draft and wait until `get_job` returns one. |
| `local_fixture_mode` | No | Only on a local development server with fake generation switched on, which runs image jobs and edits only. |

### Characters

| Code | Retryable | What it means and what to do |
| --- | --- | --- |
| `chain_drifted` | No | The earlier shot's last frame does not hold up against a master image: someone has drifted or is not in it. `matches` gives each character's `status` and `score`. With `earlierFrameAtSeconds`, pass `chain.useEarlierFrame: true` to continue from that earlier frame; without it, generate the earlier shot again. Nothing was charged. |
| `scorer_unavailable` | Yes | The face comparison a chain or a new angle needs could not run just now, and neither is ever done unchecked. Try again in a minute. |
| `below_admission` | No | The image does not match the master image closely enough to become that angle, or shows no face. `score` and `needs` are on the 0 to 100 scale. Nothing changed; try another image. |
| `slot_taken` | No | That angle already has an image. `allowed` lists the empty ones. Agents never replace an angle. |
| `view_exists` | No | That library file was already added to this character, and may since have been removed by the person. Use another image. |
| `revision_conflict` | Yes | The character changed while the angle was being added. Call `get_character` and try again. |

### Providers

| Code | Retryable | What it means and what to do |
| --- | --- | --- |
| `connection_required` | No | The account has no key for that provider. Ask the person to connect one on their account page; an agent cannot add keys. |
| `provider_unavailable` | No | Background generation is not available for that provider. Pick another one from `list_models`. |

### Budget and limits

| Code | Retryable | What it means and what to do |
| --- | --- | --- |
| `budget_exceeded` | No | The job's estimate does not fit in what is left of the 24-hour limit. Carries `estimateUsd`, `limitUsd`, `usedUsd`, `remainingUsd` and `roomAt`: the time, in milliseconds since the Unix epoch, when enough room frees up, or `null` when this job costs more than the whole limit. Tell the person rather than retrying sooner. |
| `cost_unknown` | No | The model has no published price and the person has not allowed unpriced models. Choose a priced model, or ask the person to allow them in the Connected agents panel. |
| `rate_limited` | Yes | This agent is calling too often. Wait `retryAfterSeconds`, then retry. |
| `active_jobs` | No | The account already has 10 jobs running. Wait for one to finish (`list_jobs` with `state: "active"`), or cancel one. |
| `service_capacity` | Yes | Background generation is busy for everyone. Try again shortly. |
| `capacity` | No | If storage is full, Google Drive backup may be disconnected or too few backed-up files may qualify for automatic removal. Ask the person to free space or wait for backup to finish. If the message says to try again shortly, wait and retry once. |
| `reserved_capacity` | No | Jobs in progress are holding the rest of the account's storage. Wait for them to finish. |
| `temporary_results` | No | The account has results saved only temporarily because its storage was full. Download and delete them (`list_assets` with `temporaryOnly: true`), or wait for them to expire, before starting another job. |

### Idempotency

| Code | Retryable | What it means and what to do |
| --- | --- | --- |
| `token_conflict` | No | This `idempotencyKey` was already used for a different request, or for a job that was removed. Use a new key. |
| `request_in_progress` | Yes | A call with this `idempotencyKey` is still starting. Retry in a few seconds, or call `list_jobs`. |

### References

| Code | Retryable | What it means and what to do |
| --- | --- | --- |
| `reference_fetch_failed` | No | A reference URL was refused or could not be downloaded: not https, an IP address, a Scene Assembly address, too many redirects, an error status, a type other than PNG, JPEG, WebP, AVIF, MP4 or WebM, or a file over the size limit. The message says which. |
| `invalid_upload` | No | `add_reference` was asked for an upload of an unsupported type or size. |
| `upload_size` | Yes | A library file passed as `{ "assetId": … }` did not copy intact for the job. Retry the same `generate` call, with the same `idempotencyKey`. |
| `input_capacity` | No | Too many staged references are still in use: an account holds up to 32, 256 MB in all. Wait for the jobs using them to finish. |
| `reference_unavailable` | No | A staged upload has expired, was never finished, or was already cleaned up, or a library file cannot be used as a reference (too large or the wrong type). Stage it again. |
| `inline_input_size` | No | Gemini and CometAPI take up to 12 MB of reference images per job in all. Use smaller images. |
| `invalid_range` | No | A YouTube section is outside the model's source length, is not to a tenth of a second, runs past the end of the video, or the cut clip came out larger than 100 MB. |
| `source_unavailable` | No | The YouTube video is private, members-only, age-restricted, live or a premiere, has no version at 720p or above, or the clip does not meet the model's source size. The message says which. |
| `source_refused` | Yes | YouTube refused the download, all importers are in use or not available, the import took too long, or the section could not be cut cleanly. Wait `retryAfterSeconds`, then retry. |
| `import_rate_limited` | Yes | This account has imported 10 YouTube sections in the last hour, or another import is still running. Wait `retryAfterSeconds`. |

### Job control

| Code | Retryable | What it means and what to do |
| --- | --- | --- |
| `generation_started` | No | `cancel_job` came too late: the provider already has the job. It stays tracked; follow it with `get_job`. |
| `tracking_state_changed` | No | The job is no longer waiting for a decision. Call `get_job` to see where it is. |
| `unrecoverable` | No | Trying again cannot fix this job. Stop tracking it with `dismiss_job`. |
| `resume_exhausted` | No | The job was already resumed three times. Stop tracking it with `dismiss_job`. |
| `reconciliation_required` | No | Scene Assembly cannot tell yet whether the provider ran this job, so it cannot be resumed. Leave it, or stop tracking it with `dismiss_job`. |
| `internal_error` | Yes | Something failed inside Scene Assembly. Try again shortly. |

## Security and privacy

- **Sign-in is OAuth 2.1.** Your client gets its own access token, valid for an hour and refreshed for up to 30 days. It is tied to your account and to this one connection, and disconnecting stops it on the next call.
- **Keys stay on the server.** Jobs run with the provider keys stored on your account. No tool returns a key, and an agent cannot add, read or change one.
- **Download links are short-lived and open.** A link from `get_job` or `view_asset` expires after ten minutes, and anyone holding it can download the file until then. Do not paste links anywhere public; call the tool again for a fresh one.
- **Character thumbnails show a face.** A `thumbnailUrl` from `list_characters` or `get_character` is a 256 px copy of the master image, expires after ten minutes and works for whoever holds it. Never share one. The full-size images are never given to an agent; they are only copied into the jobs it starts.
- **Agent results are scored on the server.** A result an agent makes with a character is compared to that character's master image by Scene Assembly's own scoring service, which reads both through short-lived links and keeps nothing. Only the numbers are stored; no face data is. The same service checks a chained shot's frame and an angle an agent adds; for a chain it also returns that one frame, which is copied into the new job like any reference.
- **Changing characters is a separate permission.** Off unless you turn it on, and limited to adding an angle that matches the master image. An agent never creates, deletes or replaces anything on a character.
- **Upload links are credentials too.** A `putUrl` accepts one file for 15 minutes from whoever holds it.
- **Links you pass are fetched by Scene Assembly's server**, with no cookies or credentials of yours, and never from Scene Assembly's own addresses.
- **An agent sees the whole account's work:** your jobs, prompts, library, spend and characters, including what you made in the browser.
