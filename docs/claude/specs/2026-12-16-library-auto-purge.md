# Library auto-purge (oldest files go when the 1 GB fills up)

Status: Approved design

## Context

Each account's cloud library holds 1 GB (`account_storage.limit_bytes`, migration 0003).
When it filled up, job intake refused (`capacity` / `reserved_capacity`), results became
24-hour temporary overflow (`storage_full`), browser imports refused and saved YouTube
clips fell back to a temporary input. Google Drive backup is the uncapped archive.
Decision (Simon): when space is needed, remove the oldest library files automatically,
regardless of backup status, never Drive copies and never anything used in cast.

## Goals

- Purge just enough, oldest first by `created_at`, whenever room is needed: job intake
  (room for the reservation, counting used + reserved), result save (so results land in
  the library instead of overflow), browser import, saved YouTube clip.
- A bounded backstop in the 5-minute cron promotes temporary results of `storage_full`
  jobs and resumes those jobs through the existing `resumeJob`.
- Rated Good/Great go last. Nothing saved in the last 24 hours goes.
- Each purge is audited (`account_library_purges`, migration 0021).
- The library meter says so; MCP `generate` / `get_job` (`purged`) and `list_assets`
  (`recentlyPurged`) report it.

## Non-goals

- Deleting or touching Drive copies (backup stays add-only).
- Purging for character view uploads (`cloud/src/characters.ts` keeps refusing when full).
- Promoting temporaries of jobs that are no longer live (they still expire after 24 h).
- A last-used signal: assets only have `created_at`.

## Rules

Candidates: live, permanent (`account_asset_retention` row absent) `account_assets` rows of
the account, excluding: created under 24 h ago; a live backup lease (`claimed_until > now`);
an output of a job not in a terminal state or one that changed state in the last 24 h
(this covers the saving job and a just-promoted result); the triggering job's outputs; ids
the trigger protects. Character views live in another table and are never candidates.
No server-side scene/project/timeline table references assets (cloud scenes copy bytes
into the browser); inputs to jobs are upload copies, never asset ids.

Order: unrated and 'down' first, then 'good'/'great'; each tier oldest first.

Nothing is purged unless the candidates add up to the whole shortfall. Every trigger calls
`tryFreeLibrarySpace` (never throws), then retries its own conditional write once, so a
request can never fail because of a purge.

Deletion: `assetDeletionStatements` (`cloud/src/asset-deletion.ts`) are the exact statements
`deleteAsset` runs. The purge batch inserts the audit row first, conditioned on the full
eligibility re-checked inside the batch, and gates the three deletion statements on that
row, so concurrent deletes, promotions, ratings and backup claims cannot double-subtract or
delete a file that stopped qualifying. `used_bytes` keeps its `CHECK (used_bytes >= 0)`;
a drifted counter rolls the batch back instead of going negative.

## Scope and implementation boundary

- New: `cloud/src/purge.ts`, `cloud/src/purge-backstop.ts`, `cloud/src/asset-deletion.ts`,
  `cloud/migrations/0021_library_purges.sql`, `lib/account/auto-purge.ts`.
- Triggers: `acceptJob` (`cloud/src/jobs.ts`), `captureResult` (`cloud/src/assets.ts`),
  `beginImport` (`cloud/src/imports.ts`), `reserveLibraryRoom` (`cloud/src/youtube/library.ts`),
  `runScheduledMaintenance` (`cloud/src/index.ts`).
- Must not change: Drive backup code, `deleteAsset`'s SQL, character view quota handling,
  the Workflow's submit guard.

## Migration

`0021_library_purges.sql` is additive. Apply it before deploying the Worker, which writes
the table whenever it purges.
