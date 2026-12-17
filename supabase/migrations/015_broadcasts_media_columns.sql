-- ============================================================
-- Migration 015: Broadcast media header columns + missing indexes
--
-- Fixes:
--   1. Adds header_media_url and header_media_type columns that the
--      broadcast start API and use-broadcast-sending hook reference
--      but were never in a migration. Added manually in production;
--      this migration makes fresh deployments consistent.
--
--   2. Adds 'queued' and 'paused' and 'archived' to the broadcasts
--      status CHECK so the application code (which uses these values)
--      does not conflict with the DB constraint.
--
--   3. Adds missing performance indexes:
--      - broadcasts(status)         — campaign worker query
--      - broadcasts(user_id)        — RLS + list queries
--      - broadcasts(created_at)     — dashboard range queries
--      - broadcast_recipients(contact_id)  — reply flagging
--      - messages(created_at)       — dashboard/metrics queries
--      - conversations(created_at)  — dashboard/metrics queries
--      - contacts(created_at)       — dashboard/metrics queries
--
--   4. Adds contact_name and contact_phone snapshot columns to
--      broadcast_recipients so recipient history survives contact
--      deletion (aligns with migration 004 semantics for deals).
--
-- Idempotent — safe to run multiple times.
-- ============================================================

-- ── 1. Header media columns ───────────────────────────────────────────────
ALTER TABLE broadcasts
  ADD COLUMN IF NOT EXISTS header_media_url  TEXT,
  ADD COLUMN IF NOT EXISTS header_media_type TEXT
    CHECK (header_media_type IN ('image', 'video', 'document'));

-- ── 2. Widen the status CHECK to include all values used in code ──────────
-- PostgreSQL has no ADD VALUE IF NOT EXISTS for CHECK constraints, so we
-- drop the old constraint and recreate with the full set. Idempotent because
-- both DROP and ADD use IF EXISTS / IF NOT EXISTS equivalents via DO block.
DO $$
BEGIN
  -- Drop the old check constraint if it still has the narrow set
  ALTER TABLE broadcasts DROP CONSTRAINT IF EXISTS broadcasts_status_check;
  ALTER TABLE broadcasts ADD CONSTRAINT broadcasts_status_check
    CHECK (status IN ('draft','queued','scheduled','sending','paused','sent','failed','archived'));
EXCEPTION
  WHEN others THEN
    NULL; -- already widened or no constraint — safe to continue
END;
$$;

-- ── 3. Performance indexes ────────────────────────────────────────────────
CREATE INDEX IF NOT EXISTS idx_broadcasts_status
  ON broadcasts (status);

CREATE INDEX IF NOT EXISTS idx_broadcasts_user_id
  ON broadcasts (user_id);

CREATE INDEX IF NOT EXISTS idx_broadcasts_created_at
  ON broadcasts (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_broadcast_recipients_contact
  ON broadcast_recipients (contact_id);

CREATE INDEX IF NOT EXISTS idx_messages_created_at
  ON messages (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_conversations_created_at
  ON conversations (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_contacts_created_at
  ON contacts (created_at DESC);

-- ── 4. Contact snapshot columns on broadcast_recipients ──────────────────
ALTER TABLE broadcast_recipients
  ADD COLUMN IF NOT EXISTS contact_name  TEXT,
  ADD COLUMN IF NOT EXISTS contact_phone TEXT;
