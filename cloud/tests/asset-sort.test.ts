import { describe, expect, it } from 'vitest';
import type { DatabaseSync } from 'node:sqlite';
import { listAssets } from '../src/job-routes';
import { accountCall, agentEnv, OWNER, seedAsset, seedUser, signIn } from './agent-fixtures';

type Env = ReturnType<typeof agentEnv>['env'];
type Rating = 'down' | 'good' | 'great' | null;
interface Seed { id: string; createdAt: number; bytes: number; kind?: 'image' | 'video'; rating?: Rating; modelId?: string; temporary?: boolean; userId?: string }

function seed(db: DatabaseSync, row: Seed) {
  seedAsset(db, { id: row.id, jobId: null, kind: row.kind ?? 'image', mimeType: row.kind === 'video' ? 'video/mp4' : 'image/png', bytes: row.bytes, createdAt: row.createdAt, userId: row.userId });
  const metadata = { provider: 'runware', modelId: row.modelId ?? 'model-a', mediaType: row.kind ?? 'image', inputMode: 'text', prompt: `prompt ${row.id}`, values: {}, referenceIds: [] };
  db.prepare('UPDATE account_assets SET metadata_json=?, rating=? WHERE id=?').run(JSON.stringify(metadata), row.rating ?? null, row.id);
  if (row.temporary) db.prepare('INSERT INTO account_asset_retention (asset_id,expires_at) VALUES (?,?)').run(row.id, Date.now() + 86_400_000);
}

type Options = { kind?: string | null; temporaryOnly?: boolean; rating?: string; provider?: string; modelId?: string; sort?: string | null; cursor?: string | null };
const list = (env: Env, options: Options = {}) => listAssets(env, OWNER, { kind: null, cursor: null, temporaryOnly: false, ...options });

/** Every id the library returns under these options, following cursors to the end. */
async function pageAll(env: Env, options: Options = {}) {
  const ids: string[] = [], cursors: string[] = [];
  let cursor: string | null = null;
  for (let guard = 0; guard < 20; guard++) {
    const page = await list(env, { ...options, cursor });
    ids.push(...page.assets.map(asset => asset.id));
    if (!page.nextCursor) return { ids, cursors };
    cursors.push(page.nextCursor);
    cursor = page.nextCursor;
  }
  throw new Error('paging did not end');
}

const RANK: Record<string, number> = { great: 3, good: 2, unrated: 1, down: 0 };
const byNewest = (a: Seed, b: Seed) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1);
const EXPECTED: Record<string, (a: Seed, b: Seed) => number> = {
  newest: byNewest,
  oldest: (a, b) => -byNewest(a, b),
  largest: (a, b) => b.bytes - a.bytes || byNewest(a, b),
  smallest: (a, b) => a.bytes - b.bytes || byNewest(a, b),
  rating: (a, b) => RANK[b.rating ?? 'unrated'] - RANK[a.rating ?? 'unrated'] || byNewest(a, b),
};
const RATINGS: Rating[] = ['great', 'good', null, 'down'];

/**
 * 130 rows, enough for three pages, with ties on purpose: sizes repeat every
 * seven rows and several rows share a created_at, so paging only works if the
 * cursor carries the tiebreakers as well as the key.
 */
function library(db: DatabaseSync) {
  const rows: Seed[] = Array.from({ length: 130 }, (_, n) => ({
    id: `asset-${String(n).padStart(3, '0')}`,
    createdAt: 1_000 + Math.floor(n / 3),
    bytes: ((n * 37) % 7) * 1_000 + 500,
    kind: n % 2 ? 'video' : 'image',
    rating: RATINGS[n % 4],
    modelId: n % 5 === 0 ? 'model-b' : 'model-a',
    temporary: n % 6 === 0,
  }));
  rows.forEach(row => seed(db, row));
  return rows;
}

