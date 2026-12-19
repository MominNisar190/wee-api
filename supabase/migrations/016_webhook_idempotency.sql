-- ============================================================
-- Migration 016: Webhook idempotency
--
-- Problem:
--   Meta guarantees at-least-once webhook delivery. Network retries
--   cause the same inbound message event (same wamid / message.id)
--   to be delivered more than once. Without a uniqueness constraint,
--   the webhook handler inserts duplicate rows — producing duplicate
--   unread counts, duplicate automation dispatches, and duplicate
--   inbox messages.
--
-- Fix:
--   Add a UNIQUE index on messages(message_id) WHERE message_id IS NOT NULL.
--   The partial index (WHERE NOT NULL) only covers inbound/outbound
--   messages that have a Meta message ID; manually-inserted rows
--   (which have message_id = NULL) are unaffected.
--
--   The webhook handler checks for an existing row with the same
--   message_id BEFORE inserting, returning early on duplicates.
--   This index backs that check and prevents races between concurrent
--   webhook deliveries of the same event.
--
-- Note: status update events (sent/delivered/read) are already
--   idempotent via the ladder logic in handleStatusUpdate.
--
-- Idempotent — safe to run multiple times.
-- ============================================================

CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_message_id_unique
  ON messages (message_id)
  WHERE message_id IS NOT NULL;
