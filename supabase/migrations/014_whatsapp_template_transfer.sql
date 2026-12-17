-- ============================================================
-- Migration 014: WhatsApp Template Transfer module
-- Idempotent — safe to run multiple times.
-- ============================================================

-- ============================================================
-- TEMPLATE_TRANSFER_REQUESTS
-- Top-level record per transfer batch.
-- ============================================================
CREATE TABLE IF NOT EXISTS template_transfer_requests (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,

  -- Source credentials (tokens never stored; we store only WABA IDs)
  source_waba_id TEXT NOT NULL,
  source_credential_type TEXT NOT NULL DEFAULT 'self_token'
    CHECK (source_credential_type IN ('self_token', 'tech_partner')),

  -- Destination credentials
  destination_waba_id TEXT NOT NULL,
  destination_credential_type TEXT NOT NULL DEFAULT 'self_token'
    CHECK (destination_credential_type IN ('self_token', 'tech_partner')),

  -- Aggregate counters (updated after each template attempt)
  total_templates INTEGER NOT NULL DEFAULT 0,
  successful_count INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  pending_count INTEGER NOT NULL DEFAULT 0,

  -- Transfer charge (free — no charge applied)
  transfer_charge_inr NUMERIC(10, 2) NOT NULL DEFAULT 0.00,

  -- Overall status
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'in_progress', 'completed', 'partial', 'failed')),

  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ttr_user_id ON template_transfer_requests(user_id);
CREATE INDEX IF NOT EXISTS idx_ttr_created_at ON template_transfer_requests(created_at DESC);

ALTER TABLE template_transfer_requests ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users manage own transfer requests" ON template_transfer_requests;
CREATE POLICY "Users manage own transfer requests"
  ON template_transfer_requests FOR ALL
  USING (auth.uid() = user_id);

-- ============================================================
-- TEMPLATE_TRANSFER_ITEMS
-- One row per template within a transfer request.
-- ============================================================
CREATE TABLE IF NOT EXISTS template_transfer_items (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  request_id UUID NOT NULL REFERENCES template_transfer_requests(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,

  template_name TEXT NOT NULL,
  template_category TEXT NOT NULL,
  template_language TEXT NOT NULL,
  template_status TEXT NOT NULL,  -- Meta status at time of transfer

  -- Outcome
  transfer_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (transfer_status IN ('pending', 'submitted', 'skipped', 'failed')),

  -- Meta's new template ID in the destination WABA (if created)
  destination_template_id TEXT,

  -- Meta's review status returned after submission
  meta_review_status TEXT,

  error_message TEXT,

  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_tti_request_id ON template_transfer_items(request_id);
CREATE INDEX IF NOT EXISTS idx_tti_user_id ON template_transfer_items(user_id);

ALTER TABLE template_transfer_items ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users manage own transfer items" ON template_transfer_items;
CREATE POLICY "Users manage own transfer items"
  ON template_transfer_items FOR ALL
  USING (auth.uid() = user_id);

-- ============================================================
-- Auto-update updated_at on template_transfer_requests
-- ============================================================
CREATE OR REPLACE FUNCTION update_template_transfer_requests_updated_at()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS ttr_updated_at ON template_transfer_requests;
CREATE TRIGGER ttr_updated_at
  BEFORE UPDATE ON template_transfer_requests
  FOR EACH ROW EXECUTE FUNCTION update_template_transfer_requests_updated_at();

-- ============================================================
-- Auto-update updated_at on template_transfer_items
-- ============================================================
CREATE OR REPLACE FUNCTION update_template_transfer_items_updated_at()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS tti_updated_at ON template_transfer_items;
CREATE TRIGGER tti_updated_at
  BEFORE UPDATE ON template_transfer_items
  FOR EACH ROW EXECUTE FUNCTION update_template_transfer_items_updated_at();