describe('library sort', () => {
  it('orders a small library by each sort', async () => {
    const { db, env } = agentEnv();
    seed(db, { id: 'small-old', createdAt: 1, bytes: 100, rating: 'down' });
    seed(db, { id: 'big-mid', createdAt: 2, bytes: 9_000, rating: 'good' });
    seed(db, { id: 'mid-new', createdAt: 3, bytes: 4_000 });
    seed(db, { id: 'great-newest', createdAt: 4, bytes: 4_000, rating: 'great' });
    const ids = async (sort?: string) => (await list(env, { sort })).assets.map(asset => asset.id);

    expect(await ids()).toEqual(['great-newest', 'mid-new', 'big-mid', 'small-old']);
    expect(await ids('newest')).toEqual(await ids());
    expect(await ids('oldest')).toEqual(['small-old', 'big-mid', 'mid-new', 'great-newest']);
    // Equal sizes fall back to newest first.
    expect(await ids('largest')).toEqual(['big-mid', 'great-newest', 'mid-new', 'small-old']);
    expect(await ids('smallest')).toEqual(['small-old', 'great-newest', 'mid-new', 'big-mid']);
    // Great, Good, unrated, then Misses.
    expect(await ids('rating')).toEqual(['great-newest', 'big-mid', 'mid-new', 'small-old']);
  });

  it('breaks rating ties newest first', async () => {
    const { db, env } = agentEnv();
    seed(db, { id: 'good-old', createdAt: 1, bytes: 1, rating: 'good' });
    seed(db, { id: 'good-new', createdAt: 5, bytes: 1, rating: 'good' });
    seed(db, { id: 'good-same-b', createdAt: 3, bytes: 1, rating: 'good' });
    seed(db, { id: 'good-same-a', createdAt: 3, bytes: 1, rating: 'good' });
    expect((await list(env, { sort: 'rating' })).assets.map(asset => asset.id)).toEqual(['good-new', 'good-same-b', 'good-same-a', 'good-old']);
  });

  for (const sort of Object.keys(EXPECTED)) {
    it(`pages through every row exactly once when sorted ${sort}`, async () => {
      const { db, env } = agentEnv();
      const rows = library(db);
      const { ids, cursors } = await pageAll(env, { sort });
      expect(cursors).toHaveLength(2);
      expect(ids).toEqual([...rows].sort(EXPECTED[sort]).map(row => row.id));
    });
  }

  it('sorts inside the kind, temporary, rating and model filters, across pages', async () => {
    const { db, env } = agentEnv();
    const rows = library(db);
    const cases: { options: Options; keep: (row: Seed) => boolean }[] = [
      { options: { kind: 'video' }, keep: row => row.kind === 'video' },
      { options: { kind: 'image' }, keep: row => row.kind === 'image' },
      { options: { temporaryOnly: true }, keep: row => Boolean(row.temporary) },
      { options: { rating: 'good-up' }, keep: row => row.rating === 'good' || row.rating === 'great' },
      { options: { rating: 'unrated' }, keep: row => !row.rating },
      { options: { provider: 'runware', modelId: 'model-a' }, keep: row => row.modelId === 'model-a' },
      { options: { kind: 'video', rating: 'down', provider: 'runware', modelId: 'model-a' }, keep: row => row.kind === 'video' && row.rating === 'down' && row.modelId === 'model-a' },
    ];
    for (const { options, keep } of cases) {
      for (const sort of Object.keys(EXPECTED)) {
        const { ids } = await pageAll(env, { ...options, sort });
        expect(ids, `${sort} ${JSON.stringify(options)}`).toEqual(rows.filter(keep).sort(EXPECTED[sort]).map(row => row.id));
      }
    }
  });

  it('keeps the newest cursor format and names every other sort in its cursor', async () => {
    const { db, env } = agentEnv();
    library(db);
    const cursor = async (sort?: string) => (await list(env, { sort })).nextCursor;
    expect(await cursor()).toMatch(/^\d+:asset-\d+$/);
    expect(await cursor('newest')).toBe(await cursor());
    expect(await cursor('oldest')).toMatch(/^oldest:\d+:asset-\d+$/);
    expect(await cursor('largest')).toMatch(/^largest:\d+:\d+:asset-\d+$/);
    expect(await cursor('smallest')).toMatch(/^smallest:\d+:\d+:asset-\d+$/);
    expect(await cursor('rating')).toMatch(/^rating:[0-3]:\d+:asset-\d+$/);
  });

  it('refuses a cursor issued under another sort rather than mis-paging', async () => {
    const { db, env } = agentEnv();
    library(db);
    const newest = (await list(env)).nextCursor!;
    const largest = (await list(env, { sort: 'largest' })).nextCursor!;
    const smallest = (await list(env, { sort: 'smallest' })).nextCursor!;
    await expect(list(env, { sort: 'oldest', cursor: newest })).rejects.toMatchObject({ status: 400 });
    await expect(list(env, { sort: 'largest', cursor: newest })).rejects.toMatchObject({ status: 400 });
    await expect(list(env, { cursor: largest })).rejects.toMatchObject({ status: 400 });
    await expect(list(env, { sort: 'smallest', cursor: largest })).rejects.toMatchObject({ status: 400 });
    await expect(list(env, { sort: 'rating', cursor: smallest })).rejects.toMatchObject({ status: 400 });
    await expect(list(env, { sort: 'largest', cursor: 'largest:abc:1:asset-1' })).rejects.toMatchObject({ status: 400 });
  });

  it('rejects an unknown sort', async () => {
    const { env } = agentEnv();
    await expect(list(env, { sort: 'biggest' })).rejects.toMatchObject({ status: 400 });
    await expect(list(env, { sort: '' })).rejects.toMatchObject({ status: 400 });
  });

  it('sorts and pages through the account route, owner-scoped', async () => {
    const { db, env } = agentEnv();
    const rows = library(db);
    seedUser(db, 'other');
    seed(db, { id: 'theirs', createdAt: 9_999, bytes: 99_999_999, userId: 'other' });
    const cookie = await signIn(env);

    const ids: string[] = [];
    let cursor: string | null = null;
    do {
      const response = await accountCall(env, `assets?kind=video&sort=largest${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, 'GET', cookie);
      expect(response.status).toBe(200);
      const body = await response.json() as { assets: { id: string }[]; nextCursor: string | null };
      ids.push(...body.assets.map(asset => asset.id));
      cursor = body.nextCursor;
    } while (cursor);
    expect(ids).toEqual(rows.filter(row => row.kind === 'video').sort(EXPECTED.largest).map(row => row.id));

    const refused = await accountCall(env, 'assets?sort=duration', 'GET', cookie);
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ code: 'invalid_request' });
  });
});
