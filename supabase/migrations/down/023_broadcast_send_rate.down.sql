-- ============================================================
-- Reverse of 023_broadcast_send_rate.sql
--
-- Drops the per-broadcast send speed. Broadcasts keep working; the
-- worker falls back to 40 messages per second.
-- ============================================================

ALTER TABLE broadcasts DROP CONSTRAINT IF EXISTS broadcasts_send_rate_check;
ALTER TABLE broadcasts DROP COLUMN IF EXISTS send_rate_per_sec;
