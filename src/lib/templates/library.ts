/**
 * Ready-made template library.
 *
 * Every entry is a starting point: "Edit & submit" opens it in the builder,
 * the user edits it and submits it to Meta for review. Nothing here is ever
 * stored as approved.
 */
import { emptyDraft } from './constants'
import type { ButtonDraft, HeaderDraft, MetaCategory, TemplateDraft, TemplateType } from './types'
import { resizeExamples, variableCount } from './variables'

export const LIBRARY_INDUSTRIES = [
  { id: 'general', label: 'General / All businesses' },
  { id: 'ecommerce', label: 'E-commerce / Retail' },
  { id: 'grocery', label: 'Grocery / Food' },
  { id: 'restaurant', label: 'Restaurant / Cafe' },
  { id: 'education', label: 'Education / Coaching' },
  { id: 'healthcare', label: 'Healthcare / Medical' },
  { id: 'realestate', label: 'Real Estate / Property' },
  { id: 'finance', label: 'Banking / Finance' },
  { id: 'travel', label: 'Travel / Hospitality' },
  { id: 'beauty', label: 'Beauty / Salon' },
  { id: 'automotive', label: 'Automotive' },
  { id: 'events', label: 'Events' },
  { id: 'logistics', label: 'Logistics / Delivery' },
  { id: 'services', label: 'Professional Services' },
] as const

export type IndustryId = (typeof LIBRARY_INDUSTRIES)[number]['id']

export interface LibraryTemplate {
  /** Unique key; also the suggested Meta template name. */
  key: string
  title: string
  industry: IndustryId
  category: MetaCategory
  language: string
  templateType: TemplateType
  header: Pick<HeaderDraft, 'format' | 'text' | 'textExample'>
  body: string
  examples: string[]
  footer: string
  buttons: ButtonDraft[]
}

const none = { format: 'NONE' as const, text: '', textExample: '' }
const textHeader = (text: string, textExample = '') => ({ format: 'TEXT' as const, text, textExample })
const qr = (...labels: string[]): ButtonDraft[] => labels.map((text) => ({ type: 'QUICK_REPLY', text }))

