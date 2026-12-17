'use client'

import { useMemo, useState } from 'react'
import { Search, CheckSquare, Square, ChevronDown, ChevronUp, Info } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import type { MetaTemplate } from '@/types/whatsapp-tools'

interface TemplateSelectTableProps {
  templates: MetaTemplate[]
  selected: Set<string>
  onSelectionChange: (selected: Set<string>) => void
  showOnlyApproved?: boolean
  disabled?: boolean
}

type SortKey = 'name' | 'category' | 'language' | 'status'
type SortDir = 'asc' | 'desc'

function statusBadge(status: string) {
  const map: Record<string, string> = {
    APPROVED: 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20',
    PENDING: 'bg-amber-500/10 text-amber-400 border-amber-500/20',
    IN_APPEAL: 'bg-amber-500/10 text-amber-400 border-amber-500/20',
    REJECTED: 'bg-red-500/10 text-red-400 border-red-500/20',
    PAUSED: 'bg-slate-500/10 text-slate-400 border-slate-500/20',
    DISABLED: 'bg-red-500/10 text-red-400 border-red-500/20',
  }
  return map[status] ?? 'bg-slate-500/10 text-slate-400 border-slate-500/20'
}

function categoryBadge(category: string) {
  const map: Record<string, string> = {
    MARKETING: 'bg-purple-500/10 text-purple-400 border-purple-500/20',
    UTILITY: 'bg-blue-500/10 text-blue-400 border-blue-500/20',
    AUTHENTICATION: 'bg-orange-500/10 text-orange-400 border-orange-500/20',
  }
  return map[category?.toUpperCase()] ?? 'bg-slate-500/10 text-slate-400 border-slate-500/20'
}

function qualityBadge(score: string) {
  const map: Record<string, string> = {
    GREEN: 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20',
    YELLOW: 'bg-yellow-500/10 text-yellow-400 border-yellow-500/20',
    RED: 'bg-red-500/10 text-red-400 border-red-500/20',
    UNKNOWN: 'bg-slate-500/10 text-slate-400 border-slate-500/20',
  }
  return map[score?.toUpperCase()] ?? 'bg-slate-500/10 text-slate-400 border-slate-500/20'
}

/** Returns true if this template is eligible for Meta's migration API */
function isMigrationEligible(t: MetaTemplate): boolean {
  if (t.status !== 'APPROVED') return false
  const qs = (t.quality_score?.score ?? 'UNKNOWN').toUpperCase()
  return qs === 'GREEN' || qs === 'UNKNOWN'
}

function componentSummary(components?: MetaTemplate['components']): string {
  if (!components || components.length === 0) return '—'
  return components.map((c) => c.type).join(', ')
}

function tplKey(t: MetaTemplate) {
  return `${t.name}__${t.language}`
}

