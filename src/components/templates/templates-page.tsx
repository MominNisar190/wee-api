'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Clock,
  Download,
  Eye,
  FileText,
  Info,
  Loader2,
  MessageCircle,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Send,
  Trash2,
  XCircle,
} from 'lucide-react';
import { Button, buttonVariants } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { canEdit, languageLabel } from '@/lib/templates/constants';
import type { TemplateRow } from '@/lib/templates/types';
import { cn } from '@/lib/utils';
import { CategoryBadge, StatusBadge, formatDate, inputClass, selectClass } from './template-badges';
import { TemplateLibraryDialog } from './template-library-dialog';
import { SyncDialog, useTemplateSync } from './sync-dialog';
import { TemplateDetailsDialog } from './template-details-dialog';

type Tab = 'all' | 'approved' | 'review' | 'rejected';

interface ListResponse {
  rows: TemplateRow[];
  total: number;
  page: number;
  pageSize: number;
  stats: { total: number; approved: number; inReview: number; rejected: number };
  facets: { languages: string[]; categories: string[] };
  wabaId: string | null;
}

const TABS: { id: Tab; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'approved', label: 'Approved' },
  { id: 'review', label: 'In review' },
  { id: 'rejected', label: 'Rejected' },
];

function StatCard({ label, value, icon: Icon, tone, active, onClick }: {
  label: string; value: number | null; icon: typeof FileText; tone: string; active: boolean; onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        'flex items-center gap-3 rounded-xl border bg-slate-900 p-4 text-left transition-colors hover:border-slate-600',
        active ? 'border-primary/50 ring-1 ring-primary/30' : 'border-slate-800',
      )}
    >
      <span className={cn('flex size-10 items-center justify-center rounded-full', tone)}>
        <Icon className="size-5" aria-hidden />
      </span>
      <span>
        <span className="block text-xs text-slate-400">{label}</span>
        {value === null ? (
          <span className="mt-1 block h-6 w-8 animate-pulse rounded bg-slate-800" />
        ) : (
          <span className="block text-2xl font-semibold text-white">{value}</span>
        )}
      </span>
    </button>
  );
}

