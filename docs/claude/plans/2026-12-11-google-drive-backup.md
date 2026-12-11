# Google Drive Backup Implementation Plan

**Spec:** `docs/claude/specs/2026-12-11-google-drive-backup-design.md`
**Date:** 2026-12-11

## File map

- `cloud/migrations/0019_google_drive_backup.sql` (new) — additive tables `account_backup_oauth`, `account_backups`, `account_backup_items` and indexes.
- `cloud/src/schema.ts:185-229` — export `BACKUP_SCHEMA`, include in `CREATE_LOCAL_SCHEMA` / `LOCAL_SCHEMA`.
- `lib/model-file-code.ts` (new) — Worker-safe `modelFileCode` shared by browser download names and Worker backup names.
- `lib/download-name.ts:1-58` — import and re-export `modelFileCode` from `lib/model-file-code.ts`.
- `lib/account/backup-name.ts` (new) — Worker-safe `backupMonthFolder`, `backupAssetFilenames`, `buildBackupSidecar`.
- `lib/account/contracts.ts:100-172` — add `CloudBackupState`, `CloudBackupCounts`, `CloudBackupConnection`, `CloudBackupView`.
- `cloud/src/vault.ts:1-48` — add `encryptBackupToken` / `decryptBackupToken` with `scene-assembly-backup` AAD.
- `cloud/src/security.ts:4-46` — add `DEV_FAKE_BACKUP?: string` to `Env` and `'backup_oauth'` to `cookieName`/`cookie`.
- `cloud/src/backup/drive.ts` (new) — Google Drive REST client (OAuth URL/exchange/revoke, `about.get`, folder check/create with `trashed` detection, resumable media upload by chunk, sidecar upload, file existence verify, typed error classification).
- `cloud/src/backup/fake.ts` (new) — compile-time local fake Drive transport (`DEV_FAKE_BACKUP=1`) backed by in-memory state for credential-free local smoke testing.
- `cloud/src/backup/runner.ts` (new) — bounded scheduled runner (temp-first priority, row lease, multi-account fairness, R2 ranged chunking, sidecar resume, verify-then-fill, drive-full quota probe, backoff, skipped detection).
- `cloud/src/backup/index.ts` (new) — HTTP routes (`/api/account/backup*`), status summary query, and `revokeBackupOnAccountDelete` helper.
- `cloud/src/index.ts:1-166` — mount `backupRoutes`, add `runBackupPass` and `account_backup_oauth` pruning in `runScheduledMaintenance`.
- `cloud/src/ingress.ts:14-156` — rate-limit `/api/account/backup/google-drive/start` under `oauthStarts` and keep existing owner read/write limits.
- `cloud/src/lifecycle.ts:1-24` — revoke backup token best-effort before `DELETE FROM account_users` cascades it away.
- `lib/account/gateway.ts:11-20` — allowlist `/api/account/backup` and its subpaths (including `google-drive/callback`).
- `components/account/BackupPanel.tsx` (new) — compact ~300 px settings-rail panel using `ActionMenu`, `ConfirmDialog`, conditional polling, and `X-Account-Id` owner guards.
- `components/account/AccountConsole.tsx:1-340` — render `BackupPanel` in settings rail and toast OAuth return query (`?backup=connected|failed`).
- `components/account/AccountDeletion.tsx:20-35` — note that existing Google Drive backup copies are kept on account deletion.
- `cloud/.dev.vars.example`, `docs/deployment.md`, `AGENTS.md` — document `DEV_FAKE_BACKUP`, Google Cloud setup (including Production publishing + redirect URI), and auto-load routing.
- Tests:
  - `cloud/tests/backup-schema.test.ts` (new)
  - `cloud/tests/backup.test.ts` (new)
  - `tests/account/backup-name.test.ts` (new)
  - `tests/account/backup-panel.test.tsx` (new)

## Do not modify

- `cloud/src/assets.ts`
- `cloud/src/imports.ts`
- `cloud/src/youtube/library.ts`
- `cloud/src/mcp/*`
- `app/docs/mcp/guide.md`
- `components/account/CloudAssetGrid.tsx`

## Tasks

- [ ] 1. Add migration `0019_google_drive_backup.sql`, `BACKUP_SCHEMA` in `cloud/src/schema.ts`, `lib/model-file-code.ts`, `lib/account/backup-name.ts`, `lib/account/contracts.ts`, and `cloud/src/vault.ts` backup encryption helpers.
  - Verify: `pnpm --dir cloud typecheck && pnpm --dir cloud test tests/backup-schema.test.ts`
- [ ] 2. Implement `cloud/src/backup/drive.ts`, `cloud/src/backup/fake.ts`, `cloud/src/backup/runner.ts`, `cloud/src/backup/index.ts`, and wire `cloud/src/index.ts`, `cloud/src/ingress.ts`, `cloud/src/lifecycle.ts`, `cloud/src/security.ts`, `lib/account/gateway.ts`.
  - Verify: `pnpm --dir cloud typecheck && pnpm --dir cloud test tests/backup.test.ts`
- [ ] 3. Implement `components/account/BackupPanel.tsx` and wire into `AccountConsole.tsx` and `AccountDeletion.tsx`.
  - Verify: `pnpm test tests/account/backup-name.test.ts tests/account/backup-panel.test.tsx`
- [ ] 4. Update `cloud/.dev.vars.example`, `docs/deployment.md`, and `AGENTS.md`.
- [ ] 5. Run full Worker tests, Worker typecheck, Next.js tests, Next.js typecheck, ESLint, and credential-free local dev smoke test on non-default ports.
