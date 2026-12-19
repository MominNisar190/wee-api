-- ============================================================
-- Migration 019: Campaign cancellation
--
-- Adds 'cancelled' to the allowed status values of broadcasts and
-- broadcast_recipients.
--
--   broadcasts.status            → 'cancelled' when the owner stops a
--                                  queued / scheduled / sending campaign.
--   broadcast_recipients.status  → 'cancelled' for every recipient that
--                                  was still 'pending' at that moment.
--
-- The aggregate trigger (migration 005) maps unknown statuses to no
-- counter, so pending → cancelled changes no sent/failed counts.
--
-- Constraint names differ between installs (001 used inline CHECKs,
-- 015 recreated the broadcasts one), so every CHECK constraint on the
-- status column is dropped by lookup and recreated with a known name.
--
-- Idempotent — safe to run multiple times.
-- ============================================================

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT c.conrelid::regclass AS tbl, c.conname
    FROM pg_constraint c
    WHERE c.contype = 'c'
      AND c.conrelid IN ('public.broadcasts'::regclass, 'public.broadcast_recipients'::regclass)
      AND pg_get_constraintdef(c.oid) ILIKE '%status%'
  LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', r.tbl, r.conname);
  END LOOP;
END;
$$;

ALTER TABLE broadcasts ADD CONSTRAINT broadcasts_status_check
  CHECK (status IN (
    'draft','queued','scheduled','sending','paused',
    'sent','failed','archived','cancelled'
  ));

ALTER TABLE broadcast_recipients ADD CONSTRAINT broadcast_recipients_status_check
  CHECK (status IN (
    'pending','sent','delivered','read','replied','failed','cancelled'
  ));

-- Scheduled broadcasts are looked up by time in the list/detail views.
CREATE INDEX IF NOT EXISTS idx_broadcasts_scheduled_at
  ON broadcasts (scheduled_at)
  WHERE scheduled_at IS NOT NULL;
