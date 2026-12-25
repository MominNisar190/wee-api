'use client';

import { useEffect, useMemo, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { Broadcast, BroadcastRecipient, RecipientStatus } from '@/types';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  ArrowLeft,
  Loader2,
  Users,
  Send,
  CheckCheck,
  Eye,
  AlertCircle,
  MessageCircle,
  Filter,
  Download,
  ChevronDown,
  Trash2,
  Archive,
  ArchiveRestore,
  XCircle,
  Play,
  UserX,
} from 'lucide-react';
import {
  estimateSeconds,
  formatDuration,
  measuredRate,
  normalizeSendRate,
} from '@/lib/broadcasts/send-rate';
import { toast } from 'sonner';
import {
  getBroadcastStatus,
  getRecipientStatus,
} from '@/lib/broadcast-status';

interface StatCardProps {
  label: string;
  value: number;
  total: number;
  icon: React.ReactNode;
  color: string;
}

function StatCard({ label, value, total, icon, color }: StatCardProps) {
  const pct = total > 0 ? Math.round((value / total) * 100) : 0;
  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
      <div className="flex items-center justify-between">
        <div className={`flex h-8 w-8 items-center justify-center rounded-lg ${color}`}>
          {icon}
        </div>
        <span className="text-xs text-slate-500">{pct}%</span>
      </div>
      <p className="mt-3 text-2xl font-bold text-white">{value.toLocaleString()}</p>
      <p className="text-xs text-slate-400">{label}</p>
    </div>
  );
}

interface FunnelStep {
  label: string;
  value: number;
  color: string;
}

/**
 * Pure-CSS funnel chart: decreasing-width rounded bars.
 * Width is relative to the largest step (typically Sent) so we
 * always render a full bar at the top and proportional tails.
 */
