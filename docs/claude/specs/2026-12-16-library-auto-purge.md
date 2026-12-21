# Library auto-purge (backed-up videos first when the 1 GB fills up)

Status: Approved design

## Follow-up decision — Simon, December 20, 2026

This supersedes the December 16 decision to purge by age and rating alone.
Auto-purge requires a connected Google Drive backup and a completed copy on
that connection. Remove eligible videos before images or any other kind.
This change uses the existing backup and audit tables without a new migration.

## Context

Each account's cloud library holds 1 GB (`account_storage.limit_bytes`, migration 0003).
When it filled up, job intake refused (`capacity` / `reserved_capacity`), results became
24-hour temporary overflow (`storage_full`), browser imports refused and saved YouTube
clips fell back to a temporary input. Drive copies use the owner’s Google Drive storage.
Without a connected backup or enough eligible copies, these fallbacks still apply.

## Goals

- Purge just enough backed-up files whenever room is needed for job intake
  (room for the reservation, counting used + reserved), result save (so results land in
  the library instead of overflow), browser import, saved YouTube clip.
- A bounded backstop in the 5-minute cron promotes temporary results of `storage_full`
  jobs and resumes those jobs through the existing `resumeJob`.
- Rated Good/Great go last within each kind group. Nothing saved in the last 24 hours goes.
- Each purge is audited (`account_library_purges`, migration 0021).
- Both library meters explain the rule. MCP `generate` / `get_job` (`purged`) and `list_assets`
  (`recentlyPurged`) report it.

## Non-goals

- Deleting or touching Drive copies (backup stays add-only).
- Purging for character view uploads (`cloud/src/characters.ts` keeps refusing when full).
- Promoting temporaries of jobs that are no longer live (they still expire after 24 h).
- A last-used signal: assets only have `created_at`.

## Rules

Connected means an `account_backups` row exists for the owner, matching
`GET /api/account/storage`. The statuses `active`, `paused`, `drive_full` and
`auth_error` all count because a pause or failed upload leaves prior copies intact.
The owner's `account_backup_items` row for the asset must match the current
`connection_id`, have `state='copied'`, a non-NULL `drive_file_id` and
`verify_needed=0`. Resync can flag a missing or trashed copy, so protect the
library file until verification or a fresh upload finishes. This checks the
Worker's records without contacting Drive. It cannot detect a copy the owner
removed from Drive since the last check.

Candidates: live, permanent (`account_asset_retention` row absent) `account_assets` rows of
the account, excluding: created under 24 h ago; a live backup lease (`claimed_until > now`);
an output of a job not in a terminal state or one that changed state in the last 24 h
(this covers the saving job and a just-promoted result); the triggering job's outputs; ids
the trigger protects. Character views live in another table and are never candidates.
No server-side scene/project/timeline table references assets (cloud scenes copy bytes
into the browser); inputs to jobs are upload copies, never asset ids.

Use these tiers in order, oldest `created_at` first and then ascending asset ID
within each tier. Even a Great video goes before an unrated image, so no image
is needed if eligible videos cover the shortfall.

1. Unrated or Down videos
2. Good or Great videos
3. Unrated or Down images and other non-video files
4. Good or Great images and other non-video files

Nothing is purged unless the candidates add up to the whole shortfall. The triggers use
`tryFreeLibrarySpace` or `freeRoomForResult`. Both catch errors so a failed
purge leaves the original quota check and fallback in control.

Deletion: `assetDeletionStatements` (`cloud/src/asset-deletion.ts`) are the exact statements
`deleteAsset` runs. The purge batch inserts the audit row first, conditioned on the full
eligibility re-checked inside the batch, and gates the three deletion statements on that
row. Both queries join the current connection and item, so a disconnect, switch
to a Drive without a copy, or pending check can prevent deletion even after
selection. The audit takes its Drive ID from that same item. Concurrent deletes,
promotions, ratings and backup claims still have the same protections.
`used_bytes` keeps its `CHECK (used_bytes >= 0)`;
a drifted counter rolls the batch back instead of going negative.

## Scope and implementation boundary

- Original implementation in `cloud/src/purge.ts`, `cloud/src/purge-backstop.ts`, `cloud/src/asset-deletion.ts`,
  `cloud/migrations/0021_library_purges.sql`, `lib/account/auto-purge.ts`.
- Triggers: `acceptJob` (`cloud/src/jobs.ts`), `captureResult` (`cloud/src/assets.ts`),
  `beginImport` (`cloud/src/imports.ts`), `reserveLibraryRoom` (`cloud/src/youtube/library.ts`),
  `runScheduledMaintenance` (`cloud/src/index.ts`).
- Must not change: Drive backup code, `deleteAsset`'s SQL, character view quota handling,
  the Workflow's submit guard.

## Migration

`0021_library_purges.sql` is additive. Apply it before deploying the Worker, which writes
the table whenever it purges.