export const LIBRARY_TEMPLATES: LibraryTemplate[] = [
  // ── General ──────────────────────────────────────────────────────────────
  {
    key: 'welcome_intro', title: 'Welcome / intro message', industry: 'general', category: 'MARKETING', language: 'en', templateType: 'standard',
    header: textHeader('Welcome'),
    body: 'Hi {{1}}, thanks for connecting with {{2}}. We are here on WhatsApp for orders, prices and support.\n\nHow can we help you today?',
    examples: ['Priya', 'Sharma Traders'],
    footer: 'Reply STOP to opt out',
    buttons: qr('See products', 'Talk to us'),
  },
  {
    key: 'enquiry_received', title: 'Enquiry received', industry: 'general', category: 'UTILITY', language: 'en', templateType: 'standard',
    header: none,
    body: 'Hi {{1}}, we have received your enquiry ({{2}}). Our team will contact you within {{3}} working hours.',
    examples: ['Rahul', 'ENQ-1042', '24'],
    footer: 'Thank you for reaching out',
    buttons: [],
  },
  {
    key: 'payment_reminder', title: 'Payment reminder', industry: 'general', category: 'UTILITY', language: 'en', templateType: 'standard',
    header: none,
    body: 'Hi {{1}}, a payment of Rs. {{2}} for invoice {{3}} is pending. Due date: {{4}}.\n\nPlease pay to avoid late charges.',
    examples: ['Amit', '4,500', 'INV-2291', '25 Dec'],
    footer: '',
    buttons: [{ type: 'URL', text: 'Pay now', url: 'https://example.com/pay/{{1}}', example: 'INV-2291' }],
  },
  {
    key: 'payment_received', title: 'Payment received', industry: 'general', category: 'UTILITY', language: 'en', templateType: 'standard',
    header: none,
    body: 'Hi {{1}}, we have received Rs. {{2}} against invoice {{3}} on {{4}}. Thank you!',
    examples: ['Neha', '4,500', 'INV-2291', '20 Dec'],
    footer: 'Receipt sent on email',
    buttons: [],
  },
  {
    key: 'feedback_request', title: 'Feedback request', industry: 'general', category: 'UTILITY', language: 'en', templateType: 'standard',
    header: none,
    body: 'Hi {{1}}, how was your experience with {{2}}? Your feedback helps us serve you better.',
    examples: ['Karan', 'our service'],
    footer: '',
    buttons: qr('Very good', 'Average', 'Need help'),
  },
  {
    key: 'out_of_office_reply', title: 'Out of office reply', industry: 'general', category: 'UTILITY', language: 'en', templateType: 'standard',
    header: none,
    body: 'Hi {{1}}, thanks for your message. Our team is available {{2}} to {{3}}. We will reply on the next working day.',
    examples: ['Sana', '10 AM', '7 PM'],
    footer: '',
    buttons: [],
  },
  {
    key: 'otp_verification', title: 'OTP / verification code', industry: 'general', category: 'AUTHENTICATION', language: 'en', templateType: 'otp',
    header: none,
    body: '',
    examples: [],
    footer: '',
    buttons: [],
  },
  {
    key: 'follow_up_message', title: 'Follow-up message', industry: 'general', category: 'MARKETING', language: 'en', templateType: 'standard',
    header: none,
    body: 'Hi {{1}}, just following up on our conversation about {{2}}. Would you like us to share more details?',
    examples: ['Vikram', 'the annual plan'],
    footer: 'Reply STOP to opt out',
    buttons: qr('Yes, share details', 'Not now'),
  },
  // ── E-commerce ───────────────────────────────────────────────────────────
  {
    key: 'order_confirmed', title: 'Order confirmed', industry: 'ecommerce', category: 'UTILITY', language: 'en', templateType: 'standard',
    header: textHeader('Order confirmed'),
    body: 'Hi {{1}}, your order {{2}} for Rs. {{3}} is confirmed. We will notify you when it ships.',
    examples: ['Anjali', '#10234', '1,299'],
    footer: '',
    buttons: [{ type: 'URL', text: 'View order', url: 'https://example.com/orders/{{1}}', example: '10234' }],
  },
  {
    key: 'order_shipped', title: 'Order shipped', industry: 'ecommerce', category: 'UTILITY', language: 'en', templateType: 'standard',
    header: none,
    body: 'Good news {{1}}! Your order {{2}} has been shipped via {{3}}. Expected delivery: {{4}}.',
    examples: ['Rohit', '#10234', 'Delhivery', '23 Dec'],
    footer: '',
    buttons: [{ type: 'URL', text: 'Track shipment', url: 'https://example.com/track/{{1}}', example: 'AWB123456' }],
  },
  {
    key: 'back_in_stock', title: 'Back in stock', industry: 'ecommerce', category: 'MARKETING', language: 'en', templateType: 'standard',
    header: textHeader('Back in stock'),
    body: 'Hi {{1}}, {{2}} is back in stock! Stocks are limited, so order soon.',
    examples: ['Meera', 'the cotton kurta set'],
    footer: 'Reply STOP to opt out',
    buttons: [{ type: 'URL', text: 'Shop now', url: 'https://example.com/shop' }],
  },
  {
    key: 'abandoned_cart', title: 'Abandoned cart', industry: 'ecommerce', category: 'MARKETING', language: 'en', templateType: 'standard',
    header: none,
    body: 'Hi {{1}}, you left {{2}} in your cart. Complete your order today and get {{3}} off.',
    examples: ['Arjun', '2 items', '10%'],
    footer: 'Reply STOP to opt out',
    buttons: [
      { type: 'URL', text: 'Complete order', url: 'https://example.com/cart' },
      { type: 'COPY_CODE', example: 'SAVE10' },
    ],
  },
  // ── Grocery ──────────────────────────────────────────────────────────────
  {
    key: 'grocery_order_ready', title: 'Order ready for pickup', industry: 'grocery', category: 'UTILITY', language: 'en', templateType: 'standard',
    header: none,
    body: 'Hi {{1}}, your grocery order {{2}} is packed and ready. Please collect it from {{3}} before {{4}}.',
    examples: ['Suresh', '#G-552', 'our Sector 14 store', '8 PM'],
    footer: '',
    buttons: [],
  },
  {
    key: 'grocery_weekly_offer', title: 'Weekly offers', industry: 'grocery', category: 'MARKETING', language: 'en', templateType: 'standard',
    header: textHeader('This week at {{1}}', 'FreshMart'),
    body: 'Hi {{1}}, fresh fruits and vegetables are up to {{2}} off this week. Order on WhatsApp for free home delivery.',
    examples: ['Kavita', '20%'],
    footer: 'Reply STOP to opt out',
    buttons: qr('Order now', 'See price list'),
  },
  // ── Restaurant ───────────────────────────────────────────────────────────
  {
    key: 'table_booking_confirmed', title: 'Table booking confirmed', industry: 'restaurant', category: 'UTILITY', language: 'en', templateType: 'standard',
    header: none,
    body: 'Hi {{1}}, your table for {{2}} guests is booked for {{3}}. We look forward to serving you.',
    examples: ['Farhan', '4', '24 Dec, 8:00 PM'],
    footer: '',
    buttons: qr('Confirm', 'Cancel booking'),
  },
  {
    key: 'restaurant_special_offer', title: 'Weekend special', industry: 'restaurant', category: 'MARKETING', language: 'en', templateType: 'standard',
    header: textHeader('Weekend special'),
    body: 'Hi {{1}}, enjoy {{2}} on all main course dishes this weekend. Dine in or order online.',
    examples: ['Nisha', '15% off'],
    footer: 'Reply STOP to opt out',
    buttons: [{ type: 'URL', text: 'View menu', url: 'https://example.com/menu' }],
  },
  // ── Education ────────────────────────────────────────────────────────────
  {
    key: 'class_reminder', title: 'Class reminder', industry: 'education', category: 'UTILITY', language: 'en', templateType: 'standard',
    header: none,
    body: 'Hi {{1}}, a reminder that your {{2}} class starts at {{3}} today. Please join on time.',
    examples: ['Aarav', 'Physics', '5:00 PM'],
    footer: '',
    buttons: [],
  },
  {
    key: 'fee_reminder', title: 'Fee reminder', industry: 'education', category: 'UTILITY', language: 'en', templateType: 'standard',
    header: none,
    body: 'Dear parent, the fee of Rs. {{1}} for {{2}} is due on {{3}}. Kindly pay before the due date.',
    examples: ['12,000', 'Term 2', '5 Jan'],
    footer: '',
    buttons: [{ type: 'URL', text: 'Pay fee', url: 'https://example.com/fees' }],
  },
  // ── Healthcare ───────────────────────────────────────────────────────────
  {
    key: 'appointment_reminder', title: 'Appointment reminder', industry: 'healthcare', category: 'UTILITY', language: 'en', templateType: 'standard',
    header: none,
    body: 'Hi {{1}}, reminder for your appointment with {{2}} on {{3}}.\n\nReply to reschedule if needed.',
    examples: ['Pooja', 'Dr. Mehta', '22 Dec, 11:30 AM'],
    footer: '',
    buttons: qr('Confirm', 'Reschedule'),
  },
  {
    key: 'lab_report_ready', title: 'Report ready', industry: 'healthcare', category: 'UTILITY', language: 'en', templateType: 'standard',
    header: none,
    body: 'Hi {{1}}, your {{2}} report is ready. You can collect it from the clinic or download it online.',
    examples: ['Ravi', 'blood test'],
    footer: '',
    buttons: [{ type: 'URL', text: 'Download report', url: 'https://example.com/reports' }],
  },
  // ── Real estate ──────────────────────────────────────────────────────────
  {
    key: 'site_visit_confirmed', title: 'Site visit confirmed', industry: 'realestate', category: 'UTILITY', language: 'en', templateType: 'standard',
    header: none,
    body: 'Hi {{1}}, your site visit to {{2}} is scheduled for {{3}}. Our executive will meet you at the site.',
    examples: ['Deepak', 'Green Valley Residency', '23 Dec, 4 PM'],
    footer: '',
    buttons: [{ type: 'PHONE_NUMBER', text: 'Call executive', phone_number: '+919876543210' }],
  },
  {
    key: 'property_follow_up', title: 'Property follow-up', industry: 'realestate', category: 'MARKETING', language: 'en', templateType: 'standard',
    header: none,
    body: 'Hi {{1}}, thank you for your interest in {{2}}. New units are available starting at Rs. {{3}}. Would you like a callback?',
    examples: ['Sneha', '2 BHK at Lake View', '45 lakh'],
    footer: 'Reply STOP to opt out',
    buttons: qr('Interested', 'Not now'),
  },
  // ── Finance ──────────────────────────────────────────────────────────────
  {
    key: 'emi_due_reminder', title: 'EMI due reminder', industry: 'finance', category: 'UTILITY', language: 'en', templateType: 'standard',
    header: none,
    body: 'Dear {{1}}, your EMI of Rs. {{2}} for loan account {{3}} is due on {{4}}. Please keep sufficient balance.',
    examples: ['Manoj', '8,250', 'XX4521', '5 Jan'],
    footer: '',
    buttons: [],
  },
  // ── Travel ───────────────────────────────────────────────────────────────
  {
    key: 'booking_confirmed', title: 'Booking confirmed', industry: 'travel', category: 'UTILITY', language: 'en', templateType: 'standard',
    header: textHeader('Booking confirmed'),
    body: 'Hi {{1}}, your booking {{2}} at {{3}} is confirmed for {{4}}. Have a pleasant stay!',
    examples: ['Ishaan', 'BK-7781', 'Sea View Resort', '28–30 Dec'],
    footer: '',
    buttons: [{ type: 'URL', text: 'View booking', url: 'https://example.com/bookings/{{1}}', example: 'BK-7781' }],
  },
  // ── Beauty ───────────────────────────────────────────────────────────────
  {
    key: 'salon_promotional_offer', title: 'Promotional offer', industry: 'beauty', category: 'MARKETING', language: 'en', templateType: 'standard',
    header: { format: 'IMAGE', text: '', textExample: '' },
    body: 'Hi {{1}}, get {{2}} off on all salon services this week. Use the code below while booking.',
    examples: ['Riya', '25%'],
    footer: 'Reply STOP to opt out',
    buttons: [
      { type: 'URL', text: 'Book now', url: 'https://example.com/book' },
      { type: 'COPY_CODE', example: 'GLOW25' },
    ],
  },
  // ── Automotive ───────────────────────────────────────────────────────────
  {
    key: 'vehicle_service_reminder', title: 'Service reminder', industry: 'automotive', category: 'UTILITY', language: 'en', templateType: 'standard',
    header: none,
    body: 'Hi {{1}}, your {{2}} is due for service on {{3}}. Book a slot to avoid waiting.',
    examples: ['Gaurav', 'Swift (DL 3C 1234)', '27 Dec'],
    footer: '',
    buttons: [
      { type: 'QUICK_REPLY', text: 'Book service' },
      { type: 'PHONE_NUMBER', text: 'Call workshop', phone_number: '+919876543210' },
    ],
  },
  // ── Events ───────────────────────────────────────────────────────────────
  {
    key: 'event_invitation', title: 'Event invitation', industry: 'events', category: 'MARKETING', language: 'en', templateType: 'standard',
    header: textHeader('You are invited'),
    body: 'Hi {{1}}, join us for {{2}} on {{3}} at {{4}}. Seats are limited, register now.',
    examples: ['Tanvi', 'the Diwali Expo', '29 Dec', 'City Convention Centre'],
    footer: 'Reply STOP to opt out',
    buttons: [{ type: 'URL', text: 'Register', url: 'https://example.com/register' }],
  },
  // ── Logistics ────────────────────────────────────────────────────────────
  {
    key: 'out_for_delivery', title: 'Out for delivery', industry: 'logistics', category: 'UTILITY', language: 'en', templateType: 'standard',
    header: none,
    body: 'Hi {{1}}, your package {{2}} is out for delivery and will reach you by {{3}} today.',
    examples: ['Aditi', 'AWB123456', '6 PM'],
    footer: '',
    buttons: [{ type: 'URL', text: 'Track package', url: 'https://example.com/track/{{1}}', example: 'AWB123456' }],
  },
  {
    key: 'delivery_completed', title: 'Delivery completed', industry: 'logistics', category: 'UTILITY', language: 'en', templateType: 'standard',
    header: none,
    body: 'Hi {{1}}, your package {{2}} was delivered at {{3}}. Thank you for choosing us.',
    examples: ['Yash', 'AWB123456', '4:15 PM'],
    footer: '',
    buttons: qr('Report an issue'),
  },
  // ── Professional services ────────────────────────────────────────────────
  {
    key: 'customer_support', title: 'Customer support', industry: 'services', category: 'UTILITY', language: 'en', templateType: 'standard',
    header: none,
    body: 'Hi {{1}}, your support ticket {{2}} has been created. Our team will get back to you shortly.',
    examples: ['Harsh', 'TCK-3390'],
    footer: '',
    buttons: [{ type: 'PHONE_NUMBER', text: 'Call support', phone_number: '+919876543210' }],
  },
  {
    key: 'consultation_reminder', title: 'Consultation reminder', industry: 'services', category: 'UTILITY', language: 'en', templateType: 'standard',
    header: none,
    body: 'Hi {{1}}, this is a reminder of your consultation with {{2}} on {{3}}. Please keep your documents ready.',
    examples: ['Rakesh', 'CA Verma', '26 Dec, 3 PM'],
    footer: '',
    buttons: qr('Confirm', 'Reschedule'),
  },
]

