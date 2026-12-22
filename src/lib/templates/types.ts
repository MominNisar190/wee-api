/**
 * Template builder types.
 *
 * `TemplateDraft` is the editable form state used by the builder, the
 * library and the API. `MetaComponent` is Meta's wire format, which is
 * what gets submitted and what is stored in message_templates.components.
 */

export type MetaCategory = 'MARKETING' | 'UTILITY' | 'AUTHENTICATION'
export type DbCategory = 'Marketing' | 'Utility' | 'Authentication'
export type TemplateType = 'standard' | 'otp'
export type HeaderFormat = 'NONE' | 'TEXT' | 'IMAGE' | 'VIDEO' | 'DOCUMENT'
export type MediaFormat = 'IMAGE' | 'VIDEO' | 'DOCUMENT'

export type DbStatus = 'Draft' | 'Pending' | 'Approved' | 'Rejected' | 'Paused' | 'Disabled'

export type ButtonDraft =
  | { type: 'QUICK_REPLY'; text: string }
  | { type: 'URL'; text: string; url: string; example?: string }
  | { type: 'PHONE_NUMBER'; text: string; phone_number: string }
  | { type: 'COPY_CODE'; example: string }

export type CardButtonDraft = Extract<ButtonDraft, { type: 'QUICK_REPLY' | 'URL' | 'PHONE_NUMBER' }>

export interface HeaderDraft {
  format: HeaderFormat
  text: string
  /** Example for {{1}} in a TEXT header. */
  textExample: string
  /** Meta upload handle for a media header sample (required to submit). */
  mediaHandle: string
  /** Display-only: object URL / file name of the chosen sample. */
  mediaPreviewUrl?: string
  mediaFileName?: string
}

export interface CarouselCardDraft {
  mediaHandle: string
  mediaPreviewUrl?: string
  mediaFileName?: string
  body: string
  bodyExamples: string[]
  buttons: CardButtonDraft[]
}

export interface CarouselDraft {
  enabled: boolean
  format: 'IMAGE' | 'VIDEO'
  cards: CarouselCardDraft[]
}

export interface OtpDraft {
  addSecurityRecommendation: boolean
  /** 1–90, or null for no expiry line. */
  codeExpirationMinutes: number | null
  buttonText: string
}

export interface TemplateDraft {
  name: string
  category: MetaCategory
  language: string
  templateType: TemplateType
  header: HeaderDraft
  body: { text: string; examples: string[] }
  footer: { text: string }
  buttons: ButtonDraft[]
  carousel: CarouselDraft
  otp: OtpDraft
  libraryKey?: string
}

// ── Meta wire format ────────────────────────────────────────────────────────

export interface MetaButton {
  type: string
  text?: string
  url?: string
  phone_number?: string
  example?: string | string[]
  otp_type?: string
}

export interface MetaComponent {
  type: string
  format?: string
  text?: string
  example?: {
    header_text?: string[]
    header_handle?: string[]
    body_text?: string[][]
  }
  buttons?: MetaButton[]
  cards?: { components: MetaComponent[] }[]
  add_security_recommendation?: boolean
  code_expiration_minutes?: number
}

/** Row shape of message_templates as used by the template module. */
export interface TemplateRow {
  id: string
  user_id: string
  name: string
  category: DbCategory
  language: string | null
  status: DbStatus
  template_type: TemplateType
  components: MetaComponent[] | null
  header_type: string | null
  header_content: string | null
  body_text: string
  footer_text: string | null
  buttons: unknown
  waba_id: string | null
  meta_template_id: string | null
  meta_status: string | null
  rejection_reason: string | null
  quality_score: string | null
  submission_response: unknown
  submitted_at: string | null
  last_synced_at: string | null
  library_key: string | null
  created_at: string
  updated_at: string | null
}

export interface ValidationIssue {
  /** Dotted path into the draft, e.g. "body.text", "buttons.1.url". */
  field: string
  message: string
}
