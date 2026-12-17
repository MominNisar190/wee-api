-- ============================================================
-- FIX: Inbox realtime + constraint issues
-- Run this in Supabase SQL Editor (Dashboard → SQL Editor → New query → Run)
-- Safe to run multiple times (idempotent).
-- ============================================================

-- ============================================================
-- 1. REPLICA IDENTITY FULL on realtime tables
--
-- Without this, Supabase Realtime UPDATE events deliver an empty
-- `old` payload. Consequences:
--   - Message status ticks (delivered / read) never reach the UI.
--   - unread_count changes don't propagate live.
--   - Reaction updates silently no-op in the MessageThread.
-- ============================================================
ALTER TABLE messages            REPLICA IDENTITY FULL;
ALTER TABLE conversations       REPLICA IDENTITY FULL;
ALTER TABLE message_reactions   REPLICA IDENTITY FULL;

-- ============================================================
-- 2. Widen messages.content_type CHECK to include 'interactive'
--
-- Migration 010 added 'interactive' for button/list tap messages.
-- If the consolidated 000 schema was run after 010, the constraint
-- may have been reverted to the old list, causing every inbound
-- interactive reply to fail with a CHECK violation and be silently
-- dropped by the webhook.
-- ============================================================
ALTER TABLE messages
  DROP CONSTRAINT IF EXISTS messages_content_type_check;

ALTER TABLE messages
  ADD CONSTRAINT messages_content_type_check
  CHECK (content_type IN (
    'text', 'image', 'document', 'audio', 'video',
    'location', 'template', 'interactive'
  ));

-- ============================================================
-- 3. Widen flow_runs.status CHECK to include all 6 statuses
--
-- The consolidated 000 schema may have the old 3-value CHECK
-- (running/completed/failed). Migration 010 defines the full set.
-- The send route writes 'paused_by_agent' — if the constraint is
-- narrow, that UPDATE silently fails (no error in send, but the
-- flow run stays 'active' forever).
-- ============================================================
ALTER TABLE flow_runs
  DROP CONSTRAINT IF EXISTS flow_runs_status_check;

ALTER TABLE flow_runs
  ADD CONSTRAINT flow_runs_status_check
  CHECK (status IN (
    'active',
    'completed',
    'handed_off',
    'timed_out',
    'paused_by_agent',
    'failed'
  ));

-- ============================================================
-- 4. Ensure increment_conversation_unread RPC exists
--
-- The webhook calls this RPC. If it was never created (the 000
-- script was skipped or the ATOMIC HELPERS section wasn't reached),
-- unread_count stays at 0 forever and no badges appear.
-- ============================================================
CREATE OR REPLACE FUNCTION increment_conversation_unread(p_conversation_id UUID)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
AS $$
  UPDATE conversations
  SET unread_count = unread_count + 1,
      updated_at   = NOW()
  WHERE id = p_conversation_id;
$$;

-- ============================================================
-- 5. Ensure all realtime publications are registered
-- ============================================================
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND tablename = 'messages'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE messages;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND tablename = 'conversations'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE conversations;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND tablename = 'message_reactions'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE message_reactions;
  END IF;
END $$;

-- Notify PostgREST to reload schema cache
NOTIFY pgrst, 'reload schema';
