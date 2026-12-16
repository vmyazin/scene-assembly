# Cloud library sort

Status: Implemented, pending review

## Context

The account page's Cloud library (`components/account/AccountConsole.tsx`) listed assets
newest first only, 50 per page, keyset-paged by `listAssets` in `cloud/src/job-routes.ts`
with a `<created_at>:<id>` cursor. Rating, model and kind filters already narrow inside
SQL, before LIMIT, because filtering a fetched page hides older matches. The same rule
applies to order: sorting one loaded page of 50 would show the largest of *those* 50.

## Goals

- A Sort menu in `RatingFilterBar`, beside "Group by prompt", styled like the model
  `<select>`, labelled "Sort by" for assistive tech. Options: Newest first (default),
  Oldest first, Largest first, Smallest first, Highest rated.
- Ordering in the Worker query; `GET /api/account/assets?sort=…`, unknown values 400.
- Size is `account_assets.bytes` (NOT NULL since migration 0003). No migration.
- Highest rated: Great, Good, unrated, Misses (`CASE` rank 3/2/1/0).
- Every order ends in `created_at`, `id`; size and rating break ties newest first, so
  a cursor names exactly one row.
- The subtitle and the pager buttons say the active order.

## Non-goals

- Duration sorts. There is no stored output length: the requested length sits in
  `metadata.values` under per-model keys (`durationSeconds`, `duration`, sometimes a
  string) or not at all, edits store the *source* length (`sourceDurationSeconds`),
  and imports and saved YouTube sections carry neither. A sort on it would order the
  clips that happen to have a key and dump the rest in one block.
- Sort in the browser library (`GalleryGrid`) or the studio library picker
  (`AccountLibrary`). The bar draws the menu only when the host passes `onSort`.
- Sort for the MCP `list_assets` tool; it calls `listAssets` without `sort` and keeps
  newest first.
- Persisting the order. Rating, model and grouping live in component state, so sort
  does too.

## Cursor

| sort | cursor |
| --- | --- |
| newest (or absent) | `<created_at>:<id>` (unchanged) |
| oldest | `oldest:<created_at>:<id>` |
| largest / smallest | `largest:<bytes>:<created_at>:<id>` |
| rating | `rating:<rank>:<created_at>:<id>` |

The query selects the order's key expression as `sort_key`, and the next cursor is
built from it, so the cursor and the ORDER BY cannot disagree. A cursor whose prefix
does not match the requested sort is refused with 400 rather than mis-paging. The
client also resets to the first page when the sort changes (the hook's `filterKey`),
like a filter change.

## Grouping

`groupByPrompt` keeps first-seen group order and within-group order, so a sorted page
groups by each prompt's best item under the order, with its runs in order inside.
Unchanged; covered in `tests/results/rating.test.ts`. Grouping still covers one page.

## Cost

`EXPLAIN QUERY PLAN` (node:sqlite, the local schema): every order searches
`account_assets_owner (user_id=?)`; newest and oldest add a temp B-tree for the id
tiebreak only, size and rating a temp B-tree for the whole ORDER BY over one owner's
rows. The counts query on the same request already scans those rows, and the 1 GB cap
keeps them modest, so no index was added.

## Scope

`lib/account/library-sort.ts` (shared vocabulary, Worker-safe), `listAssets` and the
`/api/account/assets` route, `useAccountLibrary`, `RatingFilterBar`, `AccountConsole`.
