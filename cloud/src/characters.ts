// cloud/src/characters.ts
/**
 * Account storage for the character library
 * (docs/codex/specs/2026-12-08-character-library-design.md).
 *
 * Rows live in D1, image bytes in the private ASSETS bucket under
 * `accounts/<owner>/characters/`, and those bytes count toward the same 1 GB
 * library quota as saved results.
 *
 * Every read and write of a character, here and in the MCP tools, passes
 * through `canAccessCharacter`. The functions below take an actor and call it
 * themselves, so a caller cannot reach a character around the check.
 */
import type {
  CloudCharacter,
  CloudCharacterEdit,
  CloudCharacterIntent,
  CloudCharacterSaved,
  CloudCharacterUpload,
  CloudCharacterView,
} from '../../lib/account/contracts';
import { handleKey, uniqueHandle } from '../../lib/characters/handle';
import { imageSize } from '../../lib/characters/image-size';
import {
  CharacterRuleError,
  MAX_CHARACTERS,
  MAX_VIEW_BYTES,
  type CharacterRuleCode,
  assertCharacterEdit,
  assertNewCharacter,
  assertViewJoins,
  assertViewShape,
  isCharacterId,
} from '../../lib/characters/rules';
import { VIEW_SLOTS, type CharacterLook, type CharacterOrigin, type CharacterView, type ViewSlot } from '../../lib/characters/types';
import { writeOutput } from './assets';
import { deleteQueuedObject } from './cleanup';
import { AccountError } from './jobs';
import { mediaCors, mediaOrigin, serveObject } from './media';
import { currentAccount } from './sessions';
import { storeUpload } from './uploads';
import { hash, json, randomToken, type Env } from './security';
import { listConnections, resolveConnection } from './vault';
import { runwareDeleteMedia } from '../../lib/providers/runware';

/** A character request is a description, five views' worth of numbers and a few looks. */
export const MAX_CHARACTER_BODY = 32_768;
/** How long an unfinished view upload keeps its place (and its reserved bytes). */
export const PENDING_VIEW_TTL_MS = 86_400_000;
const UPLOAD_LINK_TTL_MS = 600_000;
const VIEW_LINK_TTL_MS = 600_000;
/** A claim older than this is a Worker that died mid-upload, so the next PUT may take over. */
const STALE_CLAIM_MS = 300_000;
const UPLOAD_PURPOSE = 'character-upload';
const VIEW_PURPOSE = 'character-view';
/** A reduced master for a connected agent (`list_characters`, `get_character`). */
const THUMBNAIL_PURPOSE = 'character-thumbnail';

// ---------------------------------------------------------------------------
// Access

/** Who is asking. A signed-in browser session, or an agent connected to the same account. */
export interface CharacterActor {
  userId: string;
  via: 'session' | 'agent';
  /**
   * An agent whose person turned on "Allow changing characters"
   * (`account_agents.allow_character_edits`). Meaningless for a session.
   */
  characterEdits?: boolean;
}
/**
 * `reference` is using the character in a generation. `add-view` is adding
 * one angle image to an empty slot; `edit` is everything else a person may
 * change (name, handle, description, looks, removing a view).
 */
export type CharacterAction = 'read' | 'reference' | 'create' | 'edit' | 'add-view' | 'delete';

/**
 * The one access check for characters.
 *
 * Today: only the owner, only while the character is private (which every
 * character is). An agent may read and reference, and with the person's
 * "Allow changing characters" switch also add an angle (`add-view`), never
 * more: it never creates, edits, replaces a master or deletes. Sharing later
 * means a share table or a wider `visibility` consulted here, instead of being
 * added to each route and tool.
 */
export function canAccessCharacter(
  actor: CharacterActor | null | undefined,
  character: { user_id: string; visibility: string },
  action: CharacterAction
): boolean {
  if (!actor?.userId) return false;
  if (character.visibility !== 'private') return false;
  if (character.user_id !== actor.userId) return false;
  if (actor.via === 'agent') return action === 'read' || action === 'reference' || (action === 'add-view' && actor.characterEdits === true);
  return actor.via === 'session';
}

// ---------------------------------------------------------------------------
// Rows

export interface CharacterRow {
  id: string; user_id: string; visibility: string; client_id: string; client_revision: number | null;
  handle: string; handle_key: string; name: string; origin: CharacterOrigin;
  description: string; description_locked_at: number | null;
  master_view_id: string; master_locked_at: number;
  real_person_consent_at: number | null; voice_consent_at: number | null; scorer: string | null;
  revision: number; deleted: number; created_at: number; updated_at: number;
}
export interface CharacterViewRow {
  id: string; character_id: string; user_id: string; view_id: string; slot: ViewSlot; object_key: string;
  mime_type: string; bytes: number; width: number; height: number; origin: CharacterView['origin'];
  match_cosine: number | null; state: 'pending' | 'uploading' | 'ready'; claimed_at: number | null;
  deleted: number; added_at: number; created_at: number;
}
interface LookRow { character_id: string; look_id: string; position: number; label: string; description: string; view_id: string | null }

const notFound = () => new AccountError('Character not found.', 404, 'character_not_found');
const full = () => new AccountError('Your account needs more available storage or fewer active imports.', 409, 'capacity');

function viewOf(row: CharacterViewRow): CloudCharacterView {
  return {
    id: row.view_id, slot: row.slot, mimeType: row.mime_type, bytes: row.bytes, width: row.width, height: row.height,
    origin: row.origin, match: row.match_cosine, addedAt: row.added_at, state: row.state === 'ready' ? 'ready' : 'pending',
  };
}
function lookOf(row: LookRow): CharacterLook {
  return { id: row.look_id, label: row.label, description: row.description, ...(row.view_id ? { viewId: row.view_id } : {}) };
}
const slotOrder = (slot: ViewSlot) => VIEW_SLOTS.indexOf(slot);

