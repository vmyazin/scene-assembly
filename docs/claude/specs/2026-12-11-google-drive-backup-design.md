# Google Drive Backup for the Cloud Library

**Status:** Approved design
**Date:** 2026-12-11

## Context

Signed-in users store generated images, videos, browser imports, and saved YouTube clips in a private Cloudflare R2 bucket backed by D1 (`account_assets`), with a 1 GB permanent quota and 24-hour overflow retention (`account_asset_retention`). Today, Cloudflare is the sole copy of those files unless the user downloads each one manually.

Users want an automatic, add-only backup into their own Google Drive so every cloud library asset (including temporary overflow results before they expire) has an independent copy outside Cloudflare, with a `.json` sidecar holding its prompt and generation metadata.

## Goals

1. **Separate Google Drive OAuth (`drive.file` only):**
   - Connect from a new **Backup** panel in the Account settings rail without altering the user's Google sign-in identity (a different Google account may be connected).
   - Request only `https://www.googleapis.com/auth/drive.file` with `access_type=offline` and `prompt=consent select_account`, and read the connected email from `GET /drive/v3/about?fields=user(emailAddress)`.
   - Isolate Drive OAuth state (`account_backup_oauth`) and binding cookie (`sa_backup_oauth`) from sign-in OAuth, binding every attempt to the signed-in `user_id`.
   - Encrypt the Google refresh token with the existing `ACCOUNT_ENCRYPTION_KEYS` AES-GCM key ring under a dedicated AAD domain (`['scene-assembly-backup', owner, 'google-drive', version]`), stored in `account_backups` (never in `account_connections`).

2. **Capture path untouched; bounded, resumable scheduled runner:**
   - Do not modify `captureResult`, browser import completion, or YouTube library capture.
   - Discover unbacked-up live assets (`account_assets.deleted = 0`) lazily in the 5-minute scheduled pass (`runScheduledMaintenance`), ordering expiring temporary overflow assets first (soonest `expires_at`), then permanent assets oldest-first.
   - Bound every scheduled pass by files, bytes, subrequests, and wall clock, round-robin across accounts, and lease claimed items (`claimed_until`) so overlapping 5-minute ticks never duplicate files or folders in Drive, and backup never starves job dispatch, spend reconciliation, or cleanup.
   - Stream R2 bytes in 8 MiB ranged chunks (`ASSETS.get(key, { range })`) into Google Drive resumable upload sessions, persisting `upload_uri` and `uploaded_bytes` in D1 so large videos (up to 1 GB) resume cleanly across ticks within Worker memory limits.

3. **Folder layout, naming, and sidecar:**
   - Layout in Drive: `Scene Assembly/YYYY-MM/<base>.<ext>` and `<base>.json` (UTC `YYYY-MM`).
   - Extract `modelFileCode` into a Worker-safe shared module (`lib/model-file-code.ts`) and build deterministic filenames in `lib/account/backup-name.ts`: `<YYYY-MM-DD>_<slug>-<modelCode>_<shortId>.<ext>` (or `<YYYY-MM-DD>_youtube-<videoId>-<start>s_<shortId>.<ext>` for saved YouTube clips). The short asset-id suffix prevents filename collisions in Drive when the same prompt is run repeatedly.
   - Track `drive_file_id` and `drive_sidecar_id` separately so a sidecar retry never re-uploads the media file.
   - Strip internal IDs (`referenceIds`, `draftId`, `sourceVideoId`, `editReferencePlan`, `fill`) and `local-test` placeholder provider values from the sidecar `.json`.

