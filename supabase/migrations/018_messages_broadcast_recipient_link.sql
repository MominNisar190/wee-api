-- ============================================================
-- Migration 018: Link inbox messages to broadcast recipients
--
-- Problem:
--   campaign-worker writes an inbox copy of every broadcast message with
--   status='sending' and no message_id (the Meta send hasn't happened
--   yet). Nothing linked that row back to its broadcast_recipients row,
--   so the send worker could not update it, and webhook status events
--   (which look rows up by message_id) could never find it. The inbox
--   copy stayed 'sending' forever.
--
-- Fix:
--   Add messages.broadcast_recipient_id. The send worker sets
--   message_id + status on the linked row when the recipient reaches a
--   terminal state; webhook delivered/read events then match by
--   message_id as for any other outbound message.
--
--   The UNIQUE index (NULLs are distinct in Postgres, so ordinary
--   messages with NULL are unaffected) makes the campaign-worker inbox
--   insert idempotent: a retried campaign job upserts with
--   ignoreDuplicates instead of creating a second inbox row.
--
-- Idempotent — safe to run multiple times.
-- ============================================================

ALTER TABLE messages
  ADD COLUMN IF NOT EXISTS broadcast_recipient_id UUID
    REFERENCES broadcast_recipients(id) ON DELETE SET NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_broadcast_recipient_id
  ON messages (broadcast_recipient_id);