function characterOf(row: CharacterRow, views: CharacterViewRow[], looks: LookRow[]): CloudCharacter {
  const ordered = inOrder(views);
  return {
    id: row.id, clientId: row.client_id, clientRevision: row.client_revision, ownerId: row.user_id,
    handle: row.handle, name: row.name, origin: row.origin,
    description: row.description, descriptionLockedAt: row.description_locked_at,
    masterViewId: row.master_view_id, masterLockedAt: row.master_locked_at,
    views: ordered.map(viewOf),
    looks: [...looks].sort((a, b) => a.position - b.position).map(lookOf),
    realPersonConsentAt: row.real_person_consent_at, voiceConsentAt: row.voice_consent_at,
    visibility: 'private', scorer: row.scorer,
    ready: views.some(view => view.view_id === row.master_view_id && view.state === 'ready'),
    revision: row.revision, createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

/** Master first, then the angles in their fixed order, then outfit images: the order everything else reads them in. */
function inOrder(views: CharacterViewRow[]) {
  return [...views].sort((a, b) => slotOrder(a.slot) - slotOrder(b.slot) || a.added_at - b.added_at || a.view_id.localeCompare(b.view_id));
}
async function liveViews(env: Env, characterId: string) {
  return inOrder((await env.DB.prepare('SELECT * FROM account_character_views WHERE character_id=? AND deleted=0').bind(characterId).all<CharacterViewRow>()).results);
}
async function looksOf(env: Env, characterId: string) {
  return (await env.DB.prepare('SELECT * FROM account_character_looks WHERE character_id=? ORDER BY position').bind(characterId).all<LookRow>()).results;
}

/**
 * The row for an id, or null when it does not exist or this actor may not do
 * `action` to it. A foreign id and a missing id are the same answer on purpose.
 * Loaded by id alone and then checked, so the decision is `canAccessCharacter`'s
 * and not a WHERE clause's.
 */
export async function loadCharacter(env: Env, actor: CharacterActor, id: string, action: CharacterAction): Promise<CharacterRow | null> {
  const row = await env.DB.prepare('SELECT * FROM account_characters WHERE id=? AND deleted=0').bind(id).first<CharacterRow>();
  return row && canAccessCharacter(actor, row, action) ? row : null;
}

async function viewOfCharacter(env: Env, row: CharacterRow): Promise<CloudCharacter> {
  return characterOf(row, await liveViews(env, row.id), await looksOf(env, row.id));
}

/** One character in full, or null. */
export async function getCharacter(env: Env, actor: CharacterActor, id: string, action: CharacterAction = 'read'): Promise<CloudCharacter | null> {
  const row = await loadCharacter(env, actor, id, action);
  return row ? viewOfCharacter(env, row) : null;
}

/**
 * The actor's characters, newest first. `readyOnly` leaves out a character
 * whose master image is still uploading, which is what an agent should see.
 */
export async function listCharacters(env: Env, actor: CharacterActor, options: { readyOnly?: boolean } = {}): Promise<CloudCharacter[]> {
  const rows = (await env.DB.prepare('SELECT * FROM account_characters WHERE user_id=? AND deleted=0 ORDER BY created_at DESC, id LIMIT ?')
    .bind(actor.userId, MAX_CHARACTERS).all<CharacterRow>()).results.filter(row => canAccessCharacter(actor, row, 'read'));
  if (!rows.length) return [];
  const views = (await env.DB.prepare('SELECT v.* FROM account_character_views v JOIN account_characters c ON c.id=v.character_id WHERE c.user_id=? AND c.deleted=0 AND v.deleted=0')
    .bind(actor.userId).all<CharacterViewRow>()).results;
  const looks = (await env.DB.prepare('SELECT l.* FROM account_character_looks l JOIN account_characters c ON c.id=l.character_id WHERE c.user_id=? AND c.deleted=0')
    .bind(actor.userId).all<LookRow>()).results;
  const characters = rows.map(row => characterOf(row, views.filter(view => view.character_id === row.id), looks.filter(look => look.character_id === row.id)));
  return options.readyOnly ? characters.filter(character => character.ready) : characters;
}

// ---------------------------------------------------------------------------
// Links to bytes

async function mint(env: Env, owner: string, viewRowId: string, purpose: string, ttl: number) {
  const origin = mediaOrigin(env), token = randomToken(), expiresAt = Date.now() + ttl;
  await env.DB.prepare('INSERT INTO account_media_tokens (token_hash,user_id,resource_id,purpose,job_id,expires_at) VALUES (?,?,?,?,NULL,?)')
    .bind(await hash(token), owner, viewRowId, purpose, expiresAt).run();
  return { url: `${origin}/character-media/${token}`, expiresAt };
}

async function pendingUploads(env: Env, row: CharacterRow, views: CharacterViewRow[]): Promise<CloudCharacterUpload[]> {
  const uploads: CloudCharacterUpload[] = [];
  for (const view of views) {
    if (view.state === 'ready') continue;
    uploads.push({ viewId: view.view_id, ...await mint(env, row.user_id, view.id, UPLOAD_PURPOSE, UPLOAD_LINK_TTL_MS) });
  }
  return uploads;
}

/**
 * A short-lived link to one view's bytes: ten minutes, usable by whoever holds
 * it, like a library download link. The link is checked again when it is used.
 */
export async function characterViewAccess(env: Env, actor: CharacterActor, characterId: string, viewId: string, action: 'read' | 'reference' = 'read') {
  const row = await loadCharacter(env, actor, characterId, action);
  if (!row) throw notFound();
  const view = await env.DB.prepare("SELECT * FROM account_character_views WHERE character_id=? AND view_id=? AND deleted=0 AND state='ready'").bind(row.id, viewId).first<CharacterViewRow>();
  if (!view) throw new AccountError('That view is not available.', 404, 'view_not_found');
  return mint(env, actor.userId, view.id, VIEW_PURPOSE, VIEW_LINK_TTL_MS);
}

/**
 * The ready views of a character with where their bytes are, for a caller that
 * copies them into job inputs. Never returned to a browser or an agent.
 */
export async function characterViewObjects(env: Env, actor: CharacterActor, characterId: string, action: 'read' | 'reference' = 'reference') {
  const row = await loadCharacter(env, actor, characterId, action);
  if (!row) throw notFound();
  return (await liveViews(env, row.id)).filter(view => view.state === 'ready')
    .map(view => ({ viewId: view.view_id, slot: view.slot, objectKey: view.object_key, mimeType: view.mime_type, bytes: view.bytes }));
}

// ---------------------------------------------------------------------------
// For connected agents (cloud/src/mcp/tools/characters.ts and request.ts)
//
// These answer null instead of throwing, so an MCP tool turns "missing",
// "another account's" and "removed since" into its one `not_found`, and no
// account-route error code leaks to an agent.

/** Long edge of the reduced master an agent sees. A face is more sensitive than a generated image. */
export const CHARACTER_THUMBNAIL_EDGE = 256;

/** One ready view of a character this actor may `action`, with where its bytes are. Null otherwise. */
export async function characterViewObject(env: Env, actor: CharacterActor, characterId: string, viewId: string, action: 'read' | 'reference') {
  const row = await loadCharacter(env, actor, characterId, action);
  if (!row) return null;
  const view = await env.DB.prepare("SELECT * FROM account_character_views WHERE character_id=? AND view_id=? AND deleted=0 AND state='ready'").bind(row.id, viewId).first<CharacterViewRow>();
  return view ? { character: row, view } : null;
}

/**
 * A ten-minute link to a reduced WebP of the master (CHARACTER_THUMBNAIL_EDGE),
 * never the original. Usable by whoever holds it, like a library download
 * link, and checked again when it is used. Null when the actor may not read it.
 */
export async function characterThumbnailAccess(env: Env, actor: CharacterActor, characterId: string) {
  const row = await loadCharacter(env, actor, characterId, 'read');
  if (!row) return null;
  const found = await characterViewObject(env, actor, characterId, row.master_view_id, 'read');
  return found ? mint(env, actor.userId, found.view.id, THUMBNAIL_PURPOSE, VIEW_LINK_TTL_MS) : null;
}

/**
 * Copies one view into the owner's staged job inputs, the way
 * `copyAssetToUpload` copies a library file, so an accepted job keeps its
 * images however the character changes later. Null when the character or view
 * is gone or this actor may not reference it.
 */
export async function copyCharacterViewToUpload(env: Env, actor: CharacterActor, characterId: string, viewId: string): Promise<string | null> {
  const found = await characterViewObject(env, actor, characterId, viewId, 'reference');
  if (!found) return null;
  const object = await env.ASSETS?.get(found.view.object_key);
  if (!object) return null;
  try {
    return (await storeUpload(env, actor.userId, object.body, found.view.bytes, found.view.mime_type)).id;
  } catch (error) {
    await object.body.cancel().catch(() => {});
    throw error;
  }
}

/** The reduced master behind a thumbnail link. Never the original bytes: no resizer means no thumbnail. */
async function serveThumbnail(request: Request, env: Env, view: CharacterViewRow): Promise<Response> {
  const unavailable = () => json({ error: 'The thumbnail is temporarily unavailable.' }, 503);
  if (!env.IMAGES || !env.ASSETS) return unavailable();
  try {
    const object = await env.ASSETS.get(view.object_key);
    if (!object) return unavailable();
    const result = await env.IMAGES.input(object.body)
      .transform({ width: CHARACTER_THUMBNAIL_EDGE, height: CHARACTER_THUMBNAIL_EDGE, fit: 'scale-down' })
      .output({ format: 'image/webp', quality: 80 });
    const bytes = await result.response().arrayBuffer();
    const headers = new Headers({ 'Cache-Control': 'private, no-store', 'Content-Type': 'image/webp', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Content-Length': String(bytes.byteLength) });
    return new Response(request.method === 'HEAD' ? null : bytes, { status: 200, headers });
  } catch {
    return unavailable();
  }
}

// ---------------------------------------------------------------------------
// Writes

function ruleStatus(error: CharacterRuleError) {
  return ['master_locked', 'description_locked', 'slot_taken', 'handle_taken'].includes(error.code) ? 409 : 400;
}
/** Shared rules speak in their own error; the routes and tools speak AccountError. */
function ruled<T>(run: () => T): T {
  try { return run(); }
  catch (error) {
    if (error instanceof CharacterRuleError) throw new AccountError(error.message, ruleStatus(error), error.code);
    throw error;
  }
}
const invalid = (message = 'Invalid character request.') => new AccountError(message, 400, 'invalid_character');
const timestamp = (value: unknown, now: number) => typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= now + 300_000;

function readIntent(value: unknown, now: number): CloudCharacterIntent & { masterLockedAt: number } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const body = value as Partial<CloudCharacterIntent>;
  if (!isCharacterId(body.clientId)) throw invalid('Use a stable character id.');
  if (body.descriptionLockedAt !== null && !timestamp(body.descriptionLockedAt, now)) throw invalid();
  if (body.realPersonConsentAt !== null && !timestamp(body.realPersonConsentAt, now)) throw invalid();
  if (body.masterLockedAt !== undefined && !timestamp(body.masterLockedAt, now)) throw invalid();
  if (body.scorer !== null && (typeof body.scorer !== 'string' || body.scorer.length > 64)) throw invalid();
  if (body.clientRevision !== undefined && body.clientRevision !== null && (!Number.isSafeInteger(body.clientRevision) || body.clientRevision < 0)) throw invalid();
  if (!Array.isArray(body.views) || !Array.isArray(body.looks) || typeof body.masterViewId !== 'string') throw invalid();
  const intent = body as CloudCharacterIntent;
  ruled(() => assertNewCharacter({ ...intent, id: intent.clientId }));
  if (intent.descriptionLockedAt !== null && !intent.description.trim()) throw invalid('Write a description before locking it.');
  return { ...intent, masterLockedAt: intent.masterLockedAt ?? now };
}

async function saved(env: Env, row: CharacterRow, handleChanged?: CloudCharacterSaved['handleChanged']): Promise<CloudCharacterSaved> {
  const views = await liveViews(env, row.id);
  return { character: characterOf(row, views, await looksOf(env, row.id)), uploads: await pendingUploads(env, row, views), ...(handleChanged ? { handleChanged } : {}) };
}

/**
 * Create a character, or resume one that was already begun with this
 * `clientId`. This is both "save" for a signed-in wizard and "Add to account"
 * for a browser character, and repeating it never duplicates.
 *
 * An existing character with the same client id is returned as it is, never
 * overwritten: the views of two characters are never merged, because merging
 * would bypass the master lock.
 */
export async function createCharacter(env: Env, actor: CharacterActor, value: unknown): Promise<CloudCharacterSaved> {
  const owner = actor.userId, now = Date.now();
  if (!canAccessCharacter(actor, { user_id: owner, visibility: 'private' }, 'create')) throw new AccountError('Characters are created in the studio, not by an agent.', 403, 'forbidden');
  const intent = readIntent(value, now);
  mediaOrigin(env); // Nothing is created when upload links cannot be issued.
  const byClient = () => env.DB.prepare('SELECT * FROM account_characters WHERE user_id=? AND client_id=? AND deleted=0').bind(owner, intent.clientId).first<CharacterRow>();
  const existing = await byClient();
  if (existing) return saved(env, existing);

  const bytes = intent.views.reduce((total, view) => total + view.bytes, 0);
  // Two attempts: the second only when another request took the handle between the read and the insert.
  for (let attempt = 0; attempt < 2; attempt++) {
    const taken = (await env.DB.prepare('SELECT handle_key FROM account_characters WHERE user_id=? AND deleted=0').bind(owner).all<{ handle_key: string }>()).results.map(row => row.handle_key);
    // Handle already used in the account: keep both, and tell the person.
    const handle = uniqueHandle(intent.handle, taken);
    const id = crypto.randomUUID();
    const created = 'EXISTS (SELECT 1 FROM account_characters WHERE id=?)';
    await env.DB.batch([
      env.DB.prepare('INSERT OR IGNORE INTO account_storage (user_id) VALUES (?)').bind(owner),
      env.DB.prepare(`INSERT OR IGNORE INTO account_characters
          (id,user_id,client_id,client_revision,handle,handle_key,name,origin,description,description_locked_at,master_view_id,master_locked_at,real_person_consent_at,scorer,created_at,updated_at)
        SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,? FROM account_storage WHERE user_id=? AND used_bytes+reserved_bytes+?<=limit_bytes
          AND (SELECT COUNT(*) FROM account_characters WHERE user_id=? AND deleted=0)<${MAX_CHARACTERS}`)
        .bind(id, owner, intent.clientId, intent.clientRevision ?? null, handle, handleKey(handle), intent.name, intent.origin, intent.description, intent.descriptionLockedAt,
          intent.masterViewId, intent.masterLockedAt, intent.realPersonConsentAt, intent.scorer, now, now, owner, bytes, owner),
      ...intent.views.map(view => {
        const rowId = crypto.randomUUID();
        return env.DB.prepare(`INSERT INTO account_character_views (id,character_id,user_id,view_id,slot,object_key,mime_type,bytes,width,height,origin,match_cosine,added_at,created_at)
          SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,? WHERE ${created}`)
          .bind(rowId, id, owner, view.id, view.slot, `accounts/${owner}/characters/${id}/${rowId}`, view.mimeType, view.bytes, view.width, view.height, view.origin, view.slot === 'master' ? null : view.match, view.addedAt, now, id);
      }),
      ...intent.looks.map((look, position) => env.DB.prepare(`INSERT INTO account_character_looks (character_id,look_id,position,label,description,view_id) SELECT ?,?,?,?,?,? WHERE ${created}`)
        .bind(id, look.id, position, look.label, look.description, look.viewId ?? null, id)),
      // The id is new to this batch, so the row exists only if this batch made it.
      env.DB.prepare(`UPDATE account_storage SET reserved_bytes=reserved_bytes+? WHERE user_id=? AND ${created}`).bind(bytes, owner, id),
    ]);
    const row = await byClient();
    if (row) return saved(env, row, row.id === id && row.handle !== intent.handle ? { requested: intent.handle, assigned: row.handle } : undefined);
    const room = await env.DB.prepare(`SELECT (used_bytes+reserved_bytes+?<=limit_bytes) AS fits, (SELECT COUNT(*) FROM account_characters WHERE user_id=? AND deleted=0) AS count FROM account_storage WHERE user_id=?`)
      .bind(bytes, owner, owner).first<{ fits: number; count: number }>();
    if (!room?.fits) throw full();
    if (room.count >= MAX_CHARACTERS) throw new AccountError(`An account holds up to ${MAX_CHARACTERS} characters. Delete one to add another.`, 409, 'character_limit');
  }
  throw new AccountError('That handle was just taken. Try again.', 409, 'handle_taken');
}

/** The statements that retire every live view matching `where`: queue the object, release its bytes, tombstone the row. */
function retireViews(env: Env, owner: string, now: number, where: string, binds: unknown[]) {
  return [
    env.DB.prepare(`INSERT OR IGNORE INTO account_object_deletions (object_key,created_at) SELECT v.object_key,? FROM account_character_views v WHERE v.deleted=0 AND ${where}`).bind(now, ...binds),
    // Clamped at zero, like the YouTube import's release: a count that has drifted must never make a character undeletable.
    env.DB.prepare(`UPDATE account_storage SET
        used_bytes=MAX(used_bytes-COALESCE((SELECT SUM(v.bytes) FROM account_character_views v WHERE v.deleted=0 AND v.state='ready' AND ${where}),0),0),
        reserved_bytes=MAX(reserved_bytes-COALESCE((SELECT SUM(v.bytes) FROM account_character_views v WHERE v.deleted=0 AND v.state!='ready' AND ${where}),0),0)
      WHERE user_id=?`).bind(...binds, ...binds, owner),
    env.DB.prepare(`DELETE FROM account_media_tokens WHERE purpose IN ('${UPLOAD_PURPOSE}','${VIEW_PURPOSE}','${THUMBNAIL_PURPOSE}') AND resource_id IN (SELECT v.id FROM account_character_views v WHERE v.deleted=0 AND ${where})`).bind(...binds),
    env.DB.prepare(`UPDATE account_character_views AS v SET deleted=1 WHERE v.deleted=0 AND ${where}`).bind(...binds),
  ];
}
async function objectKeys(env: Env, where: string, binds: unknown[]) {
  return (await env.DB.prepare(`SELECT v.object_key FROM account_character_views v WHERE v.deleted=0 AND ${where}`).bind(...binds).all<{ object_key: string }>()).results.map(row => row.object_key);
}
/** The edit is against the revision the editor loaded. Used inside a batch whose last statement moves the revision. */
const AT_REVISION = 'EXISTS (SELECT 1 FROM account_characters c WHERE c.id=? AND c.revision=? AND c.deleted=0)';
const stale = () => new AccountError('This character changed somewhere else. Reload it before editing.', 409, 'revision_conflict');
function revisionOf(value: unknown): number {
  const revision = typeof value === 'string' && /^\d{1,9}$/.test(value) ? Number(value) : value;
  if (!Number.isSafeInteger(revision) || Number(revision) < 1) throw new AccountError('Send the revision you loaded.', 400, 'invalid_character');
  return Number(revision);
}
const changes = (result: unknown) => Number((result as { meta?: { changes?: number } } | undefined)?.meta?.changes ?? 0);

/**
 * Edit the name, handle, description (until it is locked) and looks. The master
 * image and a locked description cannot change. A stale `revision` is refused
 * and nothing is written.
 */
export async function updateCharacter(env: Env, actor: CharacterActor, id: string, value: unknown): Promise<CloudCharacter> {
  const row = await loadCharacter(env, actor, id, 'edit');
  if (!row) throw notFound();
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const edit = value as Partial<CloudCharacterEdit>;
  const revision = revisionOf(edit.revision);
  if (edit.clientRevision !== undefined && (!Number.isSafeInteger(edit.clientRevision) || edit.clientRevision < 0)) throw invalid();
  if (edit.lockDescription !== undefined && typeof edit.lockDescription !== 'boolean') throw invalid();
  const views = await liveViews(env, id);
  ruled(() => assertCharacterEdit({ description: row.description, descriptionLockedAt: row.description_locked_at, views: views.map(view => ({ id: view.view_id, slot: view.slot })) }, edit));
  if (revision !== row.revision) throw stale();
  const now = Date.now(), owner = row.user_id;
  const handle = edit.handle ?? row.handle;
  if (handleKey(handle) !== row.handle_key) {
    const clash = await env.DB.prepare('SELECT 1 FROM account_characters WHERE user_id=? AND handle_key=? AND deleted=0 AND id!=?').bind(owner, handleKey(handle), id).first();
    if (clash) throw new AccountError(`@${handle} is already another character's handle.`, 409, 'handle_taken');
  }
  const lockedAt = row.description_locked_at ?? (edit.lockDescription ? now : null);
  const statements: D1PreparedStatement[] = [];
  let orphaned: string[] = [];
  let orphanedViews: string[] = [];
  if (edit.looks) {
    const kept = JSON.stringify(edit.looks.flatMap(look => look.viewId ? [look.viewId] : []));
    // An outfit image no look points at any more would only take up quota.
    const where = `v.character_id=? AND v.slot='look' AND v.view_id NOT IN (SELECT value FROM json_each(?)) AND ${AT_REVISION}`;
    const binds = [id, kept, id, revision];
    orphaned = await objectKeys(env, where, binds);
    orphanedViews = (await env.DB.prepare(`SELECT v.view_id FROM account_character_views v WHERE v.deleted=0 AND ${where}`).bind(...binds).all<{ view_id: string }>()).results.map(view => view.view_id);
    statements.push(
      ...retireViews(env, owner, now, where, binds),
      env.DB.prepare(`DELETE FROM account_character_looks WHERE character_id=? AND ${AT_REVISION}`).bind(id, id, revision),
      ...edit.looks.map((look, position) => env.DB.prepare(`INSERT INTO account_character_looks (character_id,look_id,position,label,description,view_id) SELECT ?,?,?,?,?,? WHERE ${AT_REVISION}`)
        .bind(id, look.id, position, look.label, look.description, look.viewId ?? null, id, revision)),
    );
  }
  // Last, so every statement above saw the revision the editor loaded.
  statements.push(env.DB.prepare(`UPDATE account_characters SET name=?,handle=?,handle_key=?,description=?,description_locked_at=?,client_revision=COALESCE(?,client_revision),revision=revision+1,updated_at=?
    WHERE id=? AND revision=? AND deleted=0`)
    .bind(edit.name ?? row.name, handle, handleKey(handle), edit.description ?? row.description, lockedAt, edit.clientRevision ?? null, now, id, revision));
  let results: unknown[];
  try { results = await env.DB.batch(statements); }
  catch (error) {
    if (error instanceof Error && /UNIQUE/i.test(error.message)) throw new AccountError(`@${handle} is already another character's handle.`, 409, 'handle_taken');
    throw error;
  }
  if (!changes(results.at(-1))) throw stale();
  for (const key of orphaned) await deleteQueuedObject(env, key);
  // Their provider copies go too, as when a view is removed.
  for (const viewId of orphanedViews) await releaseCharacterMedia(env, owner, id, viewId);
  return (await getCharacter(env, actor, id))!;
}

/**
 * Add an angle or an outfit image. Its match is against the master only, and a
 * stated match below the slot's admission bar is refused. Never the master:
 * that slot is filled once, at creation.
 */
export async function addCharacterView(env: Env, actor: CharacterActor, id: string, value: unknown): Promise<CloudCharacterSaved> {
  const row = await loadCharacter(env, actor, id, 'edit');
  if (!row) throw notFound();
  const body = value as { revision?: unknown; view?: unknown } | null;
  if (!body || typeof body !== 'object') throw invalid();
  const revision = revisionOf(body.revision);
  ruled(() => assertViewShape(body.view));
  const view = body.view as Omit<CharacterView, 'blob'>;
  const live = await liveViews(env, id);
  ruled(() => assertViewJoins(view, live.map(item => ({ id: item.view_id, slot: item.slot }))));
  if (revision !== row.revision) throw stale();
  // A removed view keeps its id: an object queued for deletion must never be mistaken for a new one.
  if (await env.DB.prepare('SELECT 1 FROM account_character_views WHERE character_id=? AND view_id=?').bind(id, view.id).first()) throw new AccountError('Use a new id for this view.', 409, 'view_exists');
  mediaOrigin(env);
  const owner = row.user_id, now = Date.now(), rowId = crypto.randomUUID();
  const inserted = 'EXISTS (SELECT 1 FROM account_character_views WHERE id=?)';
  await env.DB.batch([
    env.DB.prepare('INSERT OR IGNORE INTO account_storage (user_id) VALUES (?)').bind(owner),
    env.DB.prepare(`INSERT OR IGNORE INTO account_character_views (id,character_id,user_id,view_id,slot,object_key,mime_type,bytes,width,height,origin,match_cosine,added_at,created_at)
      SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,? FROM account_storage WHERE user_id=? AND used_bytes+reserved_bytes+?<=limit_bytes AND ${AT_REVISION}`)
      .bind(rowId, id, owner, view.id, view.slot, `accounts/${owner}/characters/${id}/${rowId}`, view.mimeType, view.bytes, view.width, view.height, view.origin, view.match, view.addedAt, now, owner, view.bytes, id, revision),
    env.DB.prepare(`UPDATE account_storage SET reserved_bytes=reserved_bytes+? WHERE user_id=? AND ${inserted}`).bind(view.bytes, owner, rowId),
    env.DB.prepare(`UPDATE account_characters SET revision=revision+1,updated_at=? WHERE id=? AND revision=? AND deleted=0 AND ${inserted}`).bind(now, id, revision, rowId),
  ]);
  const current = await loadCharacter(env, actor, id, 'edit');
  if (!current) throw notFound();
  if (!await env.DB.prepare('SELECT 1 FROM account_character_views WHERE id=?').bind(rowId).first()) throw current.revision !== revision ? stale() : full();
  return saved(env, current);
}

/** Why a connected agent's angle was not added. Codes, not errors: the MCP tool words its own refusal. */
export type AgentViewRefusal =
  | { ok: false; code: 'not_found' | 'source_missing' | 'view_exists' | 'no_room' | 'changed'; message: string }
  | { ok: false; code: CharacterRuleCode; message: string };
export type AgentViewOutcome = { ok: true; character: CloudCharacter; viewId: string } | AgentViewRefusal;

/** The rules' verdict without an AccountError: an agent's refusal is a tool refusal, worded by the tool. */
function viewRuleProblem(view: Omit<CharacterView, 'blob'>, live: readonly CharacterViewRow[]): AgentViewRefusal | null {
  try {
    assertViewShape(view);
    assertViewJoins(view, live.map(item => ({ id: item.view_id, slot: item.slot })));
    return null;
  } catch (error) {
    if (error instanceof CharacterRuleError) return { ok: false, code: error.code, message: error.message };
    throw error;
  }
}

/**
 * A connected agent adds one angle (spec, "Can agents create or change
 * characters?"): an image already in the account's library, copied into the
 * character as a ready view. Only through `canAccessCharacter`'s `add-view`,
 * which an agent has only while its person allows changing characters.
 *
 * The caller has measured `match` against the master (the scorer container);
 * `assertViewJoins` still refuses a stated match under the slot's bar, a
 * generated or promoted view with no match, a filled slot and the master slot,
 * exactly as it does for the studio. The bytes are written first, under a key
 * no row points at yet, and the row is inserted only at the revision that was
 * read, with room in the library: a lost race or a full library deletes the
 * copy and changes nothing.
 */
export async function addAgentView(
  env: Env,
  actor: CharacterActor,
  characterId: string,
  input: { viewId: string; slot: ViewSlot; origin: 'ai-fill' | 'result-frame'; match: number; source: { objectKey: string; bytes: number } },
): Promise<AgentViewOutcome> {
  const row = await loadCharacter(env, actor, characterId, 'add-view');
  if (!row) return { ok: false, code: 'not_found', message: 'No character with that id on this account.' };
  const live = await liveViews(env, row.id);
  if (input.source.bytes > MAX_VIEW_BYTES) return { ok: false, code: 'invalid_view', message: 'Use a PNG, JPEG or WebP image up to 20 MB for each view.' };
  const object = await env.ASSETS?.get(input.source.objectKey);
  if (!object) return { ok: false, code: 'source_missing', message: 'That library file is no longer available.' };
  const bytes = new Uint8Array(await new Response(object.body).arrayBuffer());
  const size = imageSize(bytes);
  const now = Date.now();
  const view = {
    id: input.viewId, slot: input.slot, origin: input.origin, match: input.match, addedAt: now,
    mimeType: size?.mimeType ?? 'application/octet-stream', bytes: bytes.byteLength, width: size?.width ?? 0, height: size?.height ?? 0,
  };
  const problem = viewRuleProblem(view, live);
  if (problem) return problem;
  // A removed view keeps its id, so an image the person took off the character cannot be put back by an agent.
  if (await env.DB.prepare('SELECT 1 FROM account_character_views WHERE character_id=? AND view_id=?').bind(row.id, view.id).first()) {
    return { ok: false, code: 'view_exists', message: 'This image was already added to this character once. The person removed it or it is still there.' };
  }
  const owner = row.user_id, rowId = crypto.randomUUID(), key = `accounts/${owner}/characters/${row.id}/${rowId}`;
  await writeOutput(env, key, bytes, view.mimeType, MAX_VIEW_BYTES, 'input');
  const inserted = 'EXISTS (SELECT 1 FROM account_character_views WHERE id=?)';
  await env.DB.batch([
    env.DB.prepare('INSERT OR IGNORE INTO account_storage (user_id) VALUES (?)').bind(owner),
    // Ready at once, so the bytes count as used rather than reserved. No other view may hold the slot.
    env.DB.prepare(`INSERT OR IGNORE INTO account_character_views (id,character_id,user_id,view_id,slot,object_key,mime_type,bytes,width,height,origin,match_cosine,state,added_at,created_at)
      SELECT ?,?,?,?,?,?,?,?,?,?,?,?,'ready',?,? FROM account_storage WHERE user_id=? AND used_bytes+reserved_bytes+?<=limit_bytes AND ${AT_REVISION}
        AND NOT EXISTS (SELECT 1 FROM account_character_views WHERE character_id=? AND slot=? AND deleted=0)`)
      .bind(rowId, row.id, owner, view.id, view.slot, key, view.mimeType, view.bytes, view.width, view.height, view.origin, view.match, now, now, owner, view.bytes, row.id, row.revision, row.id, view.slot),
    env.DB.prepare(`UPDATE account_storage SET used_bytes=used_bytes+? WHERE user_id=? AND ${inserted}`).bind(view.bytes, owner, rowId),
    env.DB.prepare(`UPDATE account_characters SET revision=revision+1,updated_at=? WHERE id=? AND revision=? AND deleted=0 AND ${inserted}`).bind(now, row.id, row.revision, rowId),
  ]);
  if (!await env.DB.prepare('SELECT 1 FROM account_character_views WHERE id=?').bind(rowId).first()) {
    await env.ASSETS?.delete(key).catch(() => {});
    const current = await loadCharacter(env, actor, row.id, 'add-view');
    if (!current) return { ok: false, code: 'not_found', message: 'No character with that id on this account.' };
    return current.revision !== row.revision
      ? { ok: false, code: 'changed', message: 'The character changed while the angle was being added. Read it again and retry.' }
      : { ok: false, code: 'no_room', message: 'The library is full. The person needs to free some storage before an angle can be added.' };
  }
  return { ok: true, character: (await getCharacter(env, actor, row.id))!, viewId: view.id };
}

/**
 * Whether a view with this id was ever added to the character: `live`,
 * `removed` (it was, and the person took it off), `none`, or `gone` when the
 * character itself is not available to this actor (deleted, or never theirs).
 * For reporting what became of an agent's angle; it reads, never changes.
 */
export async function characterViewState(env: Env, actor: CharacterActor, characterId: string, viewId: string): Promise<'live' | 'removed' | 'none' | 'gone'> {
  const row = await loadCharacter(env, actor, characterId, 'read');
  if (!row) return 'gone';
  const view = await env.DB.prepare('SELECT deleted FROM account_character_views WHERE character_id=? AND view_id=?').bind(row.id, viewId).first<{ deleted: number }>();
  return !view ? 'none' : view.deleted ? 'removed' : 'live';
}

/** Remove an angle or an outfit image. The master image cannot be removed. */
export async function removeCharacterView(env: Env, actor: CharacterActor, id: string, viewId: string, revisionValue: unknown): Promise<CloudCharacter> {
  const row = await loadCharacter(env, actor, id, 'edit');
  if (!row) throw notFound();
  const revision = revisionOf(revisionValue);
  const view = (await liveViews(env, id)).find(item => item.view_id === viewId);
  if (!view) throw new AccountError('That view is not available.', 404, 'view_not_found');
  if (view.slot === 'master' || view.view_id === row.master_view_id) throw new AccountError('The master image is locked. A different face is a different character.', 409, 'master_locked');
  if (revision !== row.revision) throw stale();
  const now = Date.now();
  const where = `v.id=? AND ${AT_REVISION}`, binds = [view.id, id, revision];
  const results = await env.DB.batch([
    ...retireViews(env, row.user_id, now, where, binds),
    env.DB.prepare(`UPDATE account_character_looks SET view_id=NULL WHERE character_id=? AND view_id=? AND ${AT_REVISION}`).bind(id, viewId, id, revision),
    env.DB.prepare('UPDATE account_characters SET revision=revision+1,updated_at=? WHERE id=? AND revision=? AND deleted=0').bind(now, id, revision),
  ]);
  if (!changes(results.at(-1))) throw stale();
  await deleteQueuedObject(env, view.object_key);
  await releaseCharacterMedia(env, row.user_id, id, viewId);
  return (await getCharacter(env, actor, id))!;
}

async function retireCharacter(env: Env, id: string, owner: string, now: number) {
  const where = 'v.character_id=?', binds = [id];
  const keys = await objectKeys(env, where, binds);
  await env.DB.batch([
    ...retireViews(env, owner, now, where, binds),
    env.DB.prepare('UPDATE account_characters SET deleted=1,revision=revision+1,updated_at=? WHERE id=? AND deleted=0').bind(now, id),
  ]);
  // Reads are already refused. The durable queue retries any object this misses.
  for (const key of keys) await deleteQueuedObject(env, key);
  await releaseCharacterMedia(env, owner, id);
}

/**
 * Soft-delete a character and queue its images for deletion. Saved results keep
 * the name they were made with, and their match scores remain.
 */
export async function deleteCharacter(env: Env, actor: CharacterActor, id: string): Promise<void> {
  const row = await loadCharacter(env, actor, id, 'delete');
  if (!row) throw notFound();
  await retireCharacter(env, row.id, row.user_id, Date.now());
}

/**
 * Scheduled: an upload that never finished gives its reserved bytes back after
 * a day. A character whose master never arrived was never a character, so it
 * goes entirely; an unfinished angle or outfit image goes alone.
 */
export async function cleanupCharacters(env: Env, now = Date.now()) {
  const overdue = (await env.DB.prepare(`SELECT v.*, c.master_view_id FROM account_character_views v JOIN account_characters c ON c.id=v.character_id
    WHERE v.deleted=0 AND v.state!='ready' AND v.created_at<=? ORDER BY v.created_at LIMIT 100`).bind(now - PENDING_VIEW_TTL_MS).all<CharacterViewRow & { master_view_id: string }>()).results;
  const gone = new Set<string>();
  for (const view of overdue) {
    if (gone.has(view.character_id)) continue;
    if (view.view_id === view.master_view_id) { gone.add(view.character_id); await retireCharacter(env, view.character_id, view.user_id, now); continue; }
    await env.DB.batch([
      ...retireViews(env, view.user_id, now, 'v.id=?', [view.id]),
      env.DB.prepare('UPDATE account_character_looks SET view_id=NULL WHERE character_id=? AND view_id=?').bind(view.character_id, view.view_id),
      env.DB.prepare('UPDATE account_characters SET revision=revision+1,updated_at=? WHERE id=? AND deleted=0').bind(now, view.character_id),
    ]);
    await deleteQueuedObject(env, view.object_key);
  }
}

// ---------------------------------------------------------------------------
// Provider media cache (spec: "Provider cache"; lib/characters/provider-media.ts)
//
// A view uploaded to a provider's media store once is sent by id afterwards.
// Rows are per view, per Connection (id plus revision, so a replaced key never
// reuses an old id) and per content hash (so an id only ever stands for the
// bytes it was made from). Reading and writing them is referencing the
// character, so an agent's job may do both; nothing here changes the character.

export interface CharacterMediaKey {
  provider: 'runware';
  connectionId: string;
  connectionRevision: number;
  contentHash: string;
}

const HASH = /^[0-9a-f]{64}$/;

/** The cached id for these bytes of this view on this Connection, or null. */
export async function findCharacterMedia(env: Env, actor: CharacterActor, characterId: string, viewId: string, key: CharacterMediaKey): Promise<string | null> {
  if (!HASH.test(key.contentHash)) return null;
  const row = await loadCharacter(env, actor, characterId, 'reference');
  if (!row) return null;
  const hit = await env.DB.prepare(`SELECT m.remote_id FROM account_character_media m
    JOIN account_character_views v ON v.character_id=m.character_id AND v.view_id=m.view_id AND v.deleted=0
    WHERE m.character_id=? AND m.view_id=? AND m.provider=? AND m.connection_id=? AND m.connection_revision=? AND m.content_hash=?`)
    .bind(row.id, viewId, key.provider, key.connectionId, key.connectionRevision, key.contentHash).first<{ remote_id: string }>();
  return hit?.remote_id ?? null;
}

/**
 * Remember an uploaded copy. Written only while the view is live, in the same
 * statement, so a view removed meanwhile never gains a row its removal missed.
 * An existing row for the same bytes wins; the caller's copy is then the extra.
 */
export async function recordCharacterMedia(env: Env, actor: CharacterActor, characterId: string, viewId: string, key: CharacterMediaKey, remoteId: string): Promise<boolean> {
  if (!HASH.test(key.contentHash) || !remoteId || remoteId.length > 128) return false;
  const row = await loadCharacter(env, actor, characterId, 'reference');
  if (!row) return false;
  const result = await env.DB.prepare(`INSERT INTO account_character_media (id,user_id,character_id,view_id,provider,connection_id,connection_revision,content_hash,kind,remote_id,created_at)
    SELECT ?,?,?,?,?,?,?,?,'media-uuid',?,? WHERE EXISTS (SELECT 1 FROM account_character_views WHERE character_id=? AND view_id=? AND deleted=0 AND state='ready')
    ON CONFLICT(character_id,view_id,provider,connection_id,connection_revision,content_hash) DO NOTHING`)
    .bind(crypto.randomUUID(), row.user_id, row.id, viewId, key.provider, key.connectionId, key.connectionRevision, key.contentHash, remoteId, Date.now(), row.id, viewId).run();
  return changes(result) > 0;
}

/**
 * Drop cached ids a provider refused, and delete those copies best effort: the
 * provider rarely says which id failed, so some of these may still exist.
 */
export async function forgetCharacterMedia(env: Env, actor: CharacterActor, remoteIds: readonly string[]): Promise<number> {
  const gone: MediaRow[] = [];
  for (const remoteId of new Set(remoteIds)) {
    const rows = (await env.DB.prepare('SELECT id,character_id,provider,connection_id,connection_revision,remote_id FROM account_character_media WHERE user_id=? AND remote_id=?').bind(actor.userId, remoteId).all<MediaRow & { character_id: string }>()).results;
    for (const entry of rows) {
      if (!await loadCharacter(env, actor, entry.character_id, 'reference')) continue;
      if (changes(await env.DB.prepare('DELETE FROM account_character_media WHERE id=?').bind(entry.id).run())) gone.push(entry);
    }
  }
  await deleteProviderCopies(env, actor.userId, gone);
  return gone.length;
}

interface MediaRow { id: string; provider: string; connection_id: string; connection_revision: number; remote_id: string }

/**
 * A view or a character is gone: forget its cached ids and delete the provider
 * copies, best effort, with the Connection that made them. A copy made under a
 * key that has since been replaced or removed cannot be reached, and is only
 * forgotten. Runware's page states no expiry for stored media.
 */
async function releaseCharacterMedia(env: Env, owner: string, characterId: string, viewId?: string) {
  const rows = (await env.DB.prepare(`SELECT id,provider,connection_id,connection_revision,remote_id FROM account_character_media WHERE user_id=? AND character_id=?${viewId === undefined ? '' : ' AND view_id=?'}`)
    .bind(...(viewId === undefined ? [owner, characterId] : [owner, characterId, viewId])).all<MediaRow>()).results;
  if (!rows.length) return;
  await env.DB.batch(rows.map(entry => env.DB.prepare('DELETE FROM account_character_media WHERE id=?').bind(entry.id)));
  await deleteProviderCopies(env, owner, rows);
}

/** Delete provider copies with the Connection that made them, while it is still that key. Never throws. */
async function deleteProviderCopies(env: Env, owner: string, rows: readonly MediaRow[]) {
  if (!rows.length) return;
  const connections = await listConnections(env, owner).catch(() => []) as { id: string; provider: string; revision: number }[];
  const keys = new Map<string, string | null>();
  for (const entry of rows) {
    if (entry.provider !== 'runware') continue;
    const live = connections.find(connection => connection.id === entry.connection_id && connection.provider === entry.provider && connection.revision === entry.connection_revision);
    if (!live) continue;
    const scope = `${live.id}@${live.revision}`;
    if (!keys.has(scope)) keys.set(scope, await resolveConnection(env, owner, live.id, live.revision).then(found => found.secret.apiKey, () => null));
    const apiKey = keys.get(scope);
    if (apiKey) await runwareDeleteMedia(apiKey, entry.remote_id).catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// Bytes, over a scoped link

type LinkedView = CharacterViewRow & { owner_id: string; visibility: string };

/** PUT a view's bytes, or GET them back, through a short-lived link minted above. */
export async function publicCharacterMedia(request: Request, env: Env): Promise<Response | null> {
  const path = new URL(request.url).pathname;
  if (!path.startsWith('/character-media/')) return null;
  const respond = (response: Response) => mediaCors(response, env);
  if (request.method === 'OPTIONS') return respond(new Response(null, { status: 204 }));
  const expired = () => respond(json({ error: 'File access expired or is invalid.' }, 404));
  const match = path.match(/^\/character-media\/([A-Za-z0-9_-]{43})$/);
  if (!match) return expired();
  const tokenHash = await hash(match[1]);
  const token = await env.DB.prepare(`SELECT user_id,resource_id,purpose FROM account_media_tokens WHERE token_hash=? AND purpose IN ('${UPLOAD_PURPOSE}','${VIEW_PURPOSE}','${THUMBNAIL_PURPOSE}') AND expires_at>?`)
    .bind(tokenHash, Date.now()).first<{ user_id: string; resource_id: string; purpose: string }>();
  if (!token) return expired();
  const view = await env.DB.prepare(`SELECT v.*, c.user_id AS owner_id, c.visibility FROM account_character_views v JOIN account_characters c ON c.id=v.character_id
    WHERE v.id=? AND v.deleted=0 AND c.deleted=0`).bind(token.resource_id).first<LinkedView>();
  // The link was minted after a check, and is checked again here: a character
  // deleted, or an access rule changed, since then must stop the link too.
  const uploading = token.purpose === UPLOAD_PURPOSE;
  if (!view || !canAccessCharacter({ userId: token.user_id, via: 'session' }, { user_id: view.owner_id, visibility: view.visibility }, uploading ? 'edit' : 'read')) return expired();

  if (!uploading) {
    if (!['GET', 'HEAD'].includes(request.method)) return respond(json({ error: 'Method not allowed.' }, 405));
    if (view.state !== 'ready') return expired();
    if (token.purpose === THUMBNAIL_PURPOSE) return respond(await serveThumbnail(request, env, view));
    return respond(await serveObject(request, env, view.object_key, view.mime_type, view.bytes));
  }

  if (request.method !== 'PUT') return respond(json({ error: 'Method not allowed.' }, 405));
  if (request.headers.get('origin') !== env.APP_ORIGIN) return respond(json({ error: 'Request origin is not allowed.', code: 'origin' }, 403));
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== view.mime_type || !request.body) return respond(json({ error: 'Upload type does not match.', code: 'upload_type' }, 400));
  const declared = request.headers.get('content-length');
  if (declared !== null && Number(declared) !== view.bytes) return respond(json({ error: 'Uploaded size does not match.', code: 'upload_size' }, 400));
  if (view.state === 'ready') return respond(json({ viewId: view.view_id, state: 'ready' }));
  const now = Date.now();
  const claim = await env.DB.prepare("UPDATE account_character_views SET state='uploading',claimed_at=? WHERE id=? AND deleted=0 AND (state='pending' OR (state='uploading' AND COALESCE(claimed_at,0)<?))")
    .bind(now, view.id, now - STALE_CLAIM_MS).run();
  const existing = await env.ASSETS?.head(view.object_key);
  if (!claim.meta.changes && !existing) return respond(json({ error: 'This upload is already in progress.', code: 'upload_in_progress' }, 409));
  let stored = false;
  try {
    const object = existing || await writeOutput(env, view.object_key, request.body, view.mime_type, view.bytes, 'input');
    if (object.size !== view.bytes) throw new AccountError('Uploaded size does not match.', 400, 'upload_size');
    stored = true;
    // Reserved bytes become used bytes in the same step that makes the view readable.
    await env.DB.batch([
      env.DB.prepare("UPDATE account_storage SET used_bytes=used_bytes+?,reserved_bytes=MAX(reserved_bytes-?,0) WHERE user_id=? AND EXISTS (SELECT 1 FROM account_character_views WHERE id=? AND state='uploading' AND deleted=0)")
        .bind(view.bytes, view.bytes, view.user_id, view.id),
      env.DB.prepare("UPDATE account_character_views SET state='ready',claimed_at=NULL WHERE id=? AND state='uploading' AND deleted=0").bind(view.id),
      env.DB.prepare('DELETE FROM account_media_tokens WHERE token_hash=?').bind(tokenHash),
    ]);
    const after = await env.DB.prepare('SELECT state,deleted FROM account_character_views WHERE id=?').bind(view.id).first<{ state: string; deleted: number }>();
    if (after?.state === 'ready' && !after.deleted) return respond(json({ viewId: view.view_id, state: 'ready' }));
    // Removed while the bytes were in flight. The removal queued this key before
    // the object existed, so queue it again now that it does.
    await env.DB.prepare('INSERT OR IGNORE INTO account_object_deletions (object_key,created_at) VALUES (?,?)').bind(view.object_key, Date.now()).run();
    await deleteQueuedObject(env, view.object_key);
    return respond(json({ error: 'This view was removed while it was uploading.', code: 'view_removed' }, 409));
  } catch (error) {
    // Once the object is complete it is kept: repeating the request finishes without a second upload.
    if (!stored) {
      await env.ASSETS?.delete(view.object_key).catch(() => {});
      await env.DB.prepare("UPDATE account_character_views SET state='pending',claimed_at=NULL WHERE id=? AND state='uploading'").bind(view.id).run().catch(() => {});
    }
    // writeOutput words its limits for generated results. Here the only limit is the size this view declared.
    if (error instanceof AccountError) return respond(json({ error: 'Uploaded size does not match.', code: 'upload_size' }, 400));
    return respond(json({ error: 'Upload was interrupted. Save the character again to resume.', code: 'upload_interrupted' }, 400));
  }
}

// ---------------------------------------------------------------------------
// Account routes

/**
 * /api/account/characters
 *   GET                          list
 *   POST                         create, or resume by clientId ("Add to account")
 * /api/account/characters/:id
 *   GET                          one character
 *   POST                         edit (carries `revision`)
 *   DELETE                       delete
 * /api/account/characters/:id/views
 *   POST                         add an angle or outfit image (carries `revision`)
 * /api/account/characters/:id/views/:viewId
 *   DELETE ?revision=            remove it
 * /api/account/characters/:id/views/:viewId/access
 *   POST                         short-lived link to the bytes
 *
 * Edits are POST, not PATCH, because the same-origin gateway forwards a body
 * for POST only.
 */
export async function characterRoutes(request: Request, env: Env): Promise<Response | null> {
  const url = new URL(request.url), path = url.pathname;
  if (!/^\/api\/account\/characters(\/|$)/.test(path)) return null;
  const account = await currentAccount(request, env);
  if (!account) return json({ error: 'Sign in to keep characters in your account.' }, 401);
  const actor: CharacterActor = { userId: account.id, via: 'session' };
  const body = async () => {
    const text = await request.text();
    if (text.length > MAX_CHARACTER_BODY) throw new AccountError('Request is too large.', 413, 'too_large');
    return JSON.parse(text || '{}') as unknown;
  };
  const match = path.match(/^\/api\/account\/characters\/([a-f0-9-]{36})(?:\/views(?:\/([A-Za-z0-9_-]{1,64})(\/access)?)?)?$/);
  const views = /\/views(\/|$)/.test(path);
  try {
    if (path === '/api/account/characters') {
      if (request.method === 'GET') return json({ accountId: account.id, characters: await listCharacters(env, actor) });
      if (request.method === 'POST') return json(await createCharacter(env, actor, await body()), 201);
    }
    if (match) {
      const [, id, viewId, access] = match;
      if (!views) {
        if (request.method === 'GET') {
          const character = await getCharacter(env, actor, id);
          if (!character) throw notFound();
          return json({ character });
        }
        if (request.method === 'POST') return json({ character: await updateCharacter(env, actor, id, await body()) });
        if (request.method === 'DELETE') { await deleteCharacter(env, actor, id); return json({ ok: true }); }
      } else if (!viewId) {
        if (request.method === 'POST') return json(await addCharacterView(env, actor, id, await body()), 201);
      } else if (access) {
        if (request.method === 'POST') return json(await characterViewAccess(env, actor, id, viewId));
      } else if (request.method === 'DELETE') {
        return json({ character: await removeCharacterView(env, actor, id, viewId, url.searchParams.get('revision')) });
      }
    }
    return json({ error: 'Not found.' }, 404);
  } catch (error) {
    if (error instanceof AccountError) {
      // A refused stale write comes back with the current character, so the editor can reload from the answer.
      const character = error.code === 'revision_conflict' && match ? await getCharacter(env, actor, match[1]) : null;
      return json({ error: error.message, code: error.code, ...(character ? { character } : {}) }, error.status);
    }
    if (error instanceof SyntaxError) return json({ error: 'Invalid request.' }, 400);
    throw error;
  }
}
