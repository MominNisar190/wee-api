/**
 * Positional template variables: {{1}}, {{2}}, …
 */

const PLACEHOLDER = /\{\{(\d+)\}\}/g
const ANY_BRACES = /\{\{([^{}]*)\}\}/g

/** Variable numbers in order of appearance (may contain duplicates). */
export function extractVariables(text: string): number[] {
  return [...(text ?? '').matchAll(PLACEHOLDER)].map((m) => Number(m[1]))
}

/** Highest variable number used, 0 when none. */
export function variableCount(text: string): number {
  const vars = extractVariables(text)
  return vars.length ? Math.max(...vars) : 0
}

/** Next variable number to insert. */
export function nextVariable(text: string): number {
  return variableCount(text) + 1
}

/**
 * Structural problems with the placeholders in `text`, phrased for the user.
 * `allowEdges` relaxes the start/end rule (it only applies to bodies).
 */
export function variableProblems(text: string, opts: { allowEdges?: boolean } = {}): string[] {
  const problems: string[] = []
  const src = text ?? ''

  for (const m of src.matchAll(ANY_BRACES)) {
    if (!/^\d+$/.test(m[1])) {
      problems.push(`"{{${m[1]}}}" is not a valid variable — use {{1}}, {{2}}, …`)
    }
  }
  const opens = (src.match(/\{\{/g) ?? []).length
  const closes = (src.match(/\}\}/g) ?? []).length
  if (opens !== closes) problems.push('Every variable needs both {{ and }}.')

  const vars = extractVariables(src)
  if (vars.length) {
    const unique = [...new Set(vars)].sort((a, b) => a - b)
    const expected = unique.map((_, i) => i + 1)
    if (unique.some((n, i) => n !== expected[i])) {
      problems.push(
        `Variables must be numbered in sequence starting at {{1}} (found ${unique.map((n) => `{{${n}}}`).join(', ')}).`,
      )
    }
    if (!opts.allowEdges) {
      const trimmed = src.trim()
      if (/^\{\{\d+\}\}/.test(trimmed)) problems.push('The text cannot start with a variable.')
      if (/\{\{\d+\}\}$/.test(trimmed)) problems.push('The text cannot end with a variable — finish the sentence after the last variable.')
    }
  }
  return problems
}

/** Text words outside placeholders — used for Meta's variable-density rule. */
export function plainWordCount(text: string): number {
  return (text ?? '').replace(PLACEHOLDER, ' ').split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length
}

/** Replace {{n}} with examples (or leave the placeholder when missing). */
export function fillVariables(text: string, examples: string[]): string {
  return (text ?? '').replace(PLACEHOLDER, (whole, n: string) => {
    const v = examples[Number(n) - 1]
    return v && v.trim() ? v : whole
  })
}

/** Resize an examples array to `count` entries, keeping existing values. */
export function resizeExamples(examples: string[], count: number): string[] {
  const out = examples.slice(0, count)
  while (out.length < count) out.push('')
  return out
}
