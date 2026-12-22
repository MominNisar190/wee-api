/**
 * Header and button parameters a template needs at send time, besides the
 * body variables. Meta rejects a send with #131008 "Required parameter is
 * missing" when any of these is omitted:
 *
 *   - TEXT header with {{1}}            → header parameter
 *   - URL button whose url has {{1}}    → button parameter (sub_type url)
 *   - COPY_CODE button                  → button parameter (sub_type copy_code)
 *
 * Values are stored in broadcasts.template_variables next to the body
 * variables, under named keys so they never mix with "1", "2", …:
 *   header_1, button_<index>
 *
 * NO 'use client' directive — used by the browser and the worker.
 */
import type { Contact } from '@/types'
import { resolveMapping, type VariableMapping } from './resolve-variables'

export type ExtraParamKind = 'header_text' | 'url' | 'copy_code'

export interface ExtraParam {
  key: string
  kind: ExtraParamKind
  /** Button position in the template (Meta's `index`). */
  index?: number
  label: string
  /** URL buttons: the fixed part before {{1}}, for display. */
  urlPrefix?: string
  /** Copy-code buttons: the code from the approved template, used when no value is mapped. */
  defaultValue?: string
}

export interface TemplateButtonParam {
  index: number
  subType: 'url' | 'copy_code'
  value: string
}

interface TemplateLike {
  components?: unknown
  header_type?: string | null
  header_content?: string | null
  buttons?: unknown
}

interface RawButton {
  type?: string
  text?: string
  url?: string
  example?: string | string[]
}

function headerText(t: TemplateLike): string | null {
  if (Array.isArray(t.components)) {
    const h = (t.components as { type?: string; format?: string; text?: string }[]).find((c) => c.type === 'HEADER')
    if (h && (h.format ?? 'TEXT').toUpperCase() === 'TEXT') return h.text ?? null
    return null
  }
  return (t.header_type ?? '').toLowerCase() === 'text' ? t.header_content ?? null : null
}

function buttons(t: TemplateLike): RawButton[] {
  if (Array.isArray(t.components)) {
    const b = (t.components as { type?: string; buttons?: RawButton[] }[]).find((c) => c.type === 'BUTTONS')
    if (b?.buttons) return b.buttons
  }
  return Array.isArray(t.buttons) ? (t.buttons as RawButton[]) : []
}

export function templateExtraParams(t: TemplateLike): ExtraParam[] {
  const out: ExtraParam[] = []
  const ht = headerText(t)
  if (ht && /\{\{1\}\}/.test(ht)) {
    out.push({ key: 'header_1', kind: 'header_text', label: 'Header {{1}}' })
  }
  buttons(t).forEach((b, index) => {
    const type = (b.type ?? '').toUpperCase()
    if (type === 'URL' && /\{\{1\}\}/.test(b.url ?? '')) {
      out.push({
        key: `button_${index}`,
        kind: 'url',
        index,
        label: `Button “${b.text ?? 'Website'}” URL {{1}}`,
        urlPrefix: (b.url ?? '').slice(0, (b.url ?? '').indexOf('{{1}}')),
      })
    } else if (type === 'COPY_CODE') {
      const ex = Array.isArray(b.example) ? b.example[0] : b.example
      out.push({ key: `button_${index}`, kind: 'copy_code', index, label: 'Copy offer code', defaultValue: ex ?? '' })
    }
  })
  return out
}

export interface ResolvedExtraParams {
  headerText?: string
  buttonParams: TemplateButtonParam[]
  /** Labels of required parameters that resolved to an empty value. */
  missing: string[]
}

export function resolveExtraParams(
  params: ExtraParam[],
  variables: Record<string, VariableMapping>,
  contact: Contact,
  customValues?: Map<string, string>,
): ResolvedExtraParams {
  const out: ResolvedExtraParams = { buttonParams: [], missing: [] }
  for (const p of params) {
    let value = resolveMapping(variables[p.key], contact, customValues).trim()
    if (!value && p.kind === 'copy_code') value = (p.defaultValue ?? '').trim()
    if (!value) {
      out.missing.push(p.label)
      continue
    }
    if (p.kind === 'header_text') out.headerText = value
    else out.buttonParams.push({ index: p.index!, subType: p.kind, value })
  }
  return out
}

/** Whether a mapping has been filled in (for UI validation). */
export function isMapped(p: ExtraParam, mapping: VariableMapping | undefined): boolean {
  if (p.kind === 'copy_code' && p.defaultValue) return true
  return !!mapping?.value?.trim()
}
