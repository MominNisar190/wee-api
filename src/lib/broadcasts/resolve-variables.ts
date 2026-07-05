/**
 * Shared utility for resolving broadcast template variables per contact.
 * Used by both the client-side hook (use-broadcast-sending.ts) and the
 * server-side campaign worker (lib/queue/campaign-worker.ts).
 *
 * NO 'use client' directive — safe to import from Node.js worker processes.
 */
import type { Contact } from '@/types'

export type VariableMapping =
  | { type: 'static'; value: string }
  | { type: 'field'; value: string }
  | { type: 'custom_field'; value: string }

/**
 * Resolve template variables for a single contact.
 * Returns an ordered array matching {{1}}, {{2}}, ... placeholder positions.
 */
export function resolveVariables(
  variables: Record<string, VariableMapping>,
  contact: Contact,
  customValues?: Map<string, string>,
): string[] {
  const keys = Object.keys(variables).sort((a, b) => {
    const an = Number(a)
    const bn = Number(b)
    if (Number.isFinite(an) && Number.isFinite(bn)) return an - bn
    return a.localeCompare(b)
  })

  return keys.map((key) => {
    const v = variables[key]
    if (v.type === 'static') return v.value

    if (v.type === 'field') {
      const fieldMap: Record<string, string | undefined> = {
        name: contact.name,
        phone: contact.phone,
        email: contact.email,
        company: contact.company,
      }
      return fieldMap[v.value] ?? ''
    }

    // custom_field
    return customValues?.get(v.value) ?? ''
  })
}
