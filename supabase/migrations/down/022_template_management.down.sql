-- ============================================================
-- Reverse of 022_template_management.sql
--
-- Drops the Meta columns added by 022. Data in those columns (Meta
-- template ids, components, rejection reasons, sync timestamps) is lost;
-- the legacy columns (body_text, header_*, footer_text, buttons, status)
-- are kept. Paused / Disabled rows are mapped back to the 001 statuses.
-- ============================================================

DROP TRIGGER IF EXISTS message_templates_guard ON public.message_templates;
DROP FUNCTION IF EXISTS public.message_templates_guard();

DROP INDEX IF EXISTS idx_message_templates_meta_id_unique;
DROP INDEX IF EXISTS idx_message_templates_user_status;
DROP INDEX IF EXISTS idx_message_templates_user_waba;

ALTER TABLE message_templates DROP CONSTRAINT IF EXISTS message_templates_status_check;
UPDATE message_templates SET status = 'Pending'  WHERE status = 'Paused';
UPDATE message_templates SET status = 'Rejected' WHERE status = 'Disabled';
ALTER TABLE message_templates ADD CONSTRAINT message_templates_status_check
  CHECK (status IN ('Draft', 'Pending', 'Approved', 'Rejected'));

ALTER TABLE message_templates DROP CONSTRAINT IF EXISTS message_templates_template_type_check;

ALTER TABLE message_templates
  DROP COLUMN IF EXISTS waba_id,
  DROP COLUMN IF EXISTS meta_template_id,
  DROP COLUMN IF EXISTS template_type,
  DROP COLUMN IF EXISTS components,
  DROP COLUMN IF EXISTS meta_status,
  DROP COLUMN IF EXISTS rejection_reason,
  DROP COLUMN IF EXISTS quality_score,
  DROP COLUMN IF EXISTS submission_response,
  DROP COLUMN IF EXISTS submitted_at,
  DROP COLUMN IF EXISTS last_synced_at,
  DROP COLUMN IF EXISTS library_key;

NOTIFY pgrst, 'reload schema';
