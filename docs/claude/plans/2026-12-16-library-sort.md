# Cloud library sort — plan

Spec: `docs/claude/specs/2026-12-16-library-sort.md`.

## File map

- `lib/account/library-sort.ts` (new): `ASSET_SORTS`, `isAssetSort`, labels, phrases.
- `cloud/src/job-routes.ts`: assets route passes `sort`; `listAssets` sort table,
  cursor parse/build, ORDER BY.
- `lib/account/use-library.ts`: `AssetFilters.sort`, query param, page reset key.
- `components/RatingFilterBar.tsx`: optional `sort` / `onSort` menu.
- `components/account/AccountConsole.tsx`: sort state, deep-link reset, subtitle,
  pager labels.

Do not modify: migrations, `cloud/src/mcp/tools/library.ts`, `GalleryGrid`,
`AccountLibrary`, `CloudAssetGrid`, `groupByPrompt`.

## Tasks

- [x] Shared vocabulary — `pnpm exec tsc --noEmit`
- [x] Worker sort and cursor — `pnpm --dir cloud exec vitest run tests/asset-sort.test.ts`
- [x] Hook, filter bar, console — `pnpm exec vitest run tests/account/library-sort.test.tsx`
- [x] Grouping order on a sorted page — `pnpm exec vitest run tests/results/rating.test.ts`
- [x] Full suites, both typechecks, `pnpm build`
