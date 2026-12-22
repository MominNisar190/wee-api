'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Loader2 } from 'lucide-react';
import type { TemplateDraft, TemplateRow } from '@/lib/templates/types';
import { statusLabel } from '@/lib/templates/constants';
import { TemplateBuilder } from './template-builder';

type State =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; row: TemplateRow; draft: TemplateDraft; editable: boolean };

export function TemplateEditLoader({ id }: { id: string }) {
  const [state, setState] = useState<State>({ kind: 'loading' });

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/templates/${encodeURIComponent(id)}`)
      .then(async (res) => {
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body?.error || `Could not load the template (HTTP ${res.status})`);
        if (!cancelled) setState({ kind: 'ready', row: body.row, draft: body.draft, editable: body.editable });
      })
      .catch((err: unknown) => {
        if (!cancelled) setState({ kind: 'error', message: err instanceof Error ? err.message : 'Could not load the template' });
      });
    return () => {
      cancelled = true;
    };
  }, [id]);

  if (state.kind === 'loading') {
    return (
      <div className="flex h-64 items-center justify-center" aria-busy="true">
        <Loader2 className="size-6 animate-spin text-primary" aria-label="Loading template" />
      </div>
    );
  }
  if (state.kind === 'error' || !state.editable) {
    const message =
      state.kind === 'error'
        ? state.message
        : `This template is ${statusLabel(state.row.status).toLowerCase()} and cannot be edited. Only drafts and approved, rejected or paused templates can be edited.`;
    return (
      <div className="mx-auto max-w-md rounded-xl border border-slate-800 bg-slate-900 p-6 text-center">
        <p role="alert" className="text-sm text-slate-300">{message}</p>
        <Link href="/templates" className="mt-4 inline-block text-sm text-primary hover:underline">Back to templates</Link>
      </div>
    );
  }
  return (
    <TemplateBuilder
      initialDraft={state.draft}
      template={{ id: state.row.id, status: state.row.status, submitted: !!state.row.meta_template_id }}
    />
  );
}
