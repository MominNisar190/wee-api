'use client'

import { useState, useEffect } from 'react'
import { toast } from 'sonner'
import {
  ArrowRight, Download, Loader2, Send, Info,
  CheckCircle2, XCircle, AlertCircle, Wifi, WifiOff,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { TemplateSelectTable } from '@/components/whatsapp-tools/template-select-table'
import {
  Dialog, DialogContent, DialogHeader, DialogTitle,
  DialogDescription, DialogFooter,
} from '@/components/ui/dialog'
import { cn } from '@/lib/utils'
import type { MetaTemplate, TransferResponse, TransferResult } from '@/types/whatsapp-tools'

interface ConnectedSource {
  waba_id: string
  phone_number_id: string
}

function tplKey(t: MetaTemplate) {
  return `${t.name}__${t.language}`
}

export default function TemplateTransferPage() {
  // ── Connected source state ──────────────────────────────────────────────────
  const [connectedSource, setConnectedSource] = useState<ConnectedSource | null>(null)
  const [sourceLoading, setSourceLoading] = useState(true)
  const [sourceError, setSourceError] = useState<string | null>(null)

  // ── Destination state ───────────────────────────────────────────────────────
  const [destToken, setDestToken] = useState('')
  const [destWabaId, setDestWabaId] = useState('')
  const [destValidating, setDestValidating] = useState(false)
  const [destValid, setDestValid] = useState<boolean | null>(null)
  const [destWabaName, setDestWabaName] = useState<string | null>(null)

  // ── Templates state ─────────────────────────────────────────────────────────
  const [templates, setTemplates] = useState<MetaTemplate[]>([])
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [loadingTemplates, setLoadingTemplates] = useState(false)

  // ── Transfer state ──────────────────────────────────────────────────────────
  const [transferring, setTransferring] = useState(false)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [fallbackEnabled, setFallbackEnabled] = useState(false)
  const [transferResult, setTransferResult] = useState<TransferResponse | null>(null)

  const selectedTemplates = templates.filter((t) => selected.has(tplKey(t)))
  const eligibleSelected = selectedTemplates.filter(
    (t) => t.status === 'APPROVED' &&
      ['GREEN', 'UNKNOWN'].includes((t.quality_score?.score ?? 'UNKNOWN').toUpperCase()),
  )
  const ineligibleSelected = selectedTemplates.filter((t) => !eligibleSelected.includes(t))

  // ── Load connected source on mount ──────────────────────────────────────────
  useEffect(() => {
    async function loadConnectedSource() {
      try {
        const res = await fetch('/api/whatsapp-tools/connected-source')
        const data = await res.json()
        if (data.connected) {
          setConnectedSource({ waba_id: data.waba_id, phone_number_id: data.phone_number_id })
        } else {
          setSourceError(data.error)
        }
      } catch {
        setSourceError('Failed to load connected account')
      } finally {
        setSourceLoading(false)
      }
    }
    loadConnectedSource()
  }, [])

  // ── Validate destination ────────────────────────────────────────────────────
  async function validateDestination() {
    if (!destToken.trim() || !destWabaId.trim()) {
      toast.error('Enter destination Access Token and WABA ID first')
      return
    }
    setDestValidating(true)
    setDestValid(null)
    setDestWabaName(null)
    try {
      const res = await fetch('/api/whatsapp-tools/validate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ access_token: destToken.trim(), waba_id: destWabaId.trim() }),
      })
      const data = await res.json()
      if (data.valid) {
        setDestValid(true)
        setDestWabaName(data.waba_name)
        toast.success('Destination WABA validated')
      } else {
        setDestValid(false)
        toast.error(`Validation failed: ${data.error}`)
      }
    } catch (err) {
      setDestValid(false)
      toast.error(`Validation error: ${err instanceof Error ? err.message : 'Unknown'}`)
    } finally {
      setDestValidating(false)
    }
  }

  // ── Load templates from connected source ────────────────────────────────────
  async function loadTemplates() {
    setLoadingTemplates(true)
    setTemplates([])
    setSelected(new Set())
    setTransferResult(null)
    try {
      const res = await fetch('/api/whatsapp-tools/templates/fetch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ use_connected_source: true }),
      })
      if (!res.ok) {
        const data = await res.json()
        throw new Error(data.error ?? `HTTP ${res.status}`)
      }
      const data = await res.json()
      setTemplates(data.templates ?? [])
      toast.success(`Loaded ${data.total} template(s)`)
    } catch (err) {
      toast.error(`Failed to load templates: ${err instanceof Error ? err.message : 'Unknown'}`)
    } finally {
      setLoadingTemplates(false)
    }
  }

  // ── Execute transfer ────────────────────────────────────────────────────────
  async function executeTransfer() {
    setTransferring(true)
    setConfirmOpen(false)
    setTransferResult(null)
    try {
      const payload = selectedTemplates.map((t) => ({
        id: t.id,
        name: t.name,
        category: t.category,
        language: t.language,
        status: t.status,
        quality_score: t.quality_score?.score ?? 'UNKNOWN',
        components: t.components,
      }))

      const res = await fetch('/api/whatsapp-tools/transfer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          use_connected_source: true,
          destination_access_token: destToken.trim(),
          destination_waba_id: destWabaId.trim(),
          templates: payload,
          fallback_for_ineligible: fallbackEnabled,
        }),
      })

      if (!res.ok) {
        const data = await res.json()
        throw new Error(data.error ?? `HTTP ${res.status}`)
      }

      const data: TransferResponse = await res.json()
      setTransferResult(data)

      if (data.migrated > 0 && data.failed === 0) {
        toast.success(`${data.migrated} template(s) migrated with approved status preserved`)
      } else if (data.submitted > 0 && data.failed === 0) {
        toast.success(`${data.submitted} template(s) submitted for review`)
      } else if (data.successful > 0) {
        toast.success(`${data.successful} succeeded, ${data.failed} failed`)
      } else {
        toast.error(`Transfer failed for all ${data.total} template(s)`)
      }
      setSelected(new Set())
    } catch (err) {
      toast.error(`Transfer failed: ${err instanceof Error ? err.message : 'Unknown'}`)
    } finally {
      setTransferring(false)
    }
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div>
        <h1 className="text-2xl font-bold text-white">WhatsApp Template Transfer</h1>
        <p className="mt-1 text-sm text-slate-400">
          Transfer templates from your connected WhatsApp account to another WABA.
        </p>
      </div>

      {/* Info banner */}
      <div className="rounded-xl border border-blue-500/20 bg-blue-500/5 px-4 py-3 flex gap-3">
        <Info className="h-4 w-4 text-blue-400 mt-0.5 shrink-0" />
        <p className="text-xs text-blue-300">
          Eligible templates (APPROVED + GREEN/UNKNOWN quality) use Meta&apos;s Migration API — approved status is preserved.
          Both WABAs must be under the same Meta Business Manager.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* ── Source: Connected Account ─────────────────────────────────────── */}
        <div className="rounded-2xl border border-blue-500/20 bg-gradient-to-b from-blue-500/10 to-transparent bg-slate-900 p-6 space-y-4">
          <div className="flex items-center gap-2.5">
            <span className="rounded-full border border-blue-500/20 bg-blue-500/10 px-2.5 py-0.5 text-xs font-semibold uppercase tracking-wide text-blue-400">
              Source
            </span>
            <h3 className="text-sm font-semibold text-white">Connected WhatsApp Account</h3>
          </div>

          {sourceLoading ? (
            <div className="flex items-center gap-2 text-slate-400 text-sm">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading connected account…
            </div>
          ) : sourceError ? (
            <div className="rounded-xl border border-red-500/20 bg-red-500/5 px-4 py-3 flex gap-2">
              <WifiOff className="h-4 w-4 text-red-400 shrink-0 mt-0.5" />
              <div>
                <p className="text-xs font-semibold text-red-300">No connected account</p>
                <p className="text-xs text-red-400/80 mt-0.5">{sourceError}</p>
                <a href="/settings?tab=whatsapp" className="text-xs text-primary underline mt-1 inline-block">
                  Connect in Settings →
                </a>
              </div>
            </div>
          ) : connectedSource ? (
            <div className="space-y-3">
              <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/5 px-4 py-3 flex gap-2">
                <Wifi className="h-4 w-4 text-emerald-400 shrink-0 mt-0.5" />
                <div>
                  <p className="text-xs font-semibold text-emerald-300">Connected</p>
                  <p className="text-xs text-emerald-400/80 mt-0.5 font-mono">
                    WABA ID: {connectedSource.waba_id}
                  </p>
                </div>
              </div>
              <p className="text-xs text-slate-500">
                Token is loaded securely from your saved settings — never exposed to the browser.
              </p>
            </div>
          ) : null}
        </div>

        {/* ── Destination ───────────────────────────────────────────────────── */}
        <div className="rounded-2xl border border-emerald-500/20 bg-gradient-to-b from-emerald-500/10 to-transparent bg-slate-900 p-6 space-y-4">
          <div className="flex items-center justify-between gap-2.5">
            <div className="flex items-center gap-2.5">
              <span className="rounded-full border border-emerald-500/20 bg-emerald-500/10 px-2.5 py-0.5 text-xs font-semibold uppercase tracking-wide text-emerald-400">
                Destination
              </span>
              <h3 className="text-sm font-semibold text-white">Target WhatsApp Business Account</h3>
            </div>
            {destValid === true && (
              <div className="flex items-center gap-1 text-emerald-400 text-xs">
                <CheckCircle2 className="h-3.5 w-3.5" />
                {destWabaName ?? 'Valid'}
              </div>
            )}
            {destValid === false && (
              <div className="flex items-center gap-1 text-red-400 text-xs">
                <XCircle className="h-3.5 w-3.5" /> Invalid
              </div>
            )}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="dest-token" className="text-xs font-medium text-slate-300">
              Access Token <span className="text-red-400">*</span>
            </Label>
            <Input
              id="dest-token"
              type="password"
              value={destToken}
              onChange={(e) => { setDestToken(e.target.value); setDestValid(null) }}
              placeholder="EAAxxxxxxxxxxxxxxxxxxxxxxx..."
              disabled={transferring}
              autoComplete="off"
              className="bg-slate-800 border-slate-700 text-white placeholder:text-slate-500 font-mono text-xs"
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="dest-waba" className="text-xs font-medium text-slate-300">
              WABA ID <span className="text-red-400">*</span>
            </Label>
            <Input
              id="dest-waba"
              type="text"
              value={destWabaId}
              onChange={(e) => { setDestWabaId(e.target.value); setDestValid(null) }}
              placeholder="1234567890123456"
              disabled={transferring}
              autoComplete="off"
              className="bg-slate-800 border-slate-700 text-white placeholder:text-slate-500 font-mono text-xs"
            />
            <p className="text-[11px] text-slate-500">
              WhatsApp Business Account ID from Meta Business Manager.
            </p>
          </div>

          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={validateDestination}
            disabled={transferring || destValidating || !destToken.trim() || !destWabaId.trim()}
            className="border-slate-700 text-slate-300 hover:bg-slate-800 hover:text-white w-full"
          >
            {destValidating ? (
              <><Loader2 className="h-3.5 w-3.5 animate-spin" /> Validating…</>
            ) : 'Validate Destination Account'}
          </Button>
        </div>
      </div>

      {/* Load Templates button */}
      <div className="flex justify-center">
        <Button
          onClick={loadTemplates}
          disabled={loadingTemplates || transferring || !connectedSource}
          className="bg-primary text-primary-foreground hover:bg-primary/90 gap-2"
        >
          {loadingTemplates ? (
            <><Loader2 className="h-4 w-4 animate-spin" /> Loading Templates…</>
          ) : (
            <><Download className="h-4 w-4" /> Load Source Templates</>
          )}
        </Button>
      </div>

      {/* Template table */}
      {templates.length > 0 && (
        <TemplateSelectTable
          templates={templates}
          selected={selected}
          onSelectionChange={setSelected}
          disabled={transferring}
        />
      )}

      {/* Transfer bar */}
      {templates.length > 0 && selected.size > 0 && (
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={fallbackEnabled}
              onChange={(e) => setFallbackEnabled(e.target.checked)}
              disabled={transferring}
              className="accent-primary"
            />
            <span className="text-xs text-slate-400">
              Use standard creation for ineligible templates
              <span className="ml-1 text-slate-500">(requires Meta review)</span>
            </span>
          </label>
          <div className="flex items-center gap-3">
            <p className="text-xs text-slate-400">
              {selected.size} selected —{' '}
              <span className="text-emerald-400">{eligibleSelected.length} eligible for migration</span>
              {ineligibleSelected.length > 0 && (
                <span className="text-amber-400">, {ineligibleSelected.length} ineligible</span>
              )}
            </p>
            <Button
              onClick={() => setConfirmOpen(true)}
              disabled={transferring || !destToken.trim() || !destWabaId.trim()}
              className="bg-primary text-primary-foreground hover:bg-primary/90 gap-2"
            >
              {transferring ? (
                <><Loader2 className="h-4 w-4 animate-spin" /> Transferring…</>
              ) : (
                <><Send className="h-4 w-4" /> Transfer Selected Templates</>
              )}
            </Button>
          </div>
        </div>
      )}

      {/* Results */}
      {transferResult && (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[
              { label: 'Migrated', value: transferResult.migrated, color: 'text-emerald-400', desc: 'Approved status preserved' },
              { label: 'Submitted', value: transferResult.submitted, color: 'text-blue-400', desc: 'Requires Meta review' },
              { label: 'Failed', value: transferResult.failed, color: 'text-red-400', desc: 'See details below' },
              { label: 'Skipped', value: transferResult.skipped, color: 'text-amber-400', desc: 'Already exists / ineligible' },
            ].map((c) => (
              <div key={c.label} className="rounded-xl border border-slate-800 bg-slate-900 px-4 py-3 text-center">
                <p className={cn('text-2xl font-bold tabular-nums', c.color)}>{c.value}</p>
                <p className="text-xs font-medium text-white mt-0.5">{c.label}</p>
                <p className="text-[10px] text-slate-500 mt-0.5">{c.desc}</p>
              </div>
            ))}
          </div>

          {transferResult.meta_limitation_note && (
            <div className="rounded-xl border border-amber-500/20 bg-amber-500/5 px-4 py-3 flex gap-2">
              <AlertCircle className="h-4 w-4 text-amber-400 mt-0.5 shrink-0" />
              <p className="text-xs text-amber-300">{transferResult.meta_limitation_note}</p>
            </div>
          )}

          <h2 className="text-sm font-semibold text-white">Per-Template Results</h2>
          <div className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-900">
            <table className="min-w-full text-xs">
              <thead>
                <tr className="border-b border-slate-800">
                  <th className="px-3 py-2.5 text-left font-medium text-slate-400">Template</th>
                  <th className="px-3 py-2.5 text-left font-medium text-slate-400 hidden sm:table-cell">Language</th>
                  <th className="px-3 py-2.5 text-left font-medium text-slate-400">Source</th>
                  <th className="px-3 py-2.5 text-left font-medium text-slate-400">Method</th>
                  <th className="px-3 py-2.5 text-left font-medium text-slate-400">Dest. Status</th>
                  <th className="px-3 py-2.5 text-left font-medium text-slate-400">Result</th>
                </tr>
              </thead>
              <tbody>
                {transferResult.results.map((r: TransferResult, i: number) => (
                  <tr key={i} className="border-b border-slate-800/60 hover:bg-slate-800/30">
                    <td className="px-3 py-2 font-mono text-slate-200 max-w-[150px] truncate">{r.name}</td>
                    <td className="px-3 py-2 font-mono text-slate-400 hidden sm:table-cell">{r.language}</td>
                    <td className="px-3 py-2">
                      <span className="rounded-full border border-emerald-500/20 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold uppercase text-emerald-400">
                        {r.source_status}
                      </span>
                    </td>
                    <td className="px-3 py-2">
                      {r.migration_path === 'migrate_api' && (
                        <span className="rounded-full border border-emerald-500/20 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-400">Migration API</span>
                      )}
                      {r.migration_path === 'standard_api' && (
                        <span className="rounded-full border border-blue-500/20 bg-blue-500/10 px-2 py-0.5 text-[10px] font-semibold text-blue-400">Standard API</span>
                      )}
                      {(r.migration_path === 'skipped' || r.migration_path === 'failed') && (
                        <span className="text-slate-500 text-[10px]">—</span>
                      )}
                    </td>
                    <td className="px-3 py-2">
                      {r.meta_review_status ? (
                        <span className={cn(
                          'rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase',
                          r.meta_review_status === 'APPROVED'
                            ? 'border-emerald-500/20 bg-emerald-500/10 text-emerald-400'
                            : r.meta_review_status === 'REJECTED'
                            ? 'border-red-500/20 bg-red-500/10 text-red-400'
                            : 'border-amber-500/20 bg-amber-500/10 text-amber-400',
                        )}>
                          {r.meta_review_status}
                        </span>
                      ) : <span className="text-slate-500">—</span>}
                    </td>
                    <td className="px-3 py-2">
                      {(r.transfer_status === 'migrated' || r.transfer_status === 'submitted') && (
                        <span className="flex items-center gap-1 text-emerald-400">
                          <CheckCircle2 className="h-3 w-3" />
                          {r.transfer_status === 'migrated' ? 'Migrated' : 'Submitted'}
                        </span>
                      )}
                      {r.transfer_status === 'skipped' && (
                        <span className="text-amber-400 text-[10px]" title={r.error_message}>⟳ Skipped</span>
                      )}
                      {r.transfer_status === 'failed' && (
                        <span className="flex items-center gap-1 text-red-400" title={r.error_message}>
                          <XCircle className="h-3 w-3" />
                          <span className="max-w-[120px] truncate">{r.error_message ?? 'Failed'}</span>
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Confirm dialog */}
      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent className="bg-slate-900 border-slate-700 sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-white flex items-center gap-2">
              <ArrowRight className="h-5 w-5 text-primary" />
              Confirm Template Transfer
            </DialogTitle>
            <DialogDescription className="text-slate-400">
              Transferring <span className="font-semibold text-white">{selected.size} template(s)</span>{' '}
              from your connected WABA{' '}
              <span className="font-mono text-xs text-white">{connectedSource?.waba_id}</span>{' '}
              to <span className="font-mono text-xs text-white">{destWabaId}</span>.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2 text-xs px-1">
            {eligibleSelected.length > 0 && (
              <div className="rounded-lg border border-emerald-500/20 bg-emerald-500/5 px-3 py-2">
                <p className="font-semibold text-emerald-300">
                  ✓ {eligibleSelected.length} eligible — Migration API (approved status preserved)
                </p>
              </div>
            )}
            {ineligibleSelected.length > 0 && (
              <div className="rounded-lg border border-amber-500/20 bg-amber-500/5 px-3 py-2">
                <p className="font-semibold text-amber-300">
                  ⚠ {ineligibleSelected.length} ineligible —{' '}
                  {fallbackEnabled ? 'standard creation (requires Meta review)' : 'will be skipped'}
                </p>
              </div>
            )}
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setConfirmOpen(false)} disabled={transferring}
              className="border-slate-700 text-slate-300 hover:bg-slate-800">
              Cancel
            </Button>
            <Button onClick={executeTransfer} disabled={transferring}
              className="bg-primary text-primary-foreground hover:bg-primary/90">
              {transferring ? (
                <><Loader2 className="h-4 w-4 animate-spin" /> Transferring…</>
              ) : (
                <><Send className="h-4 w-4" /> Confirm Transfer</>
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
