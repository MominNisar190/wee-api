/**
 * Types for the WhatsApp Tools → Template Transfer module.
 */

// ============================================================
// Meta API shapes
// ============================================================

export interface MetaTemplateButton {
  type: string
  text?: string
  url?: string
  phone_number?: string
  example?: string[]
}

export interface MetaTemplateComponent {
  type: 'HEADER' | 'BODY' | 'FOOTER' | 'BUTTONS'
  format?: 'TEXT' | 'IMAGE' | 'VIDEO' | 'DOCUMENT' | 'LOCATION'
  text?: string
  buttons?: MetaTemplateButton[]
  example?: {
    header_text?: string[]
    body_text?: string[][]
    header_handle?: string[]
  }
}

export type MetaTemplateStatus =
  | 'APPROVED'
  | 'PENDING'
  | 'REJECTED'
  | 'PAUSED'
  | 'DISABLED'
  | 'IN_APPEAL'

export type MetaQualityScore = 'GREEN' | 'YELLOW' | 'RED' | 'UNKNOWN'

export interface MetaTemplate {
  id: string
  name: string
  language: string
  status: MetaTemplateStatus
  category: string
  components?: MetaTemplateComponent[]
  /** Meta returns quality_score as { score: 'GREEN' | 'YELLOW' | 'RED' | 'UNKNOWN' } */
  quality_score?: { score: MetaQualityScore }
  rejected_reason?: string
}

// ============================================================
// UI-layer types
// ============================================================

export type AccountSelection = 'connected' | 'manual'
export type CredentialType = 'self_token' | 'tech_partner'

export interface WABACredentials {
  accountSelection: AccountSelection
  credentialType: CredentialType
  accessToken: string
  wabaId: string
}

// ============================================================
// DB / API response shapes
// ============================================================

export type TransferRequestStatus =
  | 'pending'
  | 'in_progress'
  | 'completed'
  | 'partial'
  | 'failed'

export type TransferItemStatus = 'pending' | 'submitted' | 'skipped' | 'failed'

export type MigrationPath = 'migrate_api' | 'standard_api' | 'skipped' | 'failed'

export interface TransferRequest {
  id: string
  user_id: string
  source_waba_id: string
  source_credential_type: string
  destination_waba_id: string
  destination_credential_type: string
  total_templates: number
  successful_count: number
  failed_count: number
  pending_count: number
  transfer_charge_inr: string
  status: TransferRequestStatus
  created_at: string
  updated_at: string
}

export interface TransferItem {
  id: string
  request_id: string
  user_id: string
  template_name: string
  template_category: string
  template_language: string
  template_status: string
  transfer_status: TransferItemStatus
  destination_template_id?: string | null
  meta_review_status?: string | null
  error_message?: string | null
  created_at: string
  updated_at: string
}

export interface TransferResult {
  id: string
  name: string
  language: string
  source_status: string
  quality_score: string
  migration_path: MigrationPath | 'migrated'
  transfer_status: 'migrated' | TransferItemStatus
  destination_template_id?: string
  meta_review_status?: string
  error_message?: string
}

export interface TransferResponse {
  request_id: string
  total: number
  migrated: number
  submitted: number
  failed: number
  skipped: number
  successful: number
  eligible_count: number
  ineligible_count: number
  status: TransferRequestStatus
  meta_limitation_note?: string | null
  results: TransferResult[]
}
