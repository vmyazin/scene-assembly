-- How an agent's job chose its provider: docs/claude/specs/2026-12-16-mcp-cost-routing.md.
-- JSON written by the MCP generate tool (cloud/src/mcp/routing): the routes it compared with their prices, the route it chose, the fallback route it may switch to once, and, after a switch, which route failed and why.
-- NULL for every browser job and every job started before this column. The generation Workflow reads it only to decide whether a failed submission may move to the fallback route.
-- Additive, so it is safe to apply before the Worker that writes it deploys. That Worker writes the column on every agent job, so this must be applied first.
ALTER TABLE account_jobs ADD COLUMN routing_json TEXT;