export function TemplatesPage() {
  const router = useRouter();
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [channel, setChannel] = useState('all');
  const [category, setCategory] = useState('all');
  const [language, setLanguage] = useState('all');
  const [tab, setTab] = useState<Tab>('all');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [reload, setReload] = useState(0);

  const [data, setData] = useState<ListResponse | null>(null);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const [libraryOpen, setLibraryOpen] = useState(false);
  const [syncOpen, setSyncOpen] = useState(false);
  const [viewing, setViewing] = useState<{ row: TemplateRow; mode: 'preview' | 'details' } | null>(null);
  const [toDelete, setToDelete] = useState<TemplateRow[] | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [toSubmit, setToSubmit] = useState<TemplateRow | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const query = useMemo(() => {
    const qs = new URLSearchParams({ search, channel, category, language, tab, page: String(page), pageSize: String(pageSize) });
    return qs.toString();
  }, [search, channel, category, language, tab, page, pageSize]);
  const requestKey = `${query}#${reload}`;
  const loading = loadedKey !== requestKey;

  // Debounce the search box.
  useEffect(() => {
    const t = setTimeout(() => {
      setSearch(searchInput.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [searchInput]);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/templates?${query}`)
      .then(async (res) => {
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body?.error || `Could not load templates (HTTP ${res.status})`);
        return body as ListResponse;
      })
      .then((body) => {
        if (cancelled) return;
        setData(body);
        setError(null);
        setLoadedKey(requestKey);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'Could not load templates');
        setLoadedKey(requestKey);
      });
    return () => {
      cancelled = true;
    };
  }, [query, requestKey]);

  const refresh = useCallback(() => {
    setSelected(new Set());
    setReload((n) => n + 1);
  }, []);
  const sync = useTemplateSync(refresh);

  const rows = data?.rows ?? [];
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const allOnPageSelected = rows.length > 0 && rows.every((r) => selected.has(r.id));
  const filtersActive = !!search || channel !== 'all' || category !== 'all' || language !== 'all' || tab !== 'all';

  function toggleAll() {
    setSelected((prev) => {
      const next = new Set(prev);
      if (allOnPageSelected) rows.forEach((r) => next.delete(r.id));
      else rows.forEach((r) => next.add(r.id));
      return next;
    });
  }

  function toggleOne(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function changeFilter(fn: () => void) {
    fn();
    setPage(1);
    setSelected(new Set());
  }

  function exportHref(format: 'csv' | 'json') {
    const qs = new URLSearchParams({ search, channel, category, language, tab, format });
    if (selected.size) qs.set('ids', [...selected].join(','));
    return `/api/templates/export?${qs.toString()}`;
  }

  async function confirmDelete() {
    if (!toDelete) return;
    setDeleting(true);
    try {
      const res = await fetch('/api/templates/bulk-delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: toDelete.map((r) => r.id) }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error || `Delete failed (HTTP ${res.status})`);
      const deleted = (body.deleted ?? []).length;
      const failed = (body.failed ?? []) as { name: string; error: string }[];
      if (deleted) toast.success(`Deleted ${deleted} template${deleted === 1 ? '' : 's'}`);
      if (failed.length) toast.error(`Could not delete ${failed.map((f) => f.name || 'template').join(', ')}: ${failed[0].error}`);
      setToDelete(null);
      refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Delete failed');
    } finally {
      setDeleting(false);
    }
  }

  async function confirmSubmit() {
    if (!toSubmit) return;
    setSubmitting(true);
    try {
      const res = await fetch(`/api/templates/${toSubmit.id}/submit`, { method: 'POST' });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error || `Submission failed (HTTP ${res.status})`);
      toast.success(`"${toSubmit.name}" was submitted to Meta and is now in review.`);
      setToSubmit(null);
      refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Submission failed');
    } finally {
      setSubmitting(false);
    }
  }

  const stats = data?.stats;
  const submittedInDelete = toDelete?.filter((r) => r.meta_template_id).length ?? 0;

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
        <div className="flex items-center gap-3">
          <span className="flex size-11 items-center justify-center rounded-xl bg-primary/15 text-primary">
            <FileText className="size-5" aria-hidden />
          </span>
          <div>
            <h1 className="text-2xl font-bold text-white">Templates</h1>
            <p className="text-sm text-slate-400">Manage WhatsApp message templates and approval status.</p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => setLibraryOpen(true)} className="border-slate-700 text-slate-200">
            <BookOpen className="size-4" aria-hidden /> Template Library
          </Button>
          <Button
            variant="outline"
            onClick={() => {
              setSyncOpen(true);
              void sync.run();
            }}
            disabled={sync.phase.kind === 'running'}
            className="border-slate-700 text-slate-200"
          >
            <RefreshCw className={cn('size-4', sync.phase.kind === 'running' && 'animate-spin')} aria-hidden /> Sync with WhatsApp
          </Button>
          <Link href="/templates/new" className={cn(buttonVariants(), 'bg-primary text-primary-foreground hover:bg-primary/90')}>
            <Plus className="size-4" aria-hidden /> Add Template
          </Link>
        </div>
      </div>

      {data && !data.wabaId && (
        <p className="flex items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-200">
          <AlertTriangle className="size-4 shrink-0" aria-hidden />
          WhatsApp is not connected. You can create drafts, but syncing and submitting need a connected account.{' '}
          <Link href="/settings?tab=whatsapp" className="underline">Connect in Settings</Link>
        </p>
      )}

      {/* Stats */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="Total Templates" value={stats?.total ?? null} icon={FileText} tone="bg-sky-500/15 text-sky-300" active={tab === 'all'} onClick={() => changeFilter(() => setTab('all'))} />
        <StatCard label="Approved" value={stats?.approved ?? null} icon={CheckCircle2} tone="bg-primary/15 text-primary" active={tab === 'approved'} onClick={() => changeFilter(() => setTab('approved'))} />
        <StatCard label="In Review" value={stats?.inReview ?? null} icon={Clock} tone="bg-amber-500/15 text-amber-300" active={tab === 'review'} onClick={() => changeFilter(() => setTab('review'))} />
        <StatCard label="Rejected" value={stats?.rejected ?? null} icon={XCircle} tone="bg-red-500/15 text-red-300" active={tab === 'rejected'} onClick={() => changeFilter(() => setTab('rejected'))} />
      </div>

      {/* Filters */}
      <div className="flex flex-col gap-2 xl:flex-row xl:items-center">
        <label className="relative flex-1">
          <span className="sr-only">Search templates</span>
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-slate-500" aria-hidden />
          <input
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Search template name, message or category…"
            className={`${inputClass} pl-9`}
          />
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <select aria-label="Channel" value={channel} onChange={(e) => changeFilter(() => setChannel(e.target.value))} className={selectClass}>
            <option value="all">All channels</option>
            <option value="whatsapp">WhatsApp</option>
          </select>
          <select aria-label="Category" value={category} onChange={(e) => changeFilter(() => setCategory(e.target.value))} className={selectClass}>
            <option value="all">All categories</option>
            <option value="Marketing">Marketing</option>
            <option value="Utility">Utility</option>
            <option value="Authentication">Authentication</option>
          </select>
          <select aria-label="Language" value={language} onChange={(e) => changeFilter(() => setLanguage(e.target.value))} className={selectClass}>
            <option value="all">All languages</option>
            {(data?.facets.languages ?? []).map((l) => (
              <option key={l} value={l}>{languageLabel(l)} ({l})</option>
            ))}
          </select>
          <div role="tablist" aria-label="Status" className="flex rounded-lg border border-slate-800 bg-slate-900 p-0.5">
            {TABS.map((t) => (
              <button
                key={t.id}
                role="tab"
                aria-selected={tab === t.id}
                type="button"
                onClick={() => changeFilter(() => setTab(t.id))}
                className={cn(
                  'rounded-md px-3 py-1.5 text-sm transition-colors',
                  tab === t.id ? 'bg-primary text-primary-foreground' : 'text-slate-400 hover:text-white',
                )}
              >
                {t.label}
              </button>
            ))}
          </div>
          <select aria-label="Rows per page" value={pageSize} onChange={(e) => changeFilter(() => setPageSize(Number(e.target.value)))} className={selectClass}>
            {[10, 20, 50, 100].map((n) => (
              <option key={n} value={n}>{n} / page</option>
            ))}
          </select>
        </div>
      </div>

      {/* Bulk bar */}
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-800 bg-slate-900 px-3 py-2">
        <label className="flex items-center gap-2 text-sm text-slate-300">
          <input type="checkbox" checked={allOnPageSelected} onChange={toggleAll} disabled={!rows.length} className="size-4 accent-[var(--color-primary)]" />
          {selected.size} selected
        </label>
        <Button
          variant="outline"
          size="sm"
          disabled={!selected.size}
          onClick={() => {
            const pick = rows.filter((r) => selected.has(r.id));
            if (pick.length < selected.size) {
              toast.message('Only templates on this page can be deleted together. Go back to the page with the others.');
            }
            setToDelete(pick);
          }}
          className="border-slate-700 text-slate-300"
        >
          <Trash2 className="size-3.5" aria-hidden /> Delete
        </Button>
        <a href={exportHref('csv')} download className={cn(buttonVariants({ variant: 'outline', size: 'sm' }), 'border-slate-700 text-slate-300')}>
          <Download className="size-3.5" aria-hidden /> Export CSV
        </a>
        <a href={exportHref('json')} download className="text-xs text-slate-400 hover:text-white">JSON</a>
        <span className="ml-auto text-xs text-slate-500">{selected.size ? 'Export includes selected only' : 'Export includes all matching'}</span>
      </div>

      {/* Table */}
      <div className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-900">
        <table className="w-full min-w-[960px] text-sm">
          <thead className="border-b border-slate-800 text-left text-xs text-slate-400">
            <tr>
              <th className="w-10 px-3 py-3"><span className="sr-only">Select</span></th>
              <th className="w-10 px-2 py-3">#</th>
              <th className="px-3 py-3">Template</th>
              <th className="px-3 py-3">Channel</th>
              <th className="px-3 py-3">Category</th>
              <th className="px-3 py-3">Created date</th>
              <th className="px-3 py-3">Language</th>
              <th className="px-3 py-3">Status</th>
              <th className="px-3 py-3">Last synced</th>
              <th className="px-3 py-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody>
            {loading && !data ? (
              Array.from({ length: 5 }, (_, i) => (
                <tr key={i} className="border-b border-slate-800/60">
                  {Array.from({ length: 10 }, (_, j) => (
                    <td key={j} className="px-3 py-4"><div className="h-4 animate-pulse rounded bg-slate-800" /></td>
                  ))}
                </tr>
              ))
            ) : error ? (
              <tr>
                <td colSpan={10} className="px-3 py-12 text-center">
                  <p role="alert" className="text-sm text-red-300">{error}</p>
                  <Button variant="outline" size="sm" onClick={refresh} className="mt-3 border-slate-700 text-slate-300">Try again</Button>
                </td>
              </tr>
            ) : rows.length === 0 ? (
              <tr>
                <td colSpan={10} className="px-3 py-14 text-center">
                  <FileText className="mx-auto mb-2 size-8 text-slate-600" aria-hidden />
                  {filtersActive ? (
                    <p className="text-sm text-slate-400">No templates match these filters.</p>
                  ) : (
                    <>
                      <p className="text-sm text-slate-300">No templates yet.</p>
                      <p className="mt-1 text-xs text-slate-500">Sync your WhatsApp templates, start from the library, or create one.</p>
                      <div className="mt-4 flex justify-center gap-2">
                        <Button variant="outline" size="sm" onClick={() => setLibraryOpen(true)} className="border-slate-700 text-slate-300">Browse library</Button>
                        <Link href="/templates/new" className={cn(buttonVariants({ size: 'sm' }), 'bg-primary text-primary-foreground')}>Add Template</Link>
                      </div>
                    </>
                  )}
                </td>
              </tr>
            ) : (
              rows.map((r, i) => {
                const editable = canEdit(r);
                return (
                  <tr key={r.id} className={cn('border-b border-slate-800/60 last:border-0 hover:bg-slate-800/30', loading && 'opacity-60')}>
                    <td className="px-3 py-3">
                      <input
                        type="checkbox"
                        aria-label={`Select ${r.name}`}
                        checked={selected.has(r.id)}
                        onChange={() => toggleOne(r.id)}
                        className="size-4 accent-[var(--color-primary)]"
                      />
                    </td>
                    <td className="px-2 py-3 text-slate-500">{(data!.page - 1) * data!.pageSize + i + 1}</td>
                    <td className="max-w-[260px] px-3 py-3">
                      <p className="truncate font-medium text-white">{r.name}</p>
                      <p className="truncate text-xs text-slate-500">{r.body_text}</p>
                    </td>
                    <td className="px-3 py-3">
                      <span className="inline-flex items-center gap-1.5 text-slate-300">
                        <MessageCircle className="size-4 text-primary" aria-hidden /> WhatsApp
                      </span>
                    </td>
                    <td className="px-3 py-3"><CategoryBadge category={r.category} /></td>
                    <td className="px-3 py-3 whitespace-nowrap text-slate-300">{formatDate(r.created_at)}</td>
                    <td className="px-3 py-3 text-slate-300">{r.language ?? '—'}</td>
                    <td className="px-3 py-3">
                      <StatusBadge status={r.status} />
                      {r.rejection_reason && <p className="mt-0.5 text-[11px] text-red-300">{r.rejection_reason}</p>}
                    </td>
                    <td className="px-3 py-3 whitespace-nowrap text-xs text-slate-400">{formatDate(r.last_synced_at, true)}</td>
                    <td className="px-3 py-3">
                      <div className="flex justify-end gap-1">
                        <Button variant="ghost" size="icon-sm" aria-label={`Preview ${r.name}`} title="Preview" onClick={() => setViewing({ row: r, mode: 'preview' })} className="text-slate-400 hover:text-white">
                          <Eye className="size-4" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label={`Edit ${r.name}`}
                          title={editable ? 'Edit' : 'Templates in review or disabled cannot be edited'}
                          disabled={!editable}
                          onClick={() => router.push(`/templates/${r.id}/edit`)}
                          className="text-slate-400 hover:text-white"
                        >
                          <Pencil className="size-4" />
                        </Button>
                        <Button variant="ghost" size="icon-sm" aria-label={`Submission details for ${r.name}`} title="Submission details" onClick={() => setViewing({ row: r, mode: 'details' })} className="text-slate-400 hover:text-white">
                          <Info className="size-4" />
                        </Button>
                        {r.status === 'Draft' && !r.meta_template_id && (
                          <Button variant="ghost" size="icon-sm" aria-label={`Submit ${r.name} to Meta`} title="Submit to Meta" onClick={() => setToSubmit(r)} className="text-primary hover:text-primary">
                            <Send className="size-4" />
                          </Button>
                        )}
                        <Button variant="ghost" size="icon-sm" aria-label={`Delete ${r.name}`} title="Delete" onClick={() => setToDelete([r])} className="text-slate-400 hover:bg-red-950/30 hover:text-red-400">
                          <Trash2 className="size-4" />
                        </Button>
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Pagination */}
      {data && data.total > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-slate-400">
          <span>
            Showing {(data.page - 1) * data.pageSize + 1}–{Math.min(data.page * data.pageSize, data.total)} of {data.total} templates
          </span>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" disabled={data.page <= 1} onClick={() => setPage(data.page - 1)} className="border-slate-700 text-slate-300">Previous</Button>
            <span>Page {data.page} / {pages}</span>
            <Button variant="outline" size="sm" disabled={data.page >= pages} onClick={() => setPage(data.page + 1)} className="border-slate-700 text-slate-300">Next</Button>
          </div>
        </div>
      )}

      <TemplateLibraryDialog open={libraryOpen} onOpenChange={setLibraryOpen} />
      <SyncDialog open={syncOpen} onOpenChange={setSyncOpen} phase={sync.phase} onRetry={() => void sync.run()} />
      <TemplateDetailsDialog row={viewing?.row ?? null} mode={viewing?.mode ?? 'preview'} onOpenChange={(o) => !o && setViewing(null)} />

      {/* Delete confirmation */}
      <Dialog open={!!toDelete} onOpenChange={(o) => !o && !deleting && setToDelete(null)}>
        <DialogContent className="border-slate-700 bg-slate-900 sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-white">Delete {toDelete?.length === 1 ? 'template' : `${toDelete?.length} templates`}?</DialogTitle>
            <DialogDescription className="text-slate-400">
              {toDelete?.length === 1 ? <strong className="text-white">{toDelete[0].name}</strong> : 'The selected templates'} will be deleted.
              {submittedInDelete > 0 && (
                <> {submittedInDelete} of them {submittedInDelete === 1 ? 'is' : 'are'} on WhatsApp and will also be deleted from your WhatsApp Business Account. Meta does not let you reuse a deleted template&apos;s name for 30 days.</>
              )}{' '}
              This cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="border-slate-800 bg-slate-900">
            <Button variant="outline" disabled={deleting} onClick={() => setToDelete(null)} className="border-slate-700 text-slate-300">Cancel</Button>
            <Button variant="destructive" disabled={deleting} onClick={() => void confirmDelete()}>
              {deleting && <Loader2 className="size-4 animate-spin" aria-hidden />} Delete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Submit confirmation */}
      <Dialog open={!!toSubmit} onOpenChange={(o) => !o && !submitting && setToSubmit(null)}>
        <DialogContent className="border-slate-700 bg-slate-900 sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-white">Submit to Meta for review?</DialogTitle>
            <DialogDescription className="text-slate-400">
              <strong className="text-white">{toSubmit?.name}</strong> will be sent to your WhatsApp Business Account. It stays “In review” until Meta
              approves or rejects it — use Sync with WhatsApp to refresh the status.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="border-slate-800 bg-slate-900">
            <Button variant="outline" disabled={submitting} onClick={() => setToSubmit(null)} className="border-slate-700 text-slate-300">Cancel</Button>
            <Button disabled={submitting} onClick={() => void confirmSubmit()} className="bg-primary text-primary-foreground hover:bg-primary/90">
              {submitting && <Loader2 className="size-4 animate-spin" aria-hidden />} Submit
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