4. **Resilience, add-only guarantees, and honest status:**
   - **Add-only:** Deleting an asset in Scene Assembly never deletes its Drive copy; changing a rating never rewrites an existing sidecar; disconnecting or deleting the account revokes the Google token best-effort and leaves every Drive file intact.
   - **Trashed folder detection:** Check `trashed === true` (not only 404) on cached root and month folder IDs before uploading, recreating the folder if deleted or trashed.
   - **Back up everything again (verify-then-fill):** Mark copied items `verify_needed = 1` and reset failed items to `waiting`; the runner checks whether recorded Drive IDs still exist and are not trashed, re-uploading only missing/trashed files so Drive is never filled with duplicates.
   - **Drive full (`drive_full`):** Enter slow backoff (`about.get` `storageQuota` probe every 60 minutes, plus a manual "Check now" action) and resume automatically once space is available.
   - **Revoked connection (`auth_error`):** Pause backup until the user clicks **Reconnect**.
   - **Deleted/expired before copy (`skipped`):** Assets whose row was deleted or whose R2 object disappeared before backup copied them are marked `skipped` rather than retrying forever.
   - **Reconnecting a different Drive account:** Fresh `connection_id` resets backup tracking for that account so the new Drive gets a complete copy.

5. **Account UI & local credential-free development:**
   - Render `BackupPanel` inside the ~300 px settings rail of `AccountConsole`, using `ActionMenu` (`⋯`), `ConfirmDialog` (for Disconnect and Back up everything again), owner/epoch guards (`X-Account-Id`), and conditional polling while `waiting > 0`.
   - Support compile-time local fake backup (`DEV_FAKE_BACKUP=1`, matching `DEV_FAKE_GENERATION` and `DEV_FAKE_SCORER`) so local development and smoke testing work without real Google credentials.

## Non-goals

- Restoring files from Google Drive back into Scene Assembly.
- Backing up character master/angle images, staged one-use inputs, or the browser-only IndexedDB gallery.
- MCP agent tools for configuring or triggering backup.
- Other cloud destinations (Dropbox, S3, OneDrive).
- Per-card "in Drive" badges in `CloudAssetGrid`.

## Scope and implementation boundary

- **Lives inside:**
  - `cloud/migrations/0019_google_drive_backup.sql` and `cloud/src/schema.ts` (`BACKUP_SCHEMA`, `LOCAL_SCHEMA`, `bootstrapLocalSchema`).
  - `lib/model-file-code.ts`, `lib/account/backup-name.ts`, `lib/account/contracts.ts`, `lib/account/gateway.ts`, and `lib/download-name.ts` (delegating `modelFileCode`).
  - `cloud/src/vault.ts` (`encryptBackupToken`, `decryptBackupToken`), `cloud/src/security.ts` (`backup_oauth` cookie kind, `DEV_FAKE_BACKUP`), `cloud/src/backup/*` (OAuth, Drive API client, fake local Drive transport, bounded scheduled runner, HTTP routes).
  - `cloud/src/index.ts`, `cloud/src/ingress.ts`, `cloud/src/lifecycle.ts` (wiring routes, ingress limits, scheduled pass, and pre-cascade token revocation on account deletion).
  - `components/account/BackupPanel.tsx`, `components/account/AccountConsole.tsx`, `components/account/AccountDeletion.tsx`.
  - `cloud/.dev.vars.example`, `docs/deployment.md`, and `AGENTS.md` auto-load routing.
- **Must not touch:**
  - `cloud/src/assets.ts` (`captureResult`, `writeOutput`, `deleteAsset`), `cloud/src/imports.ts`, `cloud/src/youtube/library.ts`.
  - `account_connections` table, `account_oauth` table, or `/api/account/session` provider connections payload.
  - `cloud/src/mcp/*` or `app/docs/mcp/guide.md`.
  - Studio generation workspaces or `CloudAssetGrid` cards.

## Setup outside the code

1. In Google Cloud Console:
   - Enable the **Google Drive API**.
   - Add `https://www.googleapis.com/auth/drive.file` to the OAuth consent screen.
   - Add the callback URL to Authorized redirect URIs: `https://sceneassembly.mzork.com/api/account/backup/google-drive/callback` (plus preview and `http://localhost:3097/...` for local testing).
   - **Publish the OAuth consent screen out of External / Testing to Production** (brand verification only for non-sensitive `drive.file`). While in Testing mode, Google expires refresh tokens after 7 days.
2. Apply D1 migration `0019_google_drive_backup.sql` remotely before deploying the Worker (`pnpm --dir cloud exec wrangler d1 migrations apply scene-assembly-accounts --remote`).