export function industryLabel(id: string): string {
  return LIBRARY_INDUSTRIES.find((i) => i.id === id)?.label ?? id
}

export function findLibraryTemplate(key: string): LibraryTemplate | undefined {
  return LIBRARY_TEMPLATES.find((t) => t.key === key)
}

export function searchLibrary(query: string, industry: string | 'all'): LibraryTemplate[] {
  const q = query.trim().toLowerCase()
  return LIBRARY_TEMPLATES.filter((t) => {
    if (industry !== 'all' && t.industry !== industry) return false
    if (!q) return true
    return [t.title, t.key, t.body, t.footer, industryLabel(t.industry)].some((s) => s.toLowerCase().includes(q))
  })
}

/** Builder draft pre-filled from a library template. */
export function libraryTemplateToDraft(t: LibraryTemplate): TemplateDraft {
  const d = emptyDraft()
  d.name = t.key
  d.category = t.category
  d.language = t.language
  d.templateType = t.templateType
  d.libraryKey = t.key
  if (t.templateType === 'otp') return d
  d.header = { ...d.header, ...t.header }
  d.body = { text: t.body, examples: resizeExamples(t.examples, variableCount(t.body)) }
  d.footer = { text: t.footer }
  d.buttons = t.buttons.map((b) => ({ ...b }))
  return d
}
