'use client';

import { useEffect, useState, useMemo, useRef, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { Broadcast } from '@/types';
import { Button } from '@/components/ui/button';
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from '@/components/ui/table';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from '@/components/ui/dialog';
import { Radio, Plus, Loader2, Archive, ArchiveRestore, Inbox, Trash2 } from 'lucide-react';
import { getBroadcastStatus } from '@/lib/broadcast-status';
import { toast } from 'sonner';
import { WorkerStatusBanner } from '@/components/broadcasts/worker-status-banner';

const POLL_INTERVAL_MS = 5_000;
type ViewFilter = 'active' | 'archived';

function percent(n: number, d: number) {
  if (!d) return 0;
  return Math.round((n / d) * 100);
}

function RateCell({ value, total, color }: { value: number; total: number; color: string }) {
  const pct = percent(value, total);
  return (
    <div className="flex items-center gap-2">
      <span className="w-10 text-right text-xs tabular-nums text-slate-300">{pct}%</span>
      <div className="h-1.5 w-20 overflow-hidden rounded-full bg-slate-800">
        <div className={`h-1.5 rounded-full ${color}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

export default function BroadcastsPage() {
  const router = useRouter();
  const [broadcasts, setBroadcasts] = useState<Broadcast[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<ViewFilter>('active');
  const [archiving, setArchiving] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Broadcast | null>(null);
  const [deleting, setDeleting] = useState(false);
  const pollTimer = useRef<ReturnType<typeof setInterval> | null>(null);

  const fetchBroadcasts = useCallback(async () => {
    try {
      const supabase = createClient();
      const { data, error: fetchError } = await supabase
        .from('broadcasts').select('*').order('created_at', { ascending: false });
      if (fetchError) throw fetchError;
      setBroadcasts(data ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load broadcasts');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { fetchBroadcasts(); }, [fetchBroadcasts]);

  const anySending = useMemo(
    () => broadcasts.some((b) => b.status === 'sending' || b.status === 'queued'),
    [broadcasts],
  );

  useEffect(() => {
    function startPolling() {
      if (pollTimer.current) return;
      pollTimer.current = setInterval(fetchBroadcasts, POLL_INTERVAL_MS);
    }
    function stopPolling() {
      if (!pollTimer.current) return;
      clearInterval(pollTimer.current);
      pollTimer.current = null;
    }
    function handleVisibilityChange() {
      if (!anySending) return;
      if (document.visibilityState === 'hidden') stopPolling();
      else { fetchBroadcasts(); startPolling(); }
    }
    if (anySending && document.visibilityState === 'visible') startPolling();
    else stopPolling();
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      stopPolling();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [anySending, fetchBroadcasts]);

  async function handleArchive(e: React.MouseEvent, broadcast: Broadcast) {
    e.stopPropagation();
    const isArchived = broadcast.status === 'archived';
    setArchiving(broadcast.id);
    const supabase = createClient();
    const { error } = await supabase
      .from('broadcasts')
      .update({ status: isArchived ? 'sent' : 'archived' })
      .eq('id', broadcast.id);
    setArchiving(null);
    if (error) toast.error('Failed to update broadcast');
    else { toast.success(isArchived ? 'Broadcast restored' : 'Broadcast archived'); fetchBroadcasts(); }
  }

  async function handleDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    const supabase = createClient();
    const { error } = await supabase.from('broadcasts').delete().eq('id', deleteTarget.id);
    setDeleting(false);
    setDeleteTarget(null);
    if (error) toast.error('Failed to delete broadcast');
    else { toast.success('Broadcast deleted'); fetchBroadcasts(); }
  }

  const filtered = useMemo(
    () => broadcasts.filter((b) =>
      view === 'archived' ? b.status === 'archived' : b.status !== 'archived'),
    [broadcasts, view],
  );

  const archivedCount = useMemo(
    () => broadcasts.filter((b) => b.status === 'archived').length,
    [broadcasts],
  );

  if (loading) {
    return <div className="flex h-64 items-center justify-center"><Loader2 className="h-6 w-6 animate-spin text-primary" /></div>;
  }

  if (error) {
    return (
      <div className="flex h-64 flex-col items-center justify-center gap-2">
        <p className="text-sm text-red-400">{error}</p>
        <Button variant="outline" onClick={() => window.location.reload()}>Retry</Button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {anySending && (        <div role="progressbar" aria-label="Broadcast in progress"
          className="fixed inset-x-0 top-0 z-40 h-0.5 overflow-hidden bg-slate-800">
          <div className="h-0.5 w-1/3 bg-primary"
            style={{ animation: 'broadcast-slide 1.6s cubic-bezier(0.4,0,0.2,1) infinite' }} />
        </div>
      )}

      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-white">Broadcasts</h1>
          <p className="mt-1 text-sm text-slate-400">Send bulk messages to your contacts using approved templates.</p>
        </div>
        <Button onClick={() => router.push('/broadcasts/new')} className="bg-primary text-primary-foreground hover:bg-primary/90">
          <Plus className="h-4 w-4" /> New Broadcast
        </Button>
      </div>

      {/* Worker health banner */}
      <WorkerStatusBanner />      {/* View tabs */}
      <div className="flex items-center gap-2">
        {[
          { key: 'active' as ViewFilter, label: 'Active', icon: Inbox, count: broadcasts.filter((b) => b.status !== 'archived').length },
          { key: 'archived' as ViewFilter, label: 'Archived', icon: Archive, count: archivedCount },
        ].map(({ key, label, icon: Icon, count }) => (
          <button key={key} onClick={() => setView(key)}
            className={`inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors border ${
              view === key
                ? 'bg-primary/10 text-primary border-primary/20'
                : 'text-slate-400 hover:text-white hover:bg-slate-800 border-transparent'
            }`}>
            <Icon className="h-4 w-4" />
            {label}
            {count > 0 && (
              <span className="rounded-full bg-slate-700 px-1.5 py-0.5 text-[10px] text-slate-300">{count}</span>
            )}
          </button>
        ))}
      </div>

      {/* Table */}
      {filtered.length === 0 ? (
        <div className="flex h-48 flex-col items-center justify-center rounded-xl border border-slate-800 bg-slate-900">
          {view === 'archived' ? (
            <>
              <Archive className="mb-3 h-10 w-10 text-slate-600" />
              <p className="text-sm font-medium text-white">No archived broadcasts</p>
            </>
          ) : (
            <>
              <Radio className="mb-3 h-10 w-10 text-slate-600" />
              <p className="text-sm font-medium text-white">No broadcasts yet</p>
              <p className="mt-1 text-xs text-slate-400">Create your first broadcast to reach your contacts at scale.</p>
              <Button onClick={() => router.push('/broadcasts/new')} className="mt-4 bg-primary text-primary-foreground hover:bg-primary/90">
                <Plus className="h-4 w-4" /> New Broadcast
              </Button>
            </>
          )}
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-900">
          <Table>
            <TableHeader>
              <TableRow className="border-slate-800 hover:bg-transparent">
                <TableHead className="text-slate-400">Name</TableHead>
                <TableHead className="hidden text-slate-400 md:table-cell">Template</TableHead>
                <TableHead className="hidden text-right text-slate-400 sm:table-cell">Recipients</TableHead>
                <TableHead className="hidden text-slate-400 lg:table-cell">Delivery</TableHead>
                <TableHead className="hidden text-slate-400 lg:table-cell">Read</TableHead>
                <TableHead className="text-slate-400">Status</TableHead>
                <TableHead className="hidden text-slate-400 sm:table-cell">Date</TableHead>
                <TableHead className="w-20" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((broadcast) => {
                const status = getBroadcastStatus(broadcast.status);
                const isArchived = broadcast.status === 'archived';
                const isSending = broadcast.status === 'sending' || broadcast.status === 'queued';
                return (
                  <TableRow key={broadcast.id}
                    className={`border-slate-800 hover:bg-slate-800/50 ${!isArchived ? 'cursor-pointer' : 'opacity-60'}`}
                    onClick={() => !isArchived && router.push(`/broadcasts/${broadcast.id}`)}>
                    <TableCell className="font-medium text-white">{broadcast.name}</TableCell>
                    <TableCell className="hidden text-slate-300 md:table-cell">{broadcast.template_name}</TableCell>
                    <TableCell className="hidden text-right text-slate-300 tabular-nums sm:table-cell">{broadcast.total_recipients}</TableCell>
                    <TableCell className="hidden lg:table-cell">
                      <RateCell value={broadcast.delivered_count} total={broadcast.total_recipients} color="bg-primary" />
                    </TableCell>
                    <TableCell className="hidden lg:table-cell">
                      <RateCell value={broadcast.read_count} total={broadcast.total_recipients} color="bg-blue-500" />
                    </TableCell>
                    <TableCell>
                      <span className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium ${status.classes}`}>
                        {status.pulse && (
                          <span className="relative flex h-1.5 w-1.5">
                            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-yellow-400 opacity-75" />
                            <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-yellow-400" />
                          </span>
                        )}
                        {status.label}
                      </span>
                    </TableCell>
                    <TableCell className="hidden text-slate-400 sm:table-cell">
                      {new Date(broadcast.created_at).toLocaleDateString()}
                    </TableCell>
                    {/* Action buttons */}
                    <TableCell onClick={(e) => e.stopPropagation()}>
                      <div className="flex items-center gap-1 justify-end">
                        {/* Archive / Restore */}
                        <button
                          onClick={(e) => handleArchive(e, broadcast)}
                          disabled={!!archiving || isSending}
                          title={isArchived ? 'Restore' : 'Archive'}
                          className="flex h-7 w-7 items-center justify-center rounded-md text-slate-500 hover:bg-slate-700 hover:text-slate-200 transition-colors disabled:opacity-30"
                        >
                          {archiving === broadcast.id
                            ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            : isArchived
                              ? <ArchiveRestore className="h-3.5 w-3.5" />
                              : <Archive className="h-3.5 w-3.5" />}
                        </button>
                        {/* Delete */}
                        <button
                          onClick={(e) => { e.stopPropagation(); setDeleteTarget(broadcast); }}
                          disabled={isSending}
                          title="Delete"
                          className="flex h-7 w-7 items-center justify-center rounded-md text-slate-500 hover:bg-red-900/40 hover:text-red-400 transition-colors disabled:opacity-30"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}

      {/* Delete Confirmation Dialog */}
      <Dialog open={!!deleteTarget} onOpenChange={(open) => !open && setDeleteTarget(null)}>
        <DialogContent className="bg-slate-900 border-slate-700 sm:max-w-sm">
          <DialogHeader>
            <DialogTitle className="text-white">Delete Broadcast</DialogTitle>
            <DialogDescription className="text-slate-400">
              Are you sure you want to delete{' '}
              <span className="font-semibold text-white">{deleteTarget?.name}</span>?
              This will also delete all recipient records and cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteTarget(null)} disabled={deleting}
              className="border-slate-700 text-slate-300 hover:bg-slate-800">
              Cancel
            </Button>
            <Button onClick={handleDelete} disabled={deleting}
              className="bg-red-600 hover:bg-red-700 text-white">
              {deleting ? <><Loader2 className="h-4 w-4 animate-spin" /> Deleting...</> : <><Trash2 className="h-4 w-4" /> Delete</>}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
