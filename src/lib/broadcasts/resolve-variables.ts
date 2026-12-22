/**
 * Shared utility for resolving broadcast template variables per contact.
 * Used by both the client-side hook (use-broadcast-sending.ts) and the
 * server-side campaign worker (lib/queue/campaign-worker.ts).
 *
 * NO 'use client' directive — safe to import from Node.js worker processes.
 *
 * `variables` holds body variables under numeric keys ("1", "2", …) and
 * header / button parameters under named keys ("header_1", "button_0", …;
 * see template-params.ts). resolveVariables returns the body parameters
 * only.
 */
import type { Contact } from '@/types'

export type VariableMapping =
  | { type: 'static'; value: string }
  | { type: 'field'; value: string }
  | { type: 'custom_field'; value: string }

/** Resolve one mapping for one contact ('' when nothing is available). */
export function resolveMapping(
  v: VariableMapping | undefined,
  contact: Contact,
  customValues?: Map<string, string>,
): string {
  if (!v) return ''
  if (v.type === 'static') return v.value ?? ''
  if (v.type === 'field') {
    const fieldMap: Record<string, string | undefined> = {
      name: contact.name,
      phone: contact.phone,
      email: contact.email,
      company: contact.company,
    }
    return fieldMap[v.value] ?? ''
  }
  return customValues?.get(v.value) ?? ''
}

/**
 * Resolve body variables for a single contact.
 * Returns an ordered array matching {{1}}, {{2}}, ... placeholder positions.
 */
export function resolveVariables(
  variables: Record<string, VariableMapping>,
  contact: Contact,
  customValues?: Map<string, string>,
): string[] {
  return Object.keys(variables)
    .filter((key) => /^\d+$/.test(key))
    .sort((a, b) => Number(a) - Number(b))
    .map((key) => resolveMapping(variables[key], contact, customValues))
}