function FunnelChart({ steps }: { steps: FunnelStep[] }) {
  const max = Math.max(...steps.map((s) => s.value), 1);
  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
      <h3 className="mb-4 text-sm font-medium text-white">Funnel</h3>
      <div className="space-y-2">
        {steps.map((step) => {
          const pctOfMax = Math.max(5, Math.round((step.value / max) * 100));
          const pctOfSent =
            steps[0].value > 0
              ? Math.round((step.value / steps[0].value) * 100)
              : 0;
          return (
            <div key={step.label} className="flex items-center gap-3">
              <span className="w-20 shrink-0 text-xs text-slate-400">
                {step.label}
              </span>
              <div className="relative h-7 flex-1 rounded-full bg-slate-800">
                <div
                  className={`h-7 rounded-full ${step.color} transition-[width] duration-500`}
                  style={{ width: `${pctOfMax}%` }}
                />
                <span className="absolute inset-0 flex items-center px-3 text-xs font-medium text-white">
                  {step.value.toLocaleString()}
                  <span className="ml-2 text-slate-300/80">
                    ({pctOfSent}%)
                  </span>
                </span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

const RECIPIENT_STATUSES: readonly RecipientStatus[] = [
  'pending',
  'sent',
  'delivered',
  'read',
  'replied',
  'failed',
  'cancelled',
];

/**
 * CSV export helper — RFC 4180 quoting. Quote every field so
 * commas/newlines/quotes round-trip cleanly.
 */
function toCsv(rows: string[][]): string {
  const escape = (v: string) => `"${v.replace(/"/g, '""')}"`;
  return rows.map((r) => r.map(escape).join(',')).join('\n');
}

function downloadBlob(filename: string, content: string) {
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export default function BroadcastDetailPage() {
  const params = useParams();
  const router = useRouter();
  const broadcastId = params.id as string;

  const [broadcast, setBroadcast] = useState<Broadcast | null>(null);
  const [recipients, setRecipients] = useState<BroadcastRecipient[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<RecipientStatus | 'all'>('all');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [deletingFailed, setDeletingFailed] = useState(false);
  const [confirmDeleteFailed, setConfirmDeleteFailed] = useState(false);

  const [starting, setStarting] = useState(false);

  async function handleStart() {
    setStarting(true);
    try {
      const res = await fetch(`/api/broadcasts/${broadcastId}/launch`, { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error ?? 'Failed to start broadcast');
      } else if (data.status === 'scheduled') {
        toast.success(`Broadcast scheduled for ${new Date(data.scheduledAt).toLocaleString()}.`);
      } else {
        toast.success('Broadcast started.');
      }
    } catch {
      toast.error('Failed to start broadcast');
    } finally {
      setStarting(false);
      fetchData(true);
    }
  }

  const isArchived = broadcast?.status === 'archived';

  async function handleDeleteFailed() {
    setDeletingFailed(true);
    try {
      const supabase = createClient();
      // Collect contact_ids from failed recipients of this broadcast.
      const failedRecs = recipients.filter((r) => r.status === 'failed' && r.contact_id);
      const contactIds = [...new Set(failedRecs.map((r) => r.contact_id as string))];
      if (contactIds.length === 0) { toast.info('No failed contacts to delete.'); return; }

      // Delete in chunks of 100 to stay within URL limits.
      const CHUNK = 100;
      let deleted = 0;
      for (let i = 0; i < contactIds.length; i += CHUNK) {
        const { error } = await supabase
          .from('contacts')
          .delete()
          .in('id', contactIds.slice(i, i + CHUNK));
        if (error) { toast.error(`Delete failed: ${error.message}`); return; }
        deleted += Math.min(CHUNK, contactIds.length - i);
      }
      toast.success(`${deleted} failed contact${deleted === 1 ? '' : 's'} deleted.`);
      fetchData(true);
    } finally {
      setDeletingFailed(false);
      setConfirmDeleteFailed(false);
    }
  }
  const canCancel = ['queued', 'scheduled', 'sending', 'paused'].includes(broadcast?.status ?? '');

  async function handleCancel() {
    setCancelling(true);
    try {
      const res = await fetch(`/api/broadcasts/${broadcastId}/cancel`, { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error ?? 'Failed to cancel broadcast');
      } else {
        toast.success(
          `Broadcast cancelled. ${data.cancelledRecipients ?? 0} unsent message${data.cancelledRecipients === 1 ? '' : 's'} stopped.`,
        );
      }
    } catch {
      toast.error('Failed to cancel broadcast');
    } finally {
      setCancelling(false);
      setConfirmCancel(false);
      fetchData(true);
    }
  }

  async function handleArchive() {
    if (!broadcast) return;
    setArchiving(true);
    const supabase = createClient();
    const { error } = await supabase
      .from('broadcasts')
      .update({ status: isArchived ? 'sent' : 'archived' })
      .eq('id', broadcastId);
    setArchiving(false);
    if (error) {
      toast.error('Failed to update broadcast');
    } else {
      toast.success(isArchived ? 'Broadcast restored' : 'Broadcast archived');
      fetchData(true);
    }
  }
  const [lastRefreshed, setLastRefreshed] = useState<Date | null>(null);

  const isLive = ['queued', 'sending', 'paused'].includes(broadcast?.status ?? '');

  async function fetchData(silent = false) {
    try {
      const supabase = createClient();

      const { data: bc, error: bcError } = await supabase
        .from('broadcasts')
        .select('*')
        .eq('id', broadcastId)
        .single();

      if (bcError) throw bcError;
      setBroadcast(bc);

      const { data: recs, error: recsError } = await supabase
        .from('broadcast_recipients')
        .select('*, contact:contacts(*)')
        .eq('broadcast_id', broadcastId)
        .order('created_at', { ascending: false });

      if (recsError) throw recsError;
      setRecipients(recs ?? []);
      setLastRefreshed(new Date());
    } catch (err) {
      if (!silent) setError(err instanceof Error ? err.message : 'Failed to load broadcast');
    } finally {
      if (!silent) setLoading(false);
    }
  }

  // Initial load
  useEffect(() => {
    fetchData();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [broadcastId]);

  // Auto-refresh every 5s while queued or sending
  useEffect(() => {
    if (!isLive) return;
    const timer = setInterval(() => fetchData(true), 5000);
    return () => clearInterval(timer);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLive, broadcastId]);

  const filteredRecipients = useMemo(
    () =>
      statusFilter === 'all'
        ? recipients
        : recipients.filter((r) => r.status === statusFilter),
    [recipients, statusFilter],
  );

  function handleExport() {
    if (!broadcast) return;
    const header = [
      'Contact',
      'Phone',
      'Status',
      'Sent At',
      'Delivered At',
      'Read At',
      'Replied At',
      'Error',
    ];
    const rows = recipients.map((r) => [
      r.contact?.name ?? r.contact_name ?? '',
      r.contact?.phone ?? r.contact_phone ?? '',
      r.status,
      r.sent_at ?? '',
      r.delivered_at ?? '',
      r.read_at ?? '',
      r.replied_at ?? '',
      r.error_message ?? '',
    ]);
    const csv = toCsv([header, ...rows]);
    const safeName = broadcast.name.replace(/[^a-z0-9-_]+/gi, '-').toLowerCase();
    downloadBlob(`broadcast-${safeName}-${broadcastId.slice(0, 8)}.csv`, csv);
  }

  async function handleDelete() {
    setDeleting(true);
    const supabase = createClient();
    // broadcast_recipients cascades on broadcasts.id (migration 001), so a
    // single delete is sufficient — the aggregate trigger in migration 003
    // is defined on broadcast_recipients but fires only on its own row
    // changes, not on a cascaded drop of the parent row.
    const { error: delErr } = await supabase
      .from('broadcasts')
      .delete()
      .eq('id', broadcastId);
    setDeleting(false);
    if (delErr) {
      toast.error(`Failed to delete: ${delErr.message}`);
      return;
    }
    toast.success('Broadcast deleted');
    router.push('/broadcasts');
  }

  if (loading) {
    return (
      <div className="flex h-64 items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-primary" />
      </div>
    );
  }

  if (error || !broadcast) {
    return (
      <div className="flex h-64 flex-col items-center justify-center gap-2">
        <p className="text-sm text-red-400">{error ?? 'Broadcast not found'}</p>
        <Button variant="outline" onClick={() => router.push('/broadcasts')}>
          Back to Broadcasts
        </Button>
      </div>
    );
  }

  const status = getBroadcastStatus(broadcast.status);
  const sendRate = normalizeSendRate(broadcast.send_rate_per_sec);
  const actualRate = measuredRate(recipients.map((r) => r.sent_at));
  const isReadyDraft = broadcast.status === 'draft' && broadcast.total_recipients > 0;
  const scheduledInFuture =
    !!broadcast.scheduled_at && new Date(broadcast.scheduled_at).getTime() - Date.now() >= 60_000;

  const funnelSteps: FunnelStep[] = [
    { label: 'Sent', value: broadcast.sent_count, color: 'bg-primary' },
    { label: 'Delivered', value: broadcast.delivered_count, color: 'bg-teal-500' },
    { label: 'Read', value: broadcast.read_count, color: 'bg-blue-500' },
    { label: 'Replied', value: broadcast.replied_count, color: 'bg-indigo-500' },
  ];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-4">
          <Button
            variant="outline"
            size="icon"
            onClick={() => router.push('/broadcasts')}
            className="border-slate-700"
          >
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <div>
            <div className="flex items-center gap-3">
              <h1 className="text-2xl font-bold text-white">{broadcast.name}</h1>
              <span
                className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium ${status.classes}`}
              >
                {status.pulse && (
                  <span className="relative flex h-1.5 w-1.5 mr-1.5">
                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-yellow-400 opacity-75" />
                    <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-yellow-400" />
                  </span>
                )}
                {status.label}
              </span>
              {isLive && (
                <span className="inline-flex items-center gap-1.5 text-xs text-slate-500">
                  <span className="relative flex h-2 w-2">
                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-primary opacity-60" />
                    <span className="relative inline-flex h-2 w-2 rounded-full bg-primary" />
                  </span>
                  Live · refreshes every 5s
                  {lastRefreshed && (
                    <span className="text-slate-600">
                      · {lastRefreshed.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                    </span>
                  )}
                </span>
              )}
            </div>
            <div className="mt-1 flex items-center gap-3 text-sm text-slate-400">
              <span>Template: {broadcast.template_name}</span>
              <span>-</span>
              <span>
                Created {new Date(broadcast.created_at).toLocaleDateString()}
              </span>
              <span>-</span>
              <span>
                Speed {sendRate} msg/sec
                {actualRate !== null && (
                  <span className="text-slate-500"> (actual {actualRate.toFixed(1)}/sec)</span>
                )}
              </span>
              {broadcast.status === 'scheduled' && broadcast.scheduled_at && (
                <>
                  <span>-</span>
                  <span className="text-blue-400">
                    Sends {new Date(broadcast.scheduled_at).toLocaleString()}
                  </span>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Cancel button — queued / scheduled / sending only */}
        {canCancel && (
          confirmCancel ? (
            <div className="flex items-center gap-2 rounded-md border border-orange-500/30 bg-orange-500/10 px-3 py-1.5 text-sm">
              <span className="text-orange-300">Stop unsent messages?</span>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setConfirmCancel(false)}
                disabled={cancelling}
                className="h-7 border-slate-700 bg-transparent text-slate-300 hover:bg-slate-800"
              >
                Keep
              </Button>
              <Button
                size="sm"
                onClick={handleCancel}
                disabled={cancelling}
                className="h-7 bg-orange-600 text-white hover:bg-orange-700 disabled:opacity-50"
              >
                {cancelling ? 'Cancelling…' : 'Cancel broadcast'}
              </Button>
            </div>
          ) : (
            <Button
              variant="outline"
              size="sm"
              onClick={() => setConfirmCancel(true)}
              className="border-orange-500/30 bg-transparent text-orange-400 hover:bg-orange-500/10"
            >
              <XCircle className="h-3.5 w-3.5" />
              Cancel
            </Button>
          )
        )}

        {/* Archive / Restore button */}
        <Button
          variant="outline"
          size="sm"
          onClick={handleArchive}
          disabled={archiving || broadcast.status === 'sending'}
          className={isArchived
            ? "border-slate-700 text-slate-300 hover:bg-slate-800"
            : "border-slate-700 text-slate-300 hover:bg-slate-800"}
        >
          {archiving ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : isArchived ? (
            <><ArchiveRestore className="h-3.5 w-3.5" /> Restore</>
          ) : (
            <><Archive className="h-3.5 w-3.5" /> Archive</>
          )}
        </Button>

        {/* Delete failed contacts button */}
        {broadcast.failed_count > 0 && broadcast.status !== 'sending' && (
          confirmDeleteFailed ? (
            <div className="flex items-center gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-sm">
              <span className="text-amber-300">Delete {broadcast.failed_count} failed contact{broadcast.failed_count === 1 ? '' : 's'}?</span>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setConfirmDeleteFailed(false)}
                disabled={deletingFailed}
                className="h-7 border-slate-700 bg-transparent text-slate-300 hover:bg-slate-800"
              >
                Cancel
              </Button>
              <Button
                size="sm"
                onClick={handleDeleteFailed}
                disabled={deletingFailed}
                className="h-7 bg-amber-600 text-white hover:bg-amber-700 disabled:opacity-50"
              >
                {deletingFailed ? <><Loader2 className="h-3 w-3 animate-spin" /> Deleting…</> : 'Confirm'}
              </Button>
            </div>
          ) : (
            <Button
              variant="outline"
              size="sm"
              onClick={() => setConfirmDeleteFailed(true)}
              className="border-amber-500/30 bg-transparent text-amber-400 hover:bg-amber-500/10"
            >
              <UserX className="h-3.5 w-3.5" />
              Delete Failed Contacts
            </Button>
          )
        )}

        {/* Delete button */}
        {confirmDelete ? (
          <div className="flex items-center gap-2 rounded-md border border-red-500/30 bg-red-500/10 px-3 py-1.5 text-sm">
            <span className="text-red-300">Delete this broadcast?</span>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setConfirmDelete(false)}
              disabled={deleting}
              className="h-7 border-slate-700 bg-transparent text-slate-300 hover:bg-slate-800"
            >
              Cancel
            </Button>
            <Button
              size="sm"
              onClick={handleDelete}
              disabled={deleting}
              className="h-7 bg-red-600 text-white hover:bg-red-700 disabled:opacity-50"
            >
              {deleting ? 'Deleting…' : 'Confirm'}
            </Button>
          </div>
        ) : (
          <Button
            variant="outline"
            size="sm"
            disabled={broadcast.status === 'sending'}
            onClick={() => setConfirmDelete(true)}
            title={
              broadcast.status === 'sending'
                ? 'Cannot delete while a broadcast is actively sending'
                : 'Delete this broadcast'
            }
            className="border-red-500/30 bg-transparent text-red-400 hover:bg-red-500/10 disabled:opacity-40"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Delete
          </Button>
        )}
      </div>

      {/* Saved broadcast, not started yet */}
      {broadcast.status === 'draft' && (
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-primary/30 bg-primary/5 p-4">
          {isReadyDraft ? (
            <>
              <div className="space-y-1">
                <p className="text-sm font-semibold text-white">Ready to send</p>
                <p className="text-sm text-slate-300">
                  {broadcast.total_recipients.toLocaleString()} contacts · {sendRate} msg/sec · about{' '}
                  {formatDuration(estimateSeconds(broadcast.total_recipients, sendRate))}
                </p>
                {broadcast.scheduled_at && (
                  <p className="text-xs text-blue-400">
                    {scheduledInFuture
                      ? `Will be scheduled for ${new Date(broadcast.scheduled_at).toLocaleString()}`
                      : `Scheduled time ${new Date(broadcast.scheduled_at).toLocaleString()} has passed — it will send right away`}
                  </p>
                )}
              </div>
              <Button
                onClick={handleStart}
                disabled={starting}
                className="bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
              >
                {starting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
                {scheduledInFuture ? 'Schedule Broadcast' : 'Start Broadcasting'}
              </Button>
            </>
          ) : (
            <p className="text-sm text-slate-300">
              This draft has no contacts, so it can&apos;t be sent. Create a new broadcast to choose an audience.
            </p>
          )}
        </div>
      )}

      {/* Stats — 6 cards: Total / Sent / Delivered / Read / Replied / Failed */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <StatCard
          label="Total Recipients"
          value={broadcast.total_recipients}
          total={broadcast.total_recipients}
          icon={<Users className="h-4 w-4" />}
          color="bg-slate-800 text-slate-300"
        />
        <StatCard
          label="Sent"
          value={broadcast.sent_count}
          total={broadcast.total_recipients}
          icon={<Send className="h-4 w-4" />}
          color="bg-primary/10 text-primary"
        />
        <StatCard
          label="Delivered"
          value={broadcast.delivered_count}
          total={broadcast.total_recipients}
          icon={<CheckCheck className="h-4 w-4" />}
          color="bg-teal-500/10 text-teal-400"
        />
        <StatCard
          label="Read"
          value={broadcast.read_count}
          total={broadcast.total_recipients}
          icon={<Eye className="h-4 w-4" />}
          color="bg-blue-500/10 text-blue-400"
        />
        <StatCard
          label="Replied"
          value={broadcast.replied_count}
          total={broadcast.total_recipients}
          icon={<MessageCircle className="h-4 w-4" />}
          color="bg-indigo-500/10 text-indigo-400"
        />
        <StatCard
          label="Failed"
          value={broadcast.failed_count}
          total={broadcast.total_recipients}
          icon={<AlertCircle className="h-4 w-4" />}
          color="bg-red-500/10 text-red-400"
        />
      </div>

      <FunnelChart steps={funnelSteps} />

      {/* Recipients Table */}
      <div className="rounded-xl border border-slate-800 bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-4 py-3">
          <h2 className="text-sm font-medium text-white">
            Recipients ({filteredRecipients.length}
            {statusFilter !== 'all' ? ` of ${recipients.length}` : ''})
          </h2>
          <div className="flex items-center gap-2">
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    variant="outline"
                    size="sm"
                    className="border-slate-700 text-slate-300 hover:bg-slate-800"
                  />
                }
              >
                <Filter className="h-3.5 w-3.5" />
                {statusFilter === 'all'
                  ? 'All statuses'
                  : getRecipientStatus(statusFilter).label}
                <ChevronDown className="h-3 w-3" />
              </DropdownMenuTrigger>
              <DropdownMenuContent className="border-slate-700 bg-slate-900">
                <DropdownMenuItem
                  onClick={() => setStatusFilter('all')}
                  className={
                    statusFilter === 'all' ? 'text-primary' : 'text-slate-300'
                  }
                >
                  All statuses
                </DropdownMenuItem>
                {RECIPIENT_STATUSES.map((s) => (
                  <DropdownMenuItem
                    key={s}
                    onClick={() => setStatusFilter(s)}
                    className={
                      statusFilter === s
                        ? 'text-primary'
                        : 'text-slate-300'
                    }
                  >
                    {getRecipientStatus(s).label}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>

            <Button
              variant="outline"
              size="sm"
              onClick={handleExport}
              disabled={recipients.length === 0}
              className="border-slate-700 text-slate-300 hover:bg-slate-800"
            >
              <Download className="h-3.5 w-3.5" />
              Export CSV
            </Button>
          </div>
        </div>

        {filteredRecipients.length === 0 ? (
          <div className="flex h-32 items-center justify-center">
            <p className="text-sm text-slate-400">
              {recipients.length === 0
                ? 'No recipients found.'
                : 'No recipients match this filter.'}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow className="border-slate-800 hover:bg-transparent">
                  <TableHead className="text-slate-400">Contact</TableHead>
                  <TableHead className="text-slate-400">Phone</TableHead>
                  <TableHead className="text-slate-400">Status</TableHead>
                  <TableHead className="text-slate-400">Sent</TableHead>
                  <TableHead className="text-slate-400">Delivered</TableHead>
                  <TableHead className="text-slate-400">Read</TableHead>
                  <TableHead className="text-slate-400">Error</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredRecipients.map((recipient) => {
                  const rStatus = getRecipientStatus(recipient.status);
                  return (
                    <TableRow key={recipient.id} className="border-slate-800">
                      <TableCell className="font-medium text-white">
                        {recipient.contact?.name
                          ?? recipient.contact_name
                          ?? <span className="text-slate-500 italic">Deleted contact</span>}
                      </TableCell>
                      <TableCell className="text-slate-300">
                        {recipient.contact?.phone ?? recipient.contact_phone ?? '-'}
                      </TableCell>
                      <TableCell>
                        <span
                          className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium ${rStatus.classes}`}
                        >
                          {rStatus.label}
                        </span>
                      </TableCell>
                      <TableCell className="text-slate-400">
                        {recipient.sent_at
                          ? new Date(recipient.sent_at).toLocaleString()
                          : '-'}
                      </TableCell>
                      <TableCell className="text-slate-400">
                        {recipient.delivered_at
                          ? new Date(recipient.delivered_at).toLocaleString()
                          : '-'}
                      </TableCell>
                      <TableCell className="text-slate-400">
                        {recipient.read_at
                          ? new Date(recipient.read_at).toLocaleString()
                          : '-'}
                      </TableCell>
                      <TableCell className="max-w-xs truncate text-xs text-red-400">
                        {recipient.error_message ?? '-'}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </div>
    </div>
  );
}
