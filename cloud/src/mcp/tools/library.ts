import * as z from 'zod';
import type { CloudAsset } from '../../../../lib/account/contracts';
import { assetView, deleteAsset, getAsset, type AssetRow } from '../../assets';
import { listAssets } from '../../job-routes';
import { recentPurges } from '../../purge';
import { mediaAccess } from '../../media';
import { readAccountBilling } from '../../provider-billing';
import { agentMatches, assetMatches, type AgentMatchView } from '../../scoring/scores';
import { listSpend, spendTotals } from '../../spend';
import type { Env } from '../../security';
import { budgetStatus } from '../budget';
import { ToolError } from '../errors';
import { defineTool } from '../tool';

/** Long edge of the inline preview: enough to judge a result, small enough for any client. */
export const PREVIEW_EDGE = 1024;

function toBase64(bytes: Uint8Array) {
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(binary);
}

/** A preview is a convenience: any failure means the agent gets the link instead. */
export async function imagePreview(env: Env, objectKey: string, edge = PREVIEW_EDGE): Promise<string | null> {
  if (!env.IMAGES || !env.ASSETS) return null;
  try {
    const object = await env.ASSETS.get(objectKey);
    if (!object) return null;
    const result = await env.IMAGES.input(object.body).transform({ width: edge, height: edge, fit: 'scale-down' }).output({ format: 'image/webp', quality: 80 });
    return toBase64(new Uint8Array(await result.response().arrayBuffer()));
  } catch {
    return null;
  }
}

/**
 * Each asset with `match` in the agent's shape (characterId, name, 0 to 100
 * score, drifted, status) when it was made with characters, and without the
 * field when it was not. One score query for the whole page.
 */
export async function withAgentMatches<T extends CloudAsset>(env: Env, owner: string, assets: readonly T[]): Promise<(Omit<T, 'match'> & { match?: AgentMatchView[] })[]> {
  return (await assetMatches(env, owner, assets)).map(asset => {
    // The stored match is the studio's shape; an agent gets its own, or no field at all.
    const rest: Omit<T, 'match'> & { match?: unknown } = { ...asset };
    delete rest.match;
    const match = agentMatches(asset);
    return (match ? { ...rest, match } : rest) as Omit<T, 'match'> & { match?: AgentMatchView[] };
  });
}

/** The agent's `match` for stored asset rows (get_job outputs, view_asset), in row order. */
export async function rowMatches(env: Env, owner: string, rows: readonly AssetRow[]): Promise<(AgentMatchView[] | undefined)[]> {
  return (await withAgentMatches(env, owner, rows.map(assetView))).map(asset => asset.match);
}

/** "Mara 86, Tomas pending" for a tool's text line. Empty without characters. */
export function describeMatches(match: readonly AgentMatchView[] | undefined): string {
  if (!match?.length) return '';
  return ` Match: ${match.map(entry => `${entry.name || entry.characterId} ${entry.status === 'scored' ? `${entry.score}${entry.drifted ? ' (may have drifted: check it)' : ''}` : entry.status === 'pending' ? 'pending' : 'not scored'}`).join(', ')}.`;
}

export const listAssetsTool = defineTool({
  name: 'list_assets',
  title: 'List library files',
  description: 'The account\'s saved images and videos, newest first, 50 at a time; pass nextCursor back as cursor for the next page. Each asset carries the request that made it (prompt, provider, model) and, when an agent started it, which one. A result made with characters has match: one entry per character with a 0 to 100 score, drifted, and status scored, pending or unavailable. When the 1 GB library fills up, only files at least a day old and copied to the connected Google Drive qualify for automatic removal. Videos go before images, Good or Great last within each group. Drive copies stay intact. recentlyPurged lists files removed in the last week.',
  kind: 'read',
  annotations: { readOnlyHint: true, openWorldHint: false },
  input: z.object({ kind: z.enum(['image', 'video']).optional(), temporaryOnly: z.boolean().optional(), cursor: z.string().max(200).optional() }),
  async run(ctx, args) {
    const listed = await listAssets(ctx.env, ctx.agent.user_id, { kind: args.kind ?? null, cursor: args.cursor ?? null, temporaryOnly: args.temporaryOnly === true }, ctx.now());
    // Files the library removed automatically in the last week to make room (cloud/src/purge.ts).
    const recentlyPurged = await recentPurges(ctx.env, ctx.agent.user_id, ctx.now());
    const page = { ...listed, assets: await withAgentMatches(ctx.env, ctx.agent.user_id, listed.assets), ...(recentlyPurged.length ? { recentlyPurged } : {}) };
    return { structured: page, text: `${page.assets.length} of ${page.counts.all} files.${page.nextCursor ? ' More with cursor.' : ''}${recentlyPurged.length ? ` ${recentlyPurged.length} older file${recentlyPurged.length === 1 ? ' was' : 's were'} removed automatically this week to make room (recentlyPurged).` : ''}` };
  },
});