export function TemplateSelectTable({
  templates,
  selected,
  onSelectionChange,
  showOnlyApproved = true,
  disabled = false,
}: TemplateSelectTableProps) {
  const [search, setSearch] = useState('')
  const [filterApproved, setFilterApproved] = useState(showOnlyApproved)
  const [sort, setSort] = useState<{ key: SortKey; dir: SortDir }>({ key: 'name', dir: 'asc' })

  const filtered = useMemo(() => {
    let list = templates
    if (filterApproved) list = list.filter((t) => t.status === 'APPROVED')
    if (search.trim()) {
      const q = search.toLowerCase()
      list = list.filter(
        (t) =>
          t.name.toLowerCase().includes(q) ||
          t.category.toLowerCase().includes(q) ||
          t.language.toLowerCase().includes(q),
      )
    }
    list = [...list].sort((a, b) => {
      const av = (a[sort.key as keyof MetaTemplate] as string) ?? ''
      const bv = (b[sort.key as keyof MetaTemplate] as string) ?? ''
      return sort.dir === 'asc' ? av.localeCompare(bv) : bv.localeCompare(av)
    })
    return list
  }, [templates, filterApproved, search, sort])

  const eligibleCount = useMemo(
    () => filtered.filter(isMigrationEligible).length,
    [filtered],
  )

  const allFilteredKeys = useMemo(() => filtered.map(tplKey), [filtered])
  const allSelected =
    allFilteredKeys.length > 0 && allFilteredKeys.every((k) => selected.has(k))
  const someSelected = !allSelected && allFilteredKeys.some((k) => selected.has(k))

  function toggleAll() {
    const next = new Set(selected)
    if (allSelected) allFilteredKeys.forEach((k) => next.delete(k))
    else allFilteredKeys.forEach((k) => next.add(k))
    onSelectionChange(next)
  }

  function toggleOne(t: MetaTemplate) {
    const k = tplKey(t)
    const next = new Set(selected)
    if (next.has(k)) next.delete(k)
    else next.add(k)
    onSelectionChange(next)
  }

  function handleSort(key: SortKey) {
    setSort((prev) =>
      prev.key === key
        ? { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' }
        : { key, dir: 'asc' },
    )
  }

  function SortIcon({ col }: { col: SortKey }) {
    if (sort.key !== col) return <ChevronDown className="h-3 w-3 opacity-30" />
    return sort.dir === 'asc' ? (
      <ChevronUp className="h-3 w-3 text-primary" />
    ) : (
      <ChevronDown className="h-3 w-3 text-primary" />
    )
  }

  return (
    <div className="flex flex-col gap-3">
      {/* Migration eligibility summary */}
      {filtered.length > 0 && (
        <div className="flex items-start gap-2 rounded-xl border border-blue-500/20 bg-blue-500/5 px-3 py-2.5">
          <Info className="h-3.5 w-3.5 text-blue-400 mt-0.5 shrink-0" />
          <p className="text-xs text-blue-300">
            <span className="font-semibold">{eligibleCount} of {filtered.length}</span> shown templates are eligible for Meta&apos;s official Migration API
            (APPROVED + GREEN/UNKNOWN quality). These will migrate with their approved status preserved.
            {filtered.length - eligibleCount > 0 && (
              <span className="text-blue-400/80">
                {' '}The remaining {filtered.length - eligibleCount} will be skipped or use the standard creation API (requires Meta review).
              </span>
            )}
          </p>
        </div>
      )}

      {/* Toolbar */}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative flex-1 max-w-xs">
          <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
          <Input
            type="search"
            placeholder="Search templates…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            disabled={disabled}
            className="pl-8 bg-slate-800 border-slate-700 text-white placeholder:text-slate-500 h-8 text-xs"
          />
        </div>
        <div className="flex items-center gap-2">
          <label className="flex items-center gap-1.5 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={filterApproved}
              onChange={(e) => setFilterApproved(e.target.checked)}
              disabled={disabled}
              className="accent-primary"
            />
            <span className="text-xs text-slate-400">Approved only</span>
          </label>
          <span className="text-xs text-slate-500 tabular-nums">
            {selected.size} selected / {filtered.length} shown
          </span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => onSelectionChange(new Set())}
            disabled={disabled || selected.size === 0}
            className="h-7 text-xs text-slate-400 hover:text-white px-2"
          >
            Clear
          </Button>
        </div>
      </div>

      {/* Table */}
      <div className="overflow-x-auto rounded-xl border border-slate-800">
        <table className="min-w-full text-xs">
          <thead>
            <tr className="border-b border-slate-800 bg-slate-900/80">
              <th className="w-10 px-3 py-2.5 text-left">
                <button
                  type="button"
                  onClick={toggleAll}
                  disabled={disabled || filtered.length === 0}
                  aria-label="Select all"
                  className="text-slate-400 hover:text-white transition-colors disabled:opacity-30"
                >
                  {allSelected ? (
                    <CheckSquare className="h-4 w-4 text-primary" />
                  ) : someSelected ? (
                    <div className="h-4 w-4 rounded border-2 border-primary bg-primary/30" />
                  ) : (
                    <Square className="h-4 w-4" />
                  )}
                </button>
              </th>
              {(['name', 'category', 'language', 'status'] as SortKey[]).map((col) => (
                <th
                  key={col}
                  className="px-3 py-2.5 text-left font-medium text-slate-400 cursor-pointer select-none hover:text-white capitalize"
                  onClick={() => handleSort(col)}
                >
                  <span className="inline-flex items-center gap-1">
                    {col}
                    <SortIcon col={col} />
                  </span>
                </th>
              ))}
              <th className="px-3 py-2.5 text-left font-medium text-slate-400">Quality</th>
              <th className="px-3 py-2.5 text-left font-medium text-slate-400">Migration</th>
            </tr>
          </thead>
          <tbody>
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-4 py-10 text-center text-slate-500">
                  {templates.length === 0
                    ? 'Load source templates to see them here.'
                    : 'No templates match your search.'}
                </td>
              </tr>
            ) : (
              filtered.map((tpl) => {
                const key = tplKey(tpl)
                const isSelected = selected.has(key)
                const eligible = isMigrationEligible(tpl)
                const qs = tpl.quality_score?.score ?? 'UNKNOWN'

                return (
                  <tr
                    key={key}
                    onClick={() => !disabled && toggleOne(tpl)}
                    className={cn(
                      'border-b border-slate-800/60 transition-colors',
                      isSelected
                        ? 'bg-primary/5 hover:bg-primary/10'
                        : 'hover:bg-slate-800/40',
                      disabled ? 'pointer-events-none opacity-50' : 'cursor-pointer',
                    )}
                  >
                    <td className="px-3 py-2.5">
                      {isSelected ? (
                        <CheckSquare className="h-4 w-4 text-primary" />
                      ) : (
                        <Square className="h-4 w-4 text-slate-500" />
                      )}
                    </td>
                    <td
                      className="px-3 py-2.5 font-mono text-slate-200 max-w-[180px] truncate"
                      title={tpl.name}
                    >
                      {tpl.name}
                    </td>
                    <td className="px-3 py-2.5">
                      <span
                        className={cn(
                          'rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase',
                          categoryBadge(tpl.category),
                        )}
                      >
                        {tpl.category}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 font-mono text-slate-300">{tpl.language}</td>
                    <td className="px-3 py-2.5">
                      <span
                        className={cn(
                          'rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase',
                          statusBadge(tpl.status),
                        )}
                      >
                        {tpl.status}
                      </span>
                    </td>
                    <td className="px-3 py-2.5">
                      <span
                        className={cn(
                          'rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase',
                          qualityBadge(qs),
                        )}
                      >
                        {qs}
                      </span>
                    </td>
                    <td className="px-3 py-2.5">
                      {eligible ? (
                        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-400">
                          ✓ Eligible
                        </span>
                      ) : (
                        <span
                          className="inline-flex items-center gap-1 rounded-full border border-slate-600 bg-slate-800 px-2 py-0.5 text-[10px] font-semibold text-slate-500"
                          title={`Status: ${tpl.status}, Quality: ${qs}. Requires APPROVED + GREEN/UNKNOWN`}
                        >
                          ✗ Ineligible
                        </span>
                      )}
                    </td>
                  </tr>
                )
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  )
}
