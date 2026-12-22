import type { DbCategory, DbStatus, MetaCategory, TemplateDraft } from './types'

/** Meta template limits (WhatsApp Business Management API, 2025). */
export const LIMITS = {
  NAME_MAX: 512,
  HEADER_TEXT_MAX: 60,
  BODY_MAX: 1024,
  FOOTER_MAX: 60,
  BUTTON_TEXT_MAX: 25,
  BUTTONS_MAX: 10,
  URL_BUTTONS_MAX: 2,
  PHONE_BUTTONS_MAX: 1,
  COPY_CODE_BUTTONS_MAX: 1,
  URL_MAX: 2000,
  PHONE_MAX: 20,
  COPY_CODE_MAX: 15,
  CAROUSEL_MIN_CARDS: 2,
  CAROUSEL_MAX_CARDS: 10,
  CARD_BODY_MAX: 160,
  CARD_BUTTONS_MAX: 2,
  OTP_EXPIRY_MIN: 1,
  OTP_EXPIRY_MAX: 90,
  VARIABLE_EXAMPLE_MAX: 200,
} as const

/** Sample media accepted by Meta for template headers. */
export const MEDIA_RULES = {
  IMAGE: { mime: ['image/jpeg', 'image/png'], maxBytes: 5 * 1024 * 1024, label: 'JPG or PNG, up to 5 MB' },
  VIDEO: { mime: ['video/mp4'], maxBytes: 16 * 1024 * 1024, label: 'MP4, up to 16 MB' },
  DOCUMENT: { mime: ['application/pdf'], maxBytes: 100 * 1024 * 1024, label: 'PDF, up to 100 MB' },
} as const

/** Languages Meta supports for templates (code → label). */
export const TEMPLATE_LANGUAGES: { code: string; label: string }[] = [
  { code: 'en', label: 'English' },
  { code: 'en_US', label: 'English (US)' },
  { code: 'en_GB', label: 'English (UK)' },
  { code: 'hi', label: 'Hindi' },
  { code: 'bn', label: 'Bengali' },
  { code: 'gu', label: 'Gujarati' },
  { code: 'kn', label: 'Kannada' },
  { code: 'ml', label: 'Malayalam' },
  { code: 'mr', label: 'Marathi' },
  { code: 'pa', label: 'Punjabi' },
  { code: 'ta', label: 'Tamil' },
  { code: 'te', label: 'Telugu' },
  { code: 'ur', label: 'Urdu' },
  { code: 'ar', label: 'Arabic' },
  { code: 'zh_CN', label: 'Chinese (CHN)' },
  { code: 'zh_HK', label: 'Chinese (HKG)' },
  { code: 'zh_TW', label: 'Chinese (TAI)' },
  { code: 'nl', label: 'Dutch' },
  { code: 'fr', label: 'French' },
  { code: 'de', label: 'German' },
  { code: 'id', label: 'Indonesian' },
  { code: 'it', label: 'Italian' },
  { code: 'ja', label: 'Japanese' },
  { code: 'ko', label: 'Korean' },
  { code: 'ms', label: 'Malay' },
  { code: 'fa', label: 'Persian' },
  { code: 'pt_BR', label: 'Portuguese (BR)' },
  { code: 'pt_PT', label: 'Portuguese (POR)' },
  { code: 'ru', label: 'Russian' },
  { code: 'es', label: 'Spanish' },
  { code: 'es_AR', label: 'Spanish (ARG)' },
  { code: 'es_ES', label: 'Spanish (SPA)' },
  { code: 'es_MX', label: 'Spanish (MEX)' },
  { code: 'sw', label: 'Swahili' },
  { code: 'th', label: 'Thai' },
  { code: 'tr', label: 'Turkish' },
  { code: 'uk', label: 'Ukrainian' },
  { code: 'vi', label: 'Vietnamese' },
]

export const LANGUAGE_CODES = new Set(TEMPLATE_LANGUAGES.map((l) => l.code))

export function languageLabel(code: string | null | undefined): string {
  if (!code) return '—'
  return TEMPLATE_LANGUAGES.find((l) => l.code === code)?.label ?? code
}

export const META_CATEGORIES: MetaCategory[] = ['MARKETING', 'UTILITY', 'AUTHENTICATION']

export function toDbCategory(c: string): DbCategory {
  switch (c.toUpperCase()) {
    case 'UTILITY':
      return 'Utility'
    case 'AUTHENTICATION':
      return 'Authentication'
    default:
      return 'Marketing'
  }
}

export function toMetaCategory(c: string): MetaCategory {
  return c.toUpperCase() as MetaCategory
}

/**
 * Meta status → local status. Anything unrecognised maps to Pending so an
 * unknown state can never make a template sendable.
 */
export function toDbStatus(metaStatus: string | null | undefined): DbStatus {
  switch ((metaStatus ?? '').toUpperCase()) {
    case 'APPROVED':
      return 'Approved'
    case 'REJECTED':
      return 'Rejected'
    case 'PAUSED':
      return 'Paused'
    case 'DISABLED':
    case 'DELETED':
    case 'PENDING_DELETION':
    case 'ARCHIVED':
      return 'Disabled'
    case 'PENDING':
    case 'IN_REVIEW':
    case 'IN_APPEAL':
    case 'LIMIT_EXCEEDED':
    default:
      return 'Pending'
  }
}

/** UI label for a local status ("Pending" is shown as "In review"). */
export function statusLabel(s: DbStatus | string | null | undefined): string {
  switch (s) {
    case 'Pending':
      return 'In review'
    case null:
    case undefined:
    case '':
      return 'Draft'
    default:
      return String(s)
  }
}

/** Statuses whose content can be edited on Meta. */
export const META_EDITABLE_STATUSES: DbStatus[] = ['Approved', 'Rejected', 'Paused']

/** Local drafts are editable; submitted templates only in the Meta-editable statuses. */
export function canEdit(row: { status: DbStatus | string; meta_template_id: string | null }): boolean {
  if (!row.meta_template_id) return row.status === 'Draft'
  return META_EDITABLE_STATUSES.includes(row.status as DbStatus)
}

export function emptyDraft(): TemplateDraft {
  return {
    name: '',
    category: 'MARKETING',
    language: 'en',
    templateType: 'standard',
    header: { format: 'NONE', text: '', textExample: '', mediaHandle: '' },
    body: { text: '', examples: [] },
    footer: { text: '' },
    buttons: [],
    carousel: { enabled: false, format: 'IMAGE', cards: [] },
    otp: { addSecurityRecommendation: true, codeExpirationMinutes: 10, buttonText: 'Copy code' },
  }
}
