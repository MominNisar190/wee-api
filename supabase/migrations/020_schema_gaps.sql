-- ============================================================
-- Migration 020: Close fresh-install schema gaps
--
-- Two objects the app depends on were only created by the legacy
-- 000_run_in_supabase_sql_editor.sql / fix_inbox_realtime_and_constraints.sql
-- scripts, never by a numbered migration. A database built from
-- 001 → 019 alone therefore had:
--   * no increment_conversation_unread() — the webhook's RPC call failed
--     and unread badges stayed at 0;
--   * default REPLICA IDENTITY on the realtime tables — Realtime UPDATE
--     events carried no old row, so status ticks did not reach the UI.
--
-- The function is also tightened: pinned search_path and EXECUTE
-- restricted to service_role (it is SECURITY DEFINER, so any signed-in
-- user could previously bump the unread count of any conversation).
--
-- Idempotent — safe to run multiple times.
-- ============================================================

CREATE OR REPLACE FUNCTION public.increment_conversation_unread(p_conversation_id UUID)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE conversations
  SET unread_count = unread_count + 1,
      updated_at   = NOW()
  WHERE id = p_conversation_id;
$$;

REVOKE ALL ON FUNCTION public.increment_conversation_unread(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.increment_conversation_unread(UUID) FROM anon;
REVOKE ALL ON FUNCTION public.increment_conversation_unread(UUID) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.increment_conversation_unread(UUID) TO service_role;

ALTER TABLE messages          REPLICA IDENTITY FULL;
ALTER TABLE conversations     REPLICA IDENTITY FULL;
ALTER TABLE message_reactions REPLICA IDENTITY FULL;
