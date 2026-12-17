'use client'

import { useEffect, useState, useCallback } from 'react'
import { toast } from 'sonner'
import {
  Clock,
  Loader2,
  CheckCircle2,
  XCircle,
  AlertCircle,
  RefreshCw,
  ArrowRight,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { cn } from '@/lib/utils'
import type { TransferRequest, TransferItem } from '@/types/whatsapp-tools'

function StatusBadge({ status }: { status: TransferRequest['status'] }) {
  const map: Record<TransferRequest['status'], { label: string; classes: string; icon: React.ReactNode }> = {
    pending: {
      label: 'Pending',
      classes: 'bg-amber-500/10 text-amber-400 border-amber-500/20',
      icon: <Clock className="h-3 w-3" />,
    },
    in_progress: {
      label: 'In Progress',
      classes: 'bg-blue-500/10 text-blue-400 border-blue-500/20',
      icon: <Loader2 className="h-3 w-3 animate-spin" />,
    },
    completed: {
      label: 'Completed',
      classes: 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20',
      icon: <CheckCircle2 className="h-3 w-3" />,
    },
    partial: {
      label: 'Partial',
      classes: 'bg-orange-500/10 text-orange-400 border-orange-500/20',
      icon: <AlertCircle className="h-3 w-3" />,
    },
    failed: {
      label: 'Failed',
      classes: 'bg-red-500/10 text-red-400 border-red-500/20',
      icon: <XCircle className="h-3 w-3" />,
    },
  }
  const s = map[status] ?? map.failed
  return (
    <span className={cn('inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium', s.classes)}>
      {s.icon}
      {s.label}
    </span>
  )
}

function ItemStatusBadge({ status }: { status: TransferItem['transfer_status'] }) {
  const map: Record<TransferItem['transfer_status'], { label: string; classes: string }> = {
    pending: { label: 'Pending', classes: 'bg-slate-500/10 text-slate-400 border-slate-500/20' },
    submitted: { label: 'Submitted', classes: 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20' },
    skipped: { label: 'Skipped', classes: 'bg-amber-500/10 text-amber-400 border-amber-500/20' },
    failed: { label: 'Failed', classes: 'bg-red-500/10 text-red-400 border-red-500/20' },
  }
  const s = map[status] ?? map.pending
  return (
    <span className={cn('inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium', s.classes)}>
      {s.label}
    </span>
  )
}

interface DetailDialogProps {
  request: TransferRequest
  onClose: () => void
}

function DetailDialog({ request, onClose }: DetailDialogProps) {
  const [items, setItems] = useState<TransferItem[]>([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    async function fetch_() {
      try {
        const res = await fetch(`/api/whatsapp-tools/history/${request.id}`)
        const data = await res.json()
        setItems(data.items ?? [])
      } catch {
        toast.error('Failed to load transfer details')
      } finally {
        setLoading(false)
      }
    }
    fetch_()
  }, [request.id])

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="bg-slate-900 border-slate-700 sm:max-w-2xl max-h-[80vh] flex flex-col">
        <DialogHeader className="shrink-0">
          <DialogTitle className="text-white flex items-center gap-2">
            <ArrowRight className="h-5 w-5 text-primary" />
            Transfer Details
          </DialogTitle>
          {/* Summary — outside DialogDescription to avoid nesting block inside p */}
          <div className="space-y-3">
            {/* Summary row */}
            <div className="grid grid-cols-2 gap-x-6 gap-y-1 text-xs">
              <div>
                <span className="text-slate-500">Source WABA</span>
                <p className="font-mono text-white mt-0.5">{request.source_waba_id}</p>
              </div>
              <div>
                <span className="text-slate-500">Destination WABA</span>
                <p className="font-mono text-white mt-0.5">{request.destination_waba_id}</p>
              </div>
              <div>
                <span className="text-slate-500">Date</span>
                <p className="text-white mt-0.5">{new Date(request.created_at).toLocaleString()}</p>
              </div>
              <div>
                <span className="text-slate-500">Status</span>
                <div className="mt-0.5"><StatusBadge status={request.status} /></div>
              </div>
            </div>
            {/* Counters */}
            <div className="grid grid-cols-4 gap-3">
              {[
                { label: 'Total', value: request.total_templates, color: 'text-white' },
                { label: 'Succeeded', value: request.successful_count, color: 'text-emerald-400' },
                { label: 'Failed', value: request.failed_count, color: 'text-red-400' },
                { label: 'Skipped', value: request.pending_count, color: 'text-amber-400' },
              ].map((c) => (
                <div key={c.label} className="rounded-xl border border-slate-800 bg-slate-800/50 px-3 py-2 text-center">
                  <p className={cn('text-xl font-bold tabular-nums', c.color)}>{c.value}</p>
                  <p className="text-[10px] text-slate-400 mt-0.5">{c.label}</p>
                </div>
              ))}
            </div>
          </div>
        </DialogHeader>

        {/* Items table */}
        <div className="flex-1 overflow-y-auto rounded-xl border border-slate-800 mt-2">
          {loading ? (
            <div className="flex h-32 items-center justify-center">
              <Loader2 className="h-5 w-5 animate-spin text-primary" />
            </div>
          ) : (
            <table className="min-w-full text-xs">
              <thead className="sticky top-0 bg-slate-900 z-10">
                <tr className="border-b border-slate-800">
                  <th className="px-3 py-2.5 text-left font-medium text-slate-400">Template</th>
                  <th className="px-3 py-2.5 text-left font-medium text-slate-400 hidden sm:table-cell">Category</th>
                  <th className="px-3 py-2.5 text-left font-medium text-slate-400 hidden sm:table-cell">Language</th>
                  <th className="px-3 py-2.5 text-left font-medium text-slate-400">Status</th>
                  <th className="px-3 py-2.5 text-left font-medium text-slate-400 hidden md:table-cell">Meta Review</th>
                  <th className="px-3 py-2.5 text-left font-medium text-slate-400 hidden md:table-cell">Error</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr key={item.id} className="border-b border-slate-800/60 hover:bg-slate-800/30">
                    <td className="px-3 py-2 font-mono text-slate-200 max-w-[150px] truncate">{item.template_name}</td>
                    <td className="px-3 py-2 text-slate-400 hidden sm:table-cell">{item.template_category}</td>
                    <td className="px-3 py-2 font-mono text-slate-400 hidden sm:table-cell">{item.template_language}</td>
                    <td className="px-3 py-2"><ItemStatusBadge status={item.transfer_status} /></td>
                    <td className="px-3 py-2 text-slate-400 hidden md:table-cell">{item.meta_review_status ?? '—'}</td>
                    <td className="px-3 py-2 text-red-400 max-w-[180px] truncate hidden md:table-cell" title={item.error_message ?? ''}>
                      {item.error_message ?? '—'}
                    </td>
                  </tr>
                ))}
                {items.length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-4 py-10 text-center text-slate-500">No items found.</td>
                  </tr>
                )}
              </tbody>
            </table>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}

