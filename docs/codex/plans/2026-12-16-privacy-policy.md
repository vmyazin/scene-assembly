# Public privacy policy implementation

## File map

- `app/privacy/page.tsx:1-35` and `app/privacy/policy.md:1-150` own the static notice.
- `components/SiteFooter.tsx:49-59`, `components/account/BackupPanel.tsx:216-365`,
  `app/sitemap.ts:6-32` and `app/llms.txt/route.ts:13-19` expose it.
- `tests/seo/crawlable-home.test.ts:49-82`, `tests/seo/privacy.test.tsx:1-60` and
  `tests/account/backup-panel.test.tsx:40-59` check discovery.
- `docs/privacy-audit.md:1-200` records evidence and open decisions.

Do not modify the Worker, database, deployment config, workflows or data collection.

## Tasks

Run `export COREPACK_HOME=/tmp/corepack` first.

- [x] Trace Google, browser, provider, agent and deletion paths in the audit. Check references with `nl -ba`.
- [x] Add the notice and links above. Verify with `pnpm build` and inspect the static HTML.
- [x] Check the tests above using `pnpm test`, compare with the baseline, and run `pnpm exec tsc --noEmit`, `pnpm lint` and `pnpm --dir cloud test`.
