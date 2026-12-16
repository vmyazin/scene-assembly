# MCP cost-aware provider routing (2026-12-16)

Status: Approved design

## Context

The owner asked: "I want the MCP response to be intelligent enough to help
optimize on the cost and only use models from the providers that have the best
prices. At least try, with the fallback on, on the ones that are like a step
more expensive if they appear to be more reliable."

Many models are sold by several providers (Nano Banana 3 on Atlas, CometAPI,
fal.ai, Gemini, Kie.ai and Runware; Seedance 2.5, LTX-2.3 Pro, Wan 2.7, Veo 3.1
Fast…) at different prices, and dated sales move the cheapest one. Until now an
agent had to name the provider and could not see what the others charged.

`generate` does not call a provider. It books the agent's charge, accepts the
job and dispatches a Workflow (`cloud/src/generation-runner.ts`); the provider
is called inside that Workflow's `submit` step and polled afterwards.

## Goals

1. Without `provider`, `estimate_cost` and `generate` run the cheapest
   connected route that can make the same output, priced by the ledger's own
   figure (`estimateCloudJob`) at the moment of the call, sales included.
2. One fallback, on by default without `provider`: if the chosen provider fails
   to accept the submission with a retryable failure, the job moves once to the
   next cheapest route costing at most `FALLBACK_PRICE_CEILING` (1.5) times as
   much, with equal or better reliability.
3. An explicit `provider` is respected exactly as before; `allowFallback: true`
   opts it into the same one fallback.
4. Responses say which route ran, its price, every route compared (ranked, with
   prices and why any was left out), the fallback, and (in `get_job`) whether a
   fallback happened and why. `list_models` names each model's family and ranks
   the routes of every shared model.
5. The agent budget and the spend ledger hold only the route that ran.

## Non-goals

- Falling back after a provider accepted a task (async failure, poll timeout).
- Measured provider uptime; cross-account health statistics.
- Any change to the web studio's provider choices, defaults or prices.
- Fallback for scenes with characters or chained shots.
- New price tables, or aliases between differently named catalog entries.

## Design

### Families (`cloud/src/mcp/routing/families.ts`)
A family is the catalog label slugged, with a trailing " Edit" dropped (Atlas
sells NB3 image-to-image as "Nano Banana 3 Edit"). `FAMILY_ALIASES` is empty:
no catalog note states that two differently named entries are one model.

### Same output (`settings.ts`)
Settings are read from any provider's vocabulary into an `OutputSpec`
(aspect, resolution, duration, audio, background, quality, other keys) and
written back per route. Every route is priced for the agent's settings plus the
anchor route's defaults for size, length, ratio and sound (anchor: the model id
the agent named, else the first connected route). A setting a route cannot
express excludes that route (`unsupported_settings`); nothing is dropped.

### Price (`lib/spend/estimate.ts` `routePrice`)
`estimateCloudJob(request, at)` first (`basis: "estimate"`: what the budget
books). Where the ledger has no figure before the run, the published list price
through the same catalog resolver (`catalogRateFigure`, split unchanged out of
`buildAccountSpendEntry`) or Kie's `kieImageListUsd` (`basis: "list"`). Such a
route runs only if the agent may run unpriced models, exactly as before.

### Reliability (`reliability.ts`)
No measured success rate exists (the provider ranking says so). Signal: an
editorial tier per provider (fal `high` for its documented durable queue;
Pollinations `low` for documented busy failures; others `standard`; TODO:
measured rates), minus one step when this account's last 24 hours show at least
two provider-side failures (`provider_unreachable`, `provider_timeout`,
`submit_unconfirmed`, or a fallback away from it) making up at least half of
that provider's jobs. A degraded cheapest route is passed over for a healthy
one within the ceiling.

### Fallback (`select.ts`, `fallback.ts`)
Chosen at `generate` time, staged with the same uploads, and held to
`acceptJob`'s provider checks (`assertProviderInputs`); stored in the new
`account_jobs.routing_json` (migration 0020). In the Workflow's submit step, a
failure for which `isRetryableFailure` is true (no response, 408, 425, 429, 5xx;
never a content-policy message; the browser auto-retry's rule, now shared) moves
the job row (provider, connection, request, routing) and the agent charge in one
D1 batch, only if the fallback still fits the agent's 24-hour limit. Once only.

### Idempotency
An auto-routed request stores a hash of the agent's arguments; a retry with the
same key and arguments returns the same job even if another route is now
cheapest or the job moved. An explicit job compares against the request as it
was accepted, before any fallback.

## Scope and implementation boundary

Inside: `cloud/src/mcp/routing/*`, `cloud/src/mcp/tools/{request,models,jobs}.ts`,
`cloud/src/mcp/{budget,server}.ts`, `cloud/src/generation-runner.ts` (submit step
only), `cloud/src/jobs.ts` (`assertProviderInputs` extraction, `routing_json`
column), `cloud/src/schema.ts`, `cloud/migrations/0020_job_routing.sql`,
`lib/spend/{account,estimate}.ts` (pure extraction and an `at` parameter),
`lib/providers/retryable-failure.ts` (moved out of `auto-retry.ts`, re-exported).

Must not touch: web components and stores, provider adapters, catalog prices,
`buildAccountSpendEntry`'s output for any provider, the explicit-provider path's
refusals and their order.
