**Effective date** December 16, 2026

You can use the studio as a guest. Your browser keeps your local library and settings. Generating images or video still sends your request to the services that process it. Signing in adds cloud storage and background jobs. **Google Drive backup is optional and requires separate permission.**

[Google sign-in](#google-sign-in) · [Drive backup](#google-drive-backup) · [Studio data](#studio-data) · [Storage and deletion](#storage-and-deletion) · [Contact](#contact)

## Google sign-in

When you sign in, we request `openid email profile`. We verify your Google identity and store your Google account identifier, verified email address, name and profile picture URL, when available. We use these to recognize your account and show your profile. Your browser may load your picture from Google. We create a Scene Assembly session and discard the Google sign-in tokens.

## Google Drive backup

In [Account](/account) under **Backup**, you can connect a Google account of your choice. It can differ from the one you use to sign in. We request offline access so backups can run while you’re away. The only scope requested for backup is `https://www.googleapis.com/auth/drive.file`. It covers files and folders the app creates or that you give it access to.

**What we read.** We read the connected email address to identify the destination and storage usage and limits to check for available space. We look up backup folders by name and parent, and check file and folder IDs and whether items are in the trash. We don’t download file contents from Drive or scan unrelated files.

**What we copy.** We automatically copy existing and new cloud library images and videos into monthly folders under **Scene Assembly** in your Drive. This includes imports, saved YouTube clips and temporary results that are still available. Browser-only files, temporary inputs and separate character views are outside the backup.

Each file has a companion JSON file with its prompt, asset ID, date, type and size. It can also include the provider, model, settings, rating and clip source. Filenames can contain words from your prompt or a YouTube video ID and start time. Check who can access your Drive folders before connecting. Later rating changes don’t update existing copies.

**What we keep.** Our Cloudflare account service encrypts your refresh token with AES-256-GCM before storing it in the D1 database. It uses the token to obtain short-lived access tokens from Google and encrypts any replacement refresh token. Access tokens stay in memory. We also store the Drive email, folder and file IDs, upload session URLs, filenames, progress and error information to resume transfers and show backup status.

**Your controls.**

- **Pause** stops new backup runs and keeps the connection. Signing out leaves backup enabled. If Google rejects access, backup waits for you to reconnect.
- **Back up everything again** checks recorded copies and can recreate missing or trashed items still in your library.
- **Disconnect** removes the stored refresh token, connection and per-file backup records. We also ask Google to revoke access. That request can fail. You can remove access directly in your [Google Account connections](https://myaccount.google.com/connections). Revoking there alone can leave the inactive connection stored here. Disconnect here to remove it.
- We retain the refresh token until replacement, disconnection or account deletion. Changing the destination resets tracking for the new Drive. If you switch accounts, check the old account’s permissions at Google too. A separate record of files automatically removed from the library can retain a Drive file ID until account deletion. A connected agent can see whether we had recorded a copy, without receiving the Drive ID or credentials.

**Drive copies stay in Drive.** Disconnecting, deleting a file or account, and automatic library cleanup all leave the copies intact. To remove them, delete both the media and its JSON file in Drive.

## Google API data and Limited Use

Scene Assembly’s use and transfer to any other app of information received from Google APIs will adhere to the [Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy), including the Limited Use requirements.

Vercel relays the Google authorization callbacks to our Cloudflare service. We use Google sign-in and Drive data for the account and backup features described above. We don’t pass your Google profile, Drive credentials, file IDs or file contents from Drive to AI generation providers. We don’t use Google sign-in or Drive data for advertising or model training. When you use an AI feature, including Google Gemini, its inputs come from the studio or your agent. Backup copies studio files to Drive in one direction.

## Studio data

**Creative work.** We process prompts, model settings, reference images, audio and video, generated results and feedback. We use job IDs, status, errors and timestamps to run and recover jobs. If server rendering is enabled, timeline exports temporarily send clips and edit settings to our server for processing. Ratings help sort your models and manage storage. Where the Relaxed filter is available, we record your age confirmation and the policy version you accepted.

**AI services.** Depending on your choices or your agent’s routing, Google Gemini, fal.ai, Kie.ai, Runware, Atlas Cloud, CometAPI, PiAPI, Cloudflare Workers AI or Pollinations receive the prompt, settings and applicable media or temporary links. An agent job may try another connected provider if the first submission fails. Some requests use provider upload services. Pollinations receives the prompt in the request URL. Supported Gemini requests can use Google Search. For Gemini Omni video, we ask Google to store the interaction while the job runs and try to delete it after download.

Automatic filename suggestions may send prompt text to a helper model even when another provider generates the result. Examples and source descriptions also use helper models. Depending on configuration, these run through Hugging Face’s inference router or Gemini. Describing a source can send images, sampled frames or a short video.

**Characters.** We keep names, handles, descriptions, reference views and any recorded consent for using a real person’s likeness. Generation can send character descriptions and images to the provider. Runware may store reusable copies. To check likeness we compare faces in images or sampled video frames. The studio runs these comparisons in your browser, which may download the face models from Hugging Face. Agent workflows can use a Cloudflare container. We keep scores and measurement details, including for cloud results, and discard the face vectors after comparison. Scores can remain after you delete a character.

**YouTube.** Previewing a clip loads YouTube’s player. For imports, our Cloudflare service uses the video ID and selected times to retrieve and cut the clip, potentially through a proxy. The clip becomes a temporary input. If you choose to save it and space permits, the library also keeps a copy with source details including the title, video ID and time range.

**Connections and costs.** We use your provider keys to validate connections, run requests and check supported balances and usage. Providers handle their charges. We don’t collect payment card details. Spend records can include the provider, model, time, quantity, cost or estimate and part of your prompt. Provider balances may reflect activity outside this studio.

**Connected agents.** If you authorize an [MCP client](/docs/mcp), we record the client, permissions, budget, activity and charges. The client receives its own access and refresh tokens. It can use your saved connections to run jobs, see prompts, results, character thumbnails, scores, spend and supported balances, and retrieve media. If an agent provides a reference URL, our service requests the file from that host. Deleting assets and changing characters require additional permissions. We don’t give the client your provider keys. Disconnect it in Account to block new calls. The client may retain information it already received.

## Browser storage and cookies

- Local storage keeps preferences, draft prompts, prompt history, timeline settings, spend and provider credentials. **Browser keys are stored without app-level encryption.** Anyone with access to the browser profile may be able to read them. Requests can pass keys through our servers to the relevant provider.
- Saving Connections while signed in also syncs eligible keys to your account unless you opt out for that provider on the device. Cloud keys are encrypted with AES-256-GCM and kept until replaced, removed or the account is deleted. We keep a last-four-character hint for display.
- IndexedDB holds the local gallery, media, ratings and browser characters. Browser storage limits can cause older items to be removed. Signing out or deleting an account leaves local data on the device. Use the studio’s removal controls or clear site data in each browser.
- We use a session cookie for up to 30 days and short-lived cookies to link sign-in, backup and agent authorization to the browser that started them. Signing out ends the current session.

## Hosting, analytics and logs

Vercel serves the web app and processes web requests, including account requests to our Cloudflare service. Cloudflare runs background work and stores account records in D1, media in R2 and agent authorization records in KV. Temporary media links allow anyone holding a valid link to access the specified resource, so keep them private.

We use request information such as IP addresses and account identifiers to limit abuse. The YouTube importer also stores recent request times per account. Error logs can include provider errors, job or file IDs and import diagnostics. The production site loads Plausible for traffic analytics. Generation events report provider, route, model, filter level, media type and outcome. We omit prompts and media from those event fields.

Other services process requests under their own policies. Removing data here does not guarantee removal of copies already held by providers or agents.

## Storage and deletion

- **Temporary files.** Unused cloud inputs expire after 24 hours. Cleanup can remove used inputs sooner when jobs finish, or keep them longer for unfinished jobs. Results that exceed available space expire after 24 hours unless moved into regular storage.
- **Cloud library.** The default limit is 1 GB. We can automatically make room only while Google Drive backup is connected, even if paused. We remove files from Cloudflare only if they’re at least 24 hours old and we’ve recorded a completed copy on that Drive. Videos go before images, oldest first with Good and Great last within each group. We skip character views, files being backed up or awaiting verification, and outputs of active or recently finished jobs. We don’t recheck Drive at removal time, so keep important copies in Drive or download them.
- **Individual deletion.** Removing a cloud file blocks access in the library and queues its bytes for deletion. Records such as prompts, ratings, scores, job and spending history, and automatic removal records can remain until account deletion, even when hidden from view.
- **Account deletion.** Delete your account from [Account](/account) to end sessions and remove your profile, library records, keys and backup tracking. We request Google Drive revocation and block connected agents. Separate rate-limit records and logs can outlast the account. File deletion runs in the background, with repeat checks for at least 24 hours. Providers may finish and bill jobs they already accepted. Remember to remove any browser data and Drive copies separately.

## Contact

Scene Assembly is operated by Simon Myazin in the State of Florida, United States. For privacy questions or requests about your data, contact [support@mzork.com](mailto:support@mzork.com).
