'use client';

import { useCallback, useState } from 'react';
import { AlertTriangle, CheckCircle2, Loader2, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import type { SyncResult } from '@/lib/templates/sync';

export type Phase =
  | { kind: 'idle' }
  | { kind: 'running'; step: 'fetch' | 'save'; fetched: number; processed: number; total: number }
  | { kind: 'done'; result: SyncResult }
  | { kind: 'error'; message: string };

async function readStream(res: Response, onLine: (obj: Record<string, unknown>) => void) {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) onLine(JSON.parse(line));
    }
  }
  if (buf.trim()) onLine(JSON.parse(buf));
}

/** Sync state machine. Call `run()` from a click handler. */
export function useTemplateSync(onSynced: () => void) {
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });

  const run = useCallback(async () => {
    setPhase({ kind: 'running', step: 'fetch', fetched: 0, processed: 0, total: 0 });
    try {
      const res = await fetch('/api/whatsapp/templates/sync?stream=1', { method: 'POST' });
      if (!res.ok || !res.body) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data?.error || `Sync failed (HTTP ${res.status})`);
      }
      let finished = false;
      await readStream(res, (msg) => {
        if (msg.type === 'progress') {
          setPhase((p) => {
            const prev = p.kind === 'running' ? p : { kind: 'running' as const, step: 'fetch' as const, fetched: 0, processed: 0, total: 0 };
            return msg.phase === 'fetch'
              ? { ...prev, step: 'fetch', fetched: Number(msg.fetched) }
              : { ...prev, step: 'save', processed: Number(msg.processed), total: Number(msg.total) };
          });
        } else if (msg.type === 'done') {
          finished = true;
          const result = msg.result as SyncResult;
          setPhase({ kind: 'done', result });
          onSynced();
          if (result.failed) toast.error(`${result.failed} template(s) failed to sync`);
          else toast.success(`Synced ${result.total} template${result.total === 1 ? '' : 's'} from WhatsApp`);
        } else if (msg.type === 'error') {
          finished = true;
          setPhase({ kind: 'error', message: String(msg.error) });
        }
      });
      if (!finished) throw new Error('The sync was interrupted. Try again.');
    } catch (err) {
      setPhase({ kind: 'error', message: err instanceof Error ? err.message : 'Sync failed' });
    }
  }, [onSynced]);

  return { phase, run };
}

export function SyncDialog({
  open,
  onOpenChange,
  phase,
  onRetry,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  phase: Phase;
  onRetry: () => void;
}) {
  const running = phase.kind === 'running';
  const pct = phase.kind === 'running' && phase.step === 'save' && phase.total > 0 ? Math.round((phase.processed / phase.total) * 100) : null;

  return (
    <Dialog open={open} onOpenChange={(o) => !running && onOpenChange(o)}>
      <DialogContent className="border-slate-700 bg-slate-900 sm:max-w-md" showCloseButton={!running}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-white">
            <RefreshCw className={`size-4 ${running ? 'animate-spin' : ''}`} aria-hidden />
            Sync with WhatsApp
          </DialogTitle>
          <DialogDescription className="text-slate-400">
            Imports every template from your connected WhatsApp Business Account and refreshes approval status.
          </DialogDescription>
        </DialogHeader>

        <div aria-live="polite" className="space-y-3 text-sm">
          {phase.kind === 'running' && (
            <>
              <p className="flex items-center gap-2 text-slate-300">
                <Loader2 className="size-4 animate-spin text-primary" aria-hidden />
                {phase.step === 'fetch'
                  ? `Fetching templates from Meta… ${phase.fetched} received`
                  : `Saving templates… ${phase.processed} of ${phase.total}`}
              </p>
              <div className="h-2 overflow-hidden rounded-full bg-slate-800" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct ?? undefined}>
                <div
                  className={`h-full rounded-full bg-primary transition-all ${pct === null ? 'w-1/3 animate-pulse' : ''}`}
                  style={pct === null ? undefined : { width: `${pct}%` }}
                />
              </div>
            </>
          )}

          {phase.kind === 'done' && (
            <>
              <p className="flex items-center gap-2 text-white">
                {phase.result.failed ? (
                  <AlertTriangle className="size-4 text-amber-400" aria-hidden />
                ) : (
                  <CheckCircle2 className="size-4 text-primary" aria-hidden />
                )}
                {phase.result.total} template{phase.result.total === 1 ? '' : 's'} found on WhatsApp
              </p>
              <dl className="grid grid-cols-3 gap-2 text-center">
                {[
                  ['New', phase.result.inserted],
                  ['Updated', phase.result.updated],
                  ['Unchanged', phase.result.unchanged],
                  ['Removed on Meta', phase.result.removed],
                  ['Drafts kept', phase.result.skippedDrafts.length],
                  ['Failed', phase.result.failed],
                ].map(([label, n]) => (
                  <div key={label} className="rounded-lg border border-slate-800 bg-slate-950/50 p-2">
                    <dt className="text-[11px] text-slate-500">{label}</dt>
                    <dd className={`text-lg font-semibold ${label === 'Failed' && Number(n) > 0 ? 'text-red-400' : 'text-white'}`}>{n}</dd>
                  </div>
                ))}
              </dl>
              {phase.result.skippedDrafts.length > 0 && (
                <p className="text-xs text-amber-300">
                  Local drafts with the same name as a WhatsApp template were kept unchanged:{' '}
                  {phase.result.skippedDrafts.map((d) => `${d.name} (${d.language})`).join(', ')}. Rename them before submitting.
                </p>
              )}
              {phase.result.errors.length > 0 && (
                <ul className="max-h-32 space-y-1 overflow-y-auto text-xs text-red-300">
                  {phase.result.errors.map((e, i) => (
                    <li key={i}>
                      {e.name} ({e.language}): {e.message}
                    </li>
                  ))}
                </ul>
              )}
              {phase.result.truncated && (
                <p className="text-xs text-amber-300">
                  Meta returned more pages than the sync limit; some templates were not imported, and none were marked removed.
                </p>
              )}
            </>
          )}

          {phase.kind === 'error' && (
            <p role="alert" className="flex items-start gap-2 rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-red-300">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
              {phase.message}
            </p>
          )}
        </div>

        <DialogFooter className="border-slate-800 bg-slate-900">
          {phase.kind === 'error' && (
            <Button onClick={onRetry} className="bg-primary text-primary-foreground hover:bg-primary/90">
              Try again
            </Button>
          )}
          <Button variant="outline" disabled={running} onClick={() => onOpenChange(false)} className="border-slate-700 text-slate-300">
            {running ? 'Syncing…' : 'Close'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
