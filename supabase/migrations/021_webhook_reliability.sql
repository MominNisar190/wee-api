-- ============================================================
-- Migration 021: Durable webhook intake + out-of-order status events
--
-- Problem 1 — status race. The send worker learns the WhatsApp message
-- id (wamid) from Meta's API response and only then writes it to
-- broadcast_recipients.whatsapp_message_id / messages.message_id. Meta can
-- deliver the "sent"/"delivered"/"read" webhook before that write lands.
-- The old handler looked the wamid up, found nothing, and dropped the
-- event for good.
--
-- Fix: every status event is stored in whatsapp_status_events (one row per
-- wamid + status, so redeliveries are no-ops) and applied with guarded,
-- forward-only UPDATEs. When a wamid is later written to either table, a
-- trigger replays the stored events for it. A per-wamid advisory lock
-- serialises "store event" and "attach wamid", so neither side can miss
-- the other's committed write.
--
-- Problem 2 — acked events could vanish. The POST handler returned 200 and
-- processed the payload in a detached promise. A crash, deploy or restart
-- after the ack lost the event; Meta does not redeliver acknowledged events.
--
-- Fix: webhook_events stores the raw verified payload before the 200 is
-- sent. Processing marks it processed_at; anything left unprocessed is
-- re-claimed by the worker process (claim_webhook_events).
--
-- Both tables have RLS enabled with no policies: only service_role can
-- read or write them. All functions are SECURITY DEFINER and executable by
-- service_role only.
--
-- Idempotent — safe to run multiple times.
-- ============================================================

-- ── Tables ──────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.webhook_events (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payload      JSONB NOT NULL,
  received_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  claimed_at   TIMESTAMPTZ,
  processed_at TIMESTAMPTZ,
  attempts     INT NOT NULL DEFAULT 0,
  last_error   TEXT
);

CREATE INDEX IF NOT EXISTS idx_webhook_events_unprocessed
  ON public.webhook_events (received_at)
  WHERE processed_at IS NULL;

ALTER TABLE public.webhook_events ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.whatsapp_status_events (
  id          BIGSERIAL PRIMARY KEY,
  wamid       TEXT NOT NULL,
  status      TEXT NOT NULL,
  event_at    TIMESTAMPTZ NOT NULL,
  error_text  TEXT,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT whatsapp_status_events_wamid_status_key UNIQUE (wamid, status)
);

CREATE INDEX IF NOT EXISTS idx_whatsapp_status_events_received_at
  ON public.whatsapp_status_events (received_at);

ALTER TABLE public.whatsapp_status_events ENABLE ROW LEVEL SECURITY;

-- ── Status ladder ───────────────────────────────────────────
-- pending/sending → sent → delivered → read → replied.
-- 'failed' and 'cancelled' are off the ladder (rank NULL).

CREATE OR REPLACE FUNCTION public.wa_status_rank(s TEXT)
RETURNS INT
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE s
    WHEN 'pending'   THEN 0
    WHEN 'sending'   THEN 0
    WHEN 'sent'      THEN 1
    WHEN 'delivered' THEN 2
    WHEN 'read'      THEN 3
    WHEN 'replied'   THEN 4
    ELSE NULL
  END;
$$;

-- Apply one status to every row carrying this wamid. Forward-only:
--   * sent/delivered/read only move a row up the ladder;
--   * failed is accepted only before delivery (pending/sending/sent);
--   * failed / cancelled rows never change.
-- The guards are in the WHERE clause, so a replayed or duplicate event
-- matches zero rows instead of rewriting the same value.
CREATE OR REPLACE FUNCTION public._apply_whatsapp_status(
  p_wamid  TEXT,
  p_status TEXT,
  p_at     TIMESTAMPTZ,
  p_error  TEXT DEFAULT NULL
)
RETURNS INT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  n_rec INT := 0;
  n_msg INT := 0;
BEGIN
  IF p_status = 'failed' THEN
    UPDATE broadcast_recipients
       SET status = 'failed',
           error_message = COALESCE(p_error, error_message, 'Meta reported delivery failure')
     WHERE whatsapp_message_id = p_wamid
       AND status IN ('pending', 'sent');
    GET DIAGNOSTICS n_rec = ROW_COUNT;

    UPDATE messages
       SET status = 'failed'
     WHERE message_id = p_wamid
       AND status IN ('sending', 'sent');
    GET DIAGNOSTICS n_msg = ROW_COUNT;

  ELSIF p_status IN ('sent', 'delivered', 'read') THEN
    UPDATE broadcast_recipients
       SET status       = p_status,
           sent_at      = COALESCE(sent_at, p_at),
           delivered_at = CASE WHEN p_status IN ('delivered', 'read')
                               THEN COALESCE(delivered_at, p_at)
                               ELSE delivered_at END,
           read_at      = CASE WHEN p_status = 'read'
                               THEN COALESCE(read_at, p_at)
                               ELSE read_at END
     WHERE whatsapp_message_id = p_wamid
       AND wa_status_rank(status) IS NOT NULL
       AND wa_status_rank(status) < wa_status_rank(p_status);
    GET DIAGNOSTICS n_rec = ROW_COUNT;

    UPDATE messages
       SET status = p_status
     WHERE message_id = p_wamid
       AND wa_status_rank(status) IS NOT NULL
       AND wa_status_rank(status) < wa_status_rank(p_status);
    GET DIAGNOSTICS n_msg = ROW_COUNT;
  END IF;

  RETURN n_rec + n_msg;
