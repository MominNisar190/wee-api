import { AlertCircle, CheckCircle2, Clock, FileEdit, PauseCircle, XCircle } from 'lucide-react';
import { statusLabel } from '@/lib/templates/constants';
import { cn } from '@/lib/utils';

const STATUS_STYLE: Record<string, { cls: string; Icon: typeof CheckCircle2 }> = {
  Approved: { cls: 'border-primary/30 bg-primary/15 text-primary', Icon: CheckCircle2 },
  Pending: { cls: 'border-amber-500/30 bg-amber-500/10 text-amber-400', Icon: Clock },
  Rejected: { cls: 'border-red-500/30 bg-red-500/10 text-red-400', Icon: XCircle },
  Paused: { cls: 'border-orange-500/30 bg-orange-500/10 text-orange-400', Icon: PauseCircle },
  Disabled: { cls: 'border-slate-500/30 bg-slate-500/10 text-slate-400', Icon: AlertCircle },
  Draft: { cls: 'border-slate-600/40 bg-slate-700/30 text-slate-300', Icon: FileEdit },
};

export function StatusBadge({ status }: { status: string | null | undefined }) {
  const s = STATUS_STYLE[status ?? 'Draft'] ?? STATUS_STYLE.Draft;
  return (
    <span className={cn('inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium whitespace-nowrap', s.cls)}>
      <s.Icon className="size-3" aria-hidden />
      {statusLabel(status)}
    </span>
  );
}

const CATEGORY_STYLE: Record<string, string> = {
  marketing: 'border-purple-500/30 bg-purple-500/10 text-purple-300',
  utility: 'border-sky-500/30 bg-sky-500/10 text-sky-300',
  authentication: 'border-amber-500/30 bg-amber-500/10 text-amber-300',
};

export function CategoryBadge({ category }: { category: string }) {
  const key = category.toLowerCase();
  return (
    <span className={cn('inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium capitalize', CATEGORY_STYLE[key] ?? CATEGORY_STYLE.utility)}>
      {key}
    </span>
  );
}

export const selectClass =
  'h-9 rounded-lg border border-slate-700 bg-slate-800 px-2.5 text-sm text-white outline-none focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-primary/30 disabled:opacity-50';

export const inputClass =
  'h-9 w-full rounded-lg border border-slate-700 bg-slate-800 px-3 text-sm text-white placeholder:text-slate-500 outline-none focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-primary/30 aria-invalid:border-red-500';

export function formatDate(iso: string | null | undefined, withTime = false): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-IN', withTime
    ? { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }
    : { day: '2-digit', month: 'short', year: 'numeric' });
}
