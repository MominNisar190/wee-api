-- ============================================================
-- 023_broadcast_send_rate.sql
--
-- Send speed chosen when a broadcast is saved (40 / 60 / 80 messages
-- per second in the UI). The campaign worker spaces send jobs at
-- 1000 / send_rate_per_sec ms so the broadcast goes out at that rate.
--
-- Idempotent — safe to run more than once.
-- ============================================================

ALTER TABLE broadcasts
  ADD COLUMN IF NOT EXISTS send_rate_per_sec INTEGER NOT NULL DEFAULT 40;

ALTER TABLE broadcasts DROP CONSTRAINT IF EXISTS broadcasts_send_rate_check;
ALTER TABLE broadcasts
  ADD CONSTRAINT broadcasts_send_rate_check
  CHECK (send_rate_per_sec BETWEEN 1 AND 1000);
