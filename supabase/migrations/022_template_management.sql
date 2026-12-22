-- ============================================================
-- Migration 022: WhatsApp template management
--
-- Extends message_templates (001) so a row can represent a template
-- that lives on Meta: its Meta id, the WABA it belongs to, the full
-- Meta component structure, approval status, rejection reason, quality
-- and sync/submission bookkeeping.
--
-- Tenancy: this app has no separate workspace table — each auth user is
-- one workspace (whatsapp_config is UNIQUE(user_id)). Rows stay scoped
-- by user_id and the existing RLS policy "Users can manage own
-- templates" (auth.uid() = user_id). waba_id additionally isolates
-- templates per WhatsApp Business Account.
--
-- Approval integrity: status and every Meta-owned column can only be
-- changed by the service role (server routes after a Meta call) — a
-- signed-in user writing directly through PostgREST can create and edit
-- Draft rows only. See message_templates_guard() below.
--
-- The legacy flat columns (header_type, header_content, body_text,
-- footer_text, buttons) are kept and still written, because broadcasts
-- and the inbox template picker read them.
--
-- Reverse with supabase/migrations/down/022_template_management.down.sql.
-- Idempotent — safe to run multiple times.
-- ============================================================

ALTER TABLE message_templates
  ADD COLUMN IF NOT EXISTS waba_id             TEXT,
  ADD COLUMN IF NOT EXISTS meta_template_id    TEXT,
  ADD COLUMN IF NOT EXISTS template_type       TEXT NOT NULL DEFAULT 'standard',
  ADD COLUMN IF NOT EXISTS components          JSONB,
  ADD COLUMN IF NOT EXISTS meta_status         TEXT,
  ADD COLUMN IF NOT EXISTS rejection_reason    TEXT,
  ADD COLUMN IF NOT EXISTS quality_score       TEXT,
  ADD COLUMN IF NOT EXISTS submission_response JSONB,
  ADD COLUMN IF NOT EXISTS submitted_at        TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS last_synced_at      TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS library_key         TEXT;

-- template_type
ALTER TABLE message_templates DROP CONSTRAINT IF EXISTS message_templates_template_type_check;
ALTER TABLE message_templates ADD CONSTRAINT message_templates_template_type_check
  CHECK (template_type IN ('standard', 'otp'));

-- status: add Paused and Disabled (Meta PAUSED / DISABLED / deleted).
-- Pending is shown as "In review". Dropped by lookup because 001 used an
-- inline (auto-named) CHECK.
DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN
    SELECT c.conname FROM pg_constraint c
     WHERE c.contype = 'c'
       AND c.conrelid = 'public.message_templates'::regclass
       AND pg_get_constraintdef(c.oid) ILIKE '%status%'
       AND pg_get_constraintdef(c.oid) NOT ILIKE '%template_type%'
  LOOP
    EXECUTE format('ALTER TABLE public.message_templates DROP CONSTRAINT %I', r.conname);
  END LOOP;
END;
$$;

ALTER TABLE message_templates ADD CONSTRAINT message_templates_status_check
  CHECK (status IN ('Draft', 'Pending', 'Approved', 'Rejected', 'Paused', 'Disabled'));

-- One local row per Meta template, per workspace.
CREATE UNIQUE INDEX IF NOT EXISTS idx_message_templates_meta_id_unique
  ON message_templates (user_id, waba_id, meta_template_id)
  WHERE meta_template_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_message_templates_user_status
  ON message_templates (user_id, status);

CREATE INDEX IF NOT EXISTS idx_message_templates_user_waba
  ON message_templates (user_id, waba_id);

-- Backfill: rows imported by the old sync belong to the user's current WABA.
UPDATE message_templates t
   SET waba_id = c.waba_id
  FROM whatsapp_config c
 WHERE c.user_id = t.user_id
   AND t.waba_id IS NULL
   AND t.status <> 'Draft'
   AND c.waba_id IS NOT NULL;

-- ── Guard: only the service role may set approval / Meta fields ──────

CREATE OR REPLACE FUNCTION public.message_templates_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  caller TEXT := COALESCE(auth.role(), '');
BEGIN
  -- service_role (server routes), postgres (SQL editor, migrations): allowed.
  IF caller NOT IN ('authenticated', 'anon') THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.status IS DISTINCT FROM 'Draft'
       OR NEW.meta_template_id IS NOT NULL
       OR NEW.meta_status IS NOT NULL
       OR NEW.submission_response IS NOT NULL
       OR NEW.submitted_at IS NOT NULL
       OR NEW.last_synced_at IS NOT NULL THEN
      RAISE EXCEPTION 'templates can only be created as Draft; approval status comes from Meta'
        USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.status              IS DISTINCT FROM OLD.status
     OR NEW.meta_template_id IS DISTINCT FROM OLD.meta_template_id
     OR NEW.waba_id          IS DISTINCT FROM OLD.waba_id
     OR NEW.meta_status      IS DISTINCT FROM OLD.meta_status
     OR NEW.rejection_reason IS DISTINCT FROM OLD.rejection_reason
     OR NEW.quality_score    IS DISTINCT FROM OLD.quality_score
     OR NEW.submission_response IS DISTINCT FROM OLD.submission_response
     OR NEW.submitted_at     IS DISTINCT FROM OLD.submitted_at
     OR NEW.last_synced_at   IS DISTINCT FROM OLD.last_synced_at THEN
    RAISE EXCEPTION 'template status and Meta fields are managed by the server'
      USING ERRCODE = '42501';
  END IF;

  -- Content of a submitted template can only change through Meta's edit API.
  IF OLD.meta_template_id IS NOT NULL
     AND (NEW.components IS DISTINCT FROM OLD.components
          OR NEW.name IS DISTINCT FROM OLD.name
          OR NEW.language IS DISTINCT FROM OLD.language
          OR NEW.category IS DISTINCT FROM OLD.category
          OR NEW.body_text IS DISTINCT FROM OLD.body_text) THEN
    RAISE EXCEPTION 'submitted templates are edited through Meta'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS message_templates_guard ON public.message_templates;
CREATE TRIGGER message_templates_guard
  BEFORE INSERT OR UPDATE ON public.message_templates
  FOR EACH ROW EXECUTE FUNCTION public.message_templates_guard();

NOTIFY pgrst, 'reload schema';