export const viewAsset = defineTool({
  name: 'view_asset',
  title: 'View a library file',
  description: `Look at a saved result. An image comes back inline as a WebP no larger than ${PREVIEW_EDGE}px, together with a download link that expires in a few minutes; a video comes back as the link only. A result made with characters has match, as in list_assets.`,
  kind: 'read',
  annotations: { readOnlyHint: true, openWorldHint: false },
  input: z.object({ assetId: z.string().min(1).max(64) }),
  async run(ctx, { assetId }) {
    const owner = ctx.agent.user_id;
    const asset = await getAsset(ctx.env, assetId, owner);
    if (!asset) throw new ToolError('not_found', 'No file with that id in this library.');
    const access = await mediaAccess(ctx.env, owner, asset.id, 'download');
    const metadata = JSON.parse(asset.metadata_json) as { prompt?: string; provider?: string; modelId?: string; draftId?: unknown };
    const draftId = typeof metadata.draftId === 'string' && metadata.draftId ? metadata.draftId : undefined;
    const [match] = await rowMatches(ctx.env, owner, [asset]);
    const structured = { assetId: asset.id, kind: asset.kind, mimeType: asset.mime_type, bytes: asset.bytes, prompt: metadata.prompt, provider: metadata.provider, modelId: metadata.modelId, ...(draftId ? { draftId } : {}), ...(match ? { match } : {}), downloadUrl: access.url, expiresAt: access.expiresAt };
    const matchNote = describeMatches(match);
    const link = { type: 'resource_link' as const, uri: access.url, name: asset.id, mimeType: asset.mime_type };
    const preview = asset.kind === 'image' ? await imagePreview(ctx.env, asset.object_key) : null;
    const draftNote = draftId ? ` draftId is ${draftId}. Call finalize_draft to render it at 1080p; that is a separate charge.` : '';
    if (preview) return { structured, text: `Preview of ${asset.id}.${draftNote}${matchNote}`, content: [{ type: 'image' as const, data: preview, mimeType: 'image/webp' }, link] };
    return { structured, text: `${asset.kind === 'video' ? 'Videos are not shown inline; use the download link.' : 'No preview is available; use the download link.'}${draftNote}${matchNote}`, content: [link] };
  },
});

export const deleteAssetTool = defineTool({
  name: 'delete_asset',
  title: 'Delete a library file',
  description: 'Permanently delete a file from the account\'s library. Offered only when the person allowed this agent to delete files.',
  kind: 'write',
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  available: agent => agent.allow_delete === 1,
  input: z.object({ assetId: z.string().min(1).max(64) }),
  async run(ctx, { assetId }) {
    const owner = ctx.agent.user_id;
    if (!await getAsset(ctx.env, assetId, owner)) throw new ToolError('not_found', 'No file with that id in this library.');
    await deleteAsset(ctx.env, assetId, owner);
    return { structured: { ok: true, assetId }, text: `Deleted ${assetId}.` };
  },
});

export const getSpend = defineTool({
  name: 'get_spend',
  title: 'Get spend',
  description: 'What this account has spent on generation (totals from the spend ledger, which includes browser runs), this agent\'s 24-hour limit and what is left of it, optionally the latest ledger entries, and optionally live balances from providers that publish them.',
  kind: 'read',
  annotations: { readOnlyHint: true, openWorldHint: true },
  input: z.object({ entries: z.number().int().min(0).max(50).optional(), balances: z.boolean().optional() }),
  async run(ctx, args) {
    const owner = ctx.agent.user_id;
    const [totals, budget] = await Promise.all([spendTotals(ctx.env, owner), budgetStatus(ctx.env, ctx.agent, ctx.now())]);
    const entries = args.entries ? (await listSpend(ctx.env, owner, null)).entries.slice(0, args.entries) : undefined;
    const balances = args.balances ? await readAccountBilling(ctx.env, owner) : undefined;
    return {
      structured: { totals, budget, ...(entries ? { entries } : {}), ...(balances ? { balances } : {}) },
      text: `This agent has ${budget.remainingUsd.toFixed(2)} USD of its ${budget.limitUsd.toFixed(2)} USD 24-hour limit left.`,
    };
  },
});
