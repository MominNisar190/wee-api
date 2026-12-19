-- ============================================================
-- Migration 017: Remove cross-tenant INSERT hole on messages
--
-- Problem:
--   Migration 001 created
--     CREATE POLICY "Service role can insert messages" ON messages
--       FOR INSERT WITH CHECK (true);
--   A policy with no TO clause applies to every role, including
--   `authenticated`. Because it is permissive and OR-ed with the other
--   policies, any signed-in user could INSERT a row into `messages`
--   with an arbitrary conversation_id belonging to another tenant.
--
-- Why dropping it is safe:
--   * The service role bypasses RLS entirely, so the webhook, campaign
--     worker and send worker (all use the service-role key) are
--     unaffected.
--   * "Users can view own messages" is FOR ALL with a USING clause that
--     checks conversation ownership. With no explicit WITH CHECK,
--     Postgres applies USING to INSERT as well, so legitimate inserts
--     from /api/whatsapp/send (user session) still pass, and inserts
--     into someone else's conversation are rejected.
--
-- Idempotent — safe to run multiple times.
-- ============================================================

DROP POLICY IF EXISTS "Service role can insert messages" ON messages;

-- Make the owner check explicit on INSERT/UPDATE rather than relying on
-- the implicit USING fallback.
DROP POLICY IF EXISTS "Users can view own messages" ON messages;
CREATE POLICY "Users can view own messages" ON messages FOR ALL
  USING (EXISTS (
    SELECT 1 FROM conversations
    WHERE conversations.id = messages.conversation_id
      AND conversations.user_id = auth.uid()
  ))
  WITH CHECK (EXISTS (
    SELECT 1 FROM conversations
    WHERE conversations.id = messages.conversation_id
      AND conversations.user_id = auth.uid()
  ));