END;
$$;

-- Called by the webhook for every status event.
-- Returns {"duplicate": bool, "applied": rows_changed}.
CREATE OR REPLACE FUNCTION public.record_whatsapp_status(
  p_wamid  TEXT,
  p_status TEXT,
  p_at     TIMESTAMPTZ,
  p_error  TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  inserted INT := 0;
  applied  INT := 0;
BEGIN
  IF p_wamid IS NULL OR p_status IS NULL THEN
    RETURN jsonb_build_object('duplicate', false, 'applied', 0);
  END IF;

  -- Serialise with the replay triggers for this wamid.
  PERFORM pg_advisory_xact_lock(hashtextextended('wamid:' || p_wamid, 0));

  INSERT INTO whatsapp_status_events (wamid, status, event_at, error_text)
  VALUES (p_wamid, p_status, COALESCE(p_at, NOW()), p_error)
  ON CONFLICT ON CONSTRAINT whatsapp_status_events_wamid_status_key DO NOTHING;
  GET DIAGNOSTICS inserted = ROW_COUNT;

  applied := _apply_whatsapp_status(p_wamid, p_status, COALESCE(p_at, NOW()), p_error);

  RETURN jsonb_build_object('duplicate', inserted = 0, 'applied', applied);
END;
$$;

-- ── Replay triggers ─────────────────────────────────────────
-- Fire only when the wamid column itself is set or changed, so the
-- status-only UPDATEs issued by _apply_whatsapp_status never re-enter.

CREATE OR REPLACE FUNCTION public._replay_status_events_for(p_wamid TEXT)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  ev RECORD;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('wamid:' || p_wamid, 0));
  FOR ev IN
    SELECT status, event_at, error_text
      FROM whatsapp_status_events
     WHERE wamid = p_wamid
     ORDER BY COALESCE(wa_status_rank(status), 99), event_at
  LOOP
    PERFORM _apply_whatsapp_status(p_wamid, ev.status, ev.event_at, ev.error_text);
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION public._broadcast_recipient_wamid_replay()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.whatsapp_message_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR OLD.whatsapp_message_id IS DISTINCT FROM NEW.whatsapp_message_id) THEN
    PERFORM _replay_status_events_for(NEW.whatsapp_message_id);
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS broadcast_recipients_wamid_replay ON public.broadcast_recipients;
CREATE TRIGGER broadcast_recipients_wamid_replay
  AFTER INSERT OR UPDATE OF whatsapp_message_id ON public.broadcast_recipients
  FOR EACH ROW EXECUTE FUNCTION public._broadcast_recipient_wamid_replay();

CREATE OR REPLACE FUNCTION public._message_wamid_replay()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.message_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR OLD.message_id IS DISTINCT FROM NEW.message_id) THEN
    PERFORM _replay_status_events_for(NEW.message_id);
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS messages_wamid_replay ON public.messages;
CREATE TRIGGER messages_wamid_replay
  AFTER INSERT OR UPDATE OF message_id ON public.messages
  FOR EACH ROW EXECUTE FUNCTION public._message_wamid_replay();

-- ── Durable intake: claim / prune ───────────────────────────

-- Claim unprocessed events whose last claim is older than p_stale_seconds.
-- FOR UPDATE SKIP LOCKED lets several workers poll without double-claiming.
CREATE OR REPLACE FUNCTION public.claim_webhook_events(
  p_limit         INT DEFAULT 20,
  p_stale_seconds INT DEFAULT 120,
  p_max_attempts  INT DEFAULT 10
)
RETURNS SETOF public.webhook_events
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE webhook_events w
     SET claimed_at = NOW(),
         attempts   = w.attempts + 1
   WHERE w.id IN (
     SELECT id
       FROM webhook_events
      WHERE processed_at IS NULL
        AND attempts < p_max_attempts
        AND COALESCE(claimed_at, received_at) < NOW() - make_interval(secs => p_stale_seconds)
      ORDER BY received_at
      LIMIT p_limit
      FOR UPDATE SKIP LOCKED
   )
  RETURNING w.*;
$$;

-- Housekeeping, called periodically by the worker.
CREATE OR REPLACE FUNCTION public.prune_webhook_tables(
  p_processed_days INT DEFAULT 7,
  p_status_days    INT DEFAULT 30
)
RETURNS VOID
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  DELETE FROM webhook_events
   WHERE processed_at IS NOT NULL
     AND processed_at < NOW() - make_interval(days => p_processed_days);
  DELETE FROM whatsapp_status_events
   WHERE received_at < NOW() - make_interval(days => p_status_days);
$$;

-- ── Privileges ──────────────────────────────────────────────

DO $$
DECLARE
  fn TEXT;
BEGIN
  FOREACH fn IN ARRAY ARRAY[
    'public._apply_whatsapp_status(TEXT, TEXT, TIMESTAMPTZ, TEXT)',
    'public.record_whatsapp_status(TEXT, TEXT, TIMESTAMPTZ, TEXT)',
    'public._replay_status_events_for(TEXT)',
    'public.claim_webhook_events(INT, INT, INT)',
    'public.prune_webhook_tables(INT, INT)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', fn);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM anon', fn);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM authenticated', fn);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', fn);
  END LOOP;
END;
$$;

NOTIFY pgrst, 'reload schema';
