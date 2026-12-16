# Plan: MCP cost-aware provider routing (2026-12-16)

Spec: `docs/claude/specs/2026-12-16-mcp-cost-routing.md`.

## File map

- `lib/spend/account.ts` — split the aggregator branch into `catalogRateFigure` (ledger output unchanged).
- `lib/spend/estimate.ts` — `estimateCloudJob(request, at)`, `routePrice`.
- `lib/providers/retryable-failure.ts` (new) — `isRetryableFailure`; `lib/providers/auto-retry.ts` re-exports it.
- `cloud/migrations/0020_job_routing.sql` (new), `cloud/src/schema.ts` — `routing_json`.
- `cloud/src/jobs.ts` — `assertProviderInputs` (from `acceptJob`), `acceptJob(..., routingJson)`.
- `cloud/src/mcp/routing/{families,settings,reliability,select,plan,record,rankings,fallback}.ts` (new).
- `cloud/src/mcp/budget.ts` — export `USED_MICROS`.
- `cloud/src/mcp/tools/request.ts` — `provider` optional, `allowFallback`, `RoutedInput`.
- `cloud/src/mcp/tools/jobs.ts` — `generate` routes; `submitPrepared` carries the plan; `get_job` shows `routing`.
- `cloud/src/mcp/tools/models.ts` — `estimate_cost` routes; `list_models` `family` and `families`.
- `cloud/src/mcp/server.ts`, `app/docs/mcp/guide.md`, `AGENTS.md` — docs.
- `cloud/src/generation-runner.ts` — submit step: one move to the fallback.

Do not modify: `components/**`, `store/**`, provider adapters, catalogs and promotions, `.github/workflows/*`.

## Tasks

- [x] Pricing helpers (`lib/spend`), shared retry rule. Verify: `pnpm --dir cloud test`, `pnpm test`.
- [x] Migration 0020 and local schema. Verify: `cloud/tests/job-routing-schema.test.ts`.
- [x] Routing modules and tool wiring. Verify: `cloud/tests/routing-select.test.ts`, `cloud/tests/mcp-cost-routing.test.ts`.
- [x] Workflow fallback. Verify: `mcp-cost-routing.test.ts` "fallback at submission".
- [x] Guide, server instructions, AGENTS.md. Verify: `cloud/tests/mcp-docs.test.ts`.
- [ ] Apply migration 0020 to production D1 before deploying the Worker (owner; not done here).