export default function TransferHistoryPage() {
  const [history, setHistory] = useState<TransferRequest[]>([])
  const [loading, setLoading] = useState(true)
  const [detailRequest, setDetailRequest] = useState<TransferRequest | null>(null)

  const fetchHistory = useCallback(async () => {
    setLoading(true)
    try {
      const res = await fetch('/api/whatsapp-tools/history')
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const data = await res.json()
      setHistory(data.history ?? [])
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unknown error'
      toast.error(`Failed to load history: ${msg}`)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    fetchHistory()
  }, [fetchHistory])

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-white">Transfer History</h1>
          <p className="mt-1 text-sm text-slate-400">
            All WhatsApp template transfer requests for your account.
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={fetchHistory}
          disabled={loading}
          className="border-slate-700 text-slate-300 hover:bg-slate-800"
        >
          {loading ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <RefreshCw className="h-4 w-4" />
          )}
          Refresh
        </Button>
      </div>

      {/* Table */}
      {loading ? (
        <div className="flex h-64 items-center justify-center">
          <Loader2 className="h-6 w-6 animate-spin text-primary" />
        </div>
      ) : history.length === 0 ? (
        <div className="flex h-64 flex-col items-center justify-center rounded-xl border border-slate-800 bg-slate-900">
          <Clock className="mb-3 h-10 w-10 text-slate-600" />
          <p className="text-sm font-medium text-white">No transfers yet</p>
          <p className="mt-1 text-xs text-slate-400">
            Your template transfer history will appear here.
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-900">
          <table className="min-w-full text-sm">
            <thead>
              <tr className="border-b border-slate-800 bg-slate-900/80">
                <th className="px-4 py-3 text-left text-xs font-medium text-slate-400">Transfer ID</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-slate-400 hidden lg:table-cell">Source WABA</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-slate-400 hidden lg:table-cell">Destination WABA</th>
                <th className="px-4 py-3 text-right text-xs font-medium text-slate-400 hidden sm:table-cell">Total</th>
                <th className="px-4 py-3 text-right text-xs font-medium text-slate-400 hidden sm:table-cell">OK</th>
                <th className="px-4 py-3 text-right text-xs font-medium text-slate-400 hidden sm:table-cell">Failed</th>
                <th className="px-4 py-3 text-right text-xs font-medium text-slate-400 hidden md:table-cell">Skipped</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-slate-400 hidden sm:table-cell">Date</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-slate-400">Status</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody>
              {history.map((req) => (
                <tr key={req.id} className="border-b border-slate-800/60 hover:bg-slate-800/30">
                  <td className="px-4 py-3 font-mono text-xs text-slate-400">
                    {req.id.slice(0, 8)}…
                  </td>
                  <td className="px-4 py-3 font-mono text-xs text-slate-300 hidden lg:table-cell">
                    {req.source_waba_id}
                  </td>
                  <td className="px-4 py-3 font-mono text-xs text-slate-300 hidden lg:table-cell">
                    {req.destination_waba_id}
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums text-slate-300 hidden sm:table-cell">
                    {req.total_templates}
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums text-emerald-400 hidden sm:table-cell">
                    {req.successful_count}
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums text-red-400 hidden sm:table-cell">
                    {req.failed_count}
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums text-amber-400 hidden md:table-cell">
                    {req.pending_count}
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-400 hidden sm:table-cell">
                    {new Date(req.created_at).toLocaleString()}
                  </td>
                  <td className="px-4 py-3">
                    <StatusBadge status={req.status} />
                  </td>
                  <td className="px-4 py-3">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setDetailRequest(req)}
                      className="h-7 text-xs text-slate-400 hover:text-white"
                    >
                      View Details
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Detail dialog */}
      {detailRequest && (
        <DetailDialog request={detailRequest} onClose={() => setDetailRequest(null)} />
      )}
    </div>
  )
}
