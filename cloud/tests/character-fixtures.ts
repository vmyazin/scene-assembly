// cloud/tests/character-fixtures.ts
/**
 * Account characters as the Worker stores them, for the MCP character tests.
 * Synthetic bytes only: each view's bytes name the view, so a staged copy can
 * be traced back to it.
 */
import type { DatabaseSync } from 'node:sqlite';
import { handleKey } from '../../lib/characters/handle';
import type { Character } from '../../lib/characters/types';
import { OWNER } from './agent-fixtures';

/** Distinct bytes per view, so a staged copy can be traced back to the view it came from. */
export function viewBytes(characterId: string, viewId: string, length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  const label = new TextEncoder().encode(`${characterId}/${viewId}`);
  bytes.set(label.subarray(0, length));
  return bytes;
}

/** An account character as the Worker stores it, every view uploaded. */
export function seedCharacter(db: DatabaseSync, objects: Map<string, { bytes: Uint8Array; contentType: string }>, character: Character, owner = OWNER) {
  db.prepare(`INSERT INTO account_characters (id,user_id,visibility,client_id,client_revision,handle,handle_key,name,origin,description,description_locked_at,master_view_id,master_locked_at,real_person_consent_at,voice_consent_at,scorer,revision,deleted,created_at,updated_at)
    VALUES (?,?,'private',?,1,?,?,?,?,?,?,?,?,NULL,NULL,NULL,1,0,?,?)`)
    .run(character.id, owner, `client-${character.id}`, character.handle, handleKey(character.handle), character.name, character.origin, character.description,
      character.descriptionLockedAt, character.masterViewId, character.masterLockedAt, character.createdAt, character.updatedAt);
  for (const item of character.views) {
    const key = `accounts/${owner}/characters/${character.id}/${item.id}`;
    db.prepare(`INSERT INTO account_character_views (id,character_id,user_id,view_id,slot,object_key,mime_type,bytes,width,height,origin,match_cosine,state,deleted,added_at,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'ready',0,?,?)`)
      .run(`${character.id}:${item.id}`, character.id, owner, item.id, item.slot, key, item.mimeType, item.bytes, item.width, item.height, item.origin, item.match, item.addedAt, item.addedAt);
    objects.set(key, { bytes: viewBytes(character.id, item.id, item.bytes), contentType: item.mimeType });
  }
  character.looks.forEach((look, position) => {
    db.prepare('INSERT INTO account_character_looks (character_id,look_id,position,label,description,view_id) VALUES (?,?,?,?,?,?)')
      .run(character.id, look.id, position, look.label, look.description, look.viewId ?? null);
  });
}

