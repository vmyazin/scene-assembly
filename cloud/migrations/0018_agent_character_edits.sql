-- The "Allow changing characters" agent switch: docs/codex/specs/2026-12-08-character-library-design.md, "Can agents create or change characters?".
-- Off for every agent connected so far and for every new one unless the person turns it on. It lets an agent add an angle to a character (add_character_view, fill_character_angle); nothing else.
-- Additive, so it is safe to apply before the Worker that writes it deploys. That Worker writes the column on every new agent, so this must be applied first.
ALTER TABLE account_agents ADD COLUMN allow_character_edits INTEGER NOT NULL DEFAULT 0;
