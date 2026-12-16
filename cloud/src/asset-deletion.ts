// cloud/src/asset-deletion.ts
/**
 * The three statements that delete a library asset: queue its R2 object, give its bytes
 * back to the quota (permanent assets only — a temporary overflow result was never
 * counted), and tombstone the row. Shared by `deleteAsset` (a person's delete) and the
 * automatic purge (cloud/src/purge.ts), so both use one accounting.
 *
 * Its own module so purge.ts can use it without importing assets.ts, which imports the
 * purge for result saves.
 *
 * `gate` adds one more condition to every statement. The purge passes "this batch's audit
 * row exists", which the batch's first statement inserted only if the asset was still
 * eligible — so a purge that lost a race to a delete, a promotion or a rating changes
 * nothing at all. Without a gate the SQL is exactly what `deleteAsset` has always run.
 */
export function assetDeletionStatements(db: D1Database, id: string, owner: string, now: number, gate?: { sql: string; binds: unknown[] }) {
  const condition = gate ? ` AND ${gate.sql}` : '';
  const binds = gate?.binds ?? [];
  return [
    db.prepare(`INSERT OR IGNORE INTO account_object_deletions (object_key,created_at) SELECT object_key,? FROM account_assets WHERE id=? AND user_id=?${condition}`).bind(now, id, owner, ...binds),
    db.prepare(`UPDATE account_storage SET used_bytes = used_bytes - COALESCE((SELECT bytes FROM account_assets WHERE id = ? AND user_id = ? AND deleted = 0 AND NOT EXISTS (SELECT 1 FROM account_asset_retention WHERE asset_id=?)),0) WHERE user_id = ?${condition}`).bind(id, owner, id, owner, ...binds),
    db.prepare(`UPDATE account_assets SET deleted = 1 WHERE id = ? AND user_id = ?${condition}`).bind(id, owner, ...binds),
  ];
}
