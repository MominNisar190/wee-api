'use client';

import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { draftFromRow } from '@/lib/templates/payload';
import { languageLabel } from '@/lib/templates/constants';
import type { TemplateRow } from '@/lib/templates/types';
import { CategoryBadge, StatusBadge, formatDate } from './template-badges';
import { WhatsAppPreview } from './whatsapp-preview';

const REJECTION_HELP: Record<string, string> = {
  ABUSIVE_CONTENT: 'Meta found the content abusive or against policy.',
  INCORRECT_CATEGORY: 'The category does not match the content. Promotional content must use Marketing.',
  INVALID_FORMAT: 'The format is invalid — check variables, examples and buttons.',
  SCAM: 'Meta flagged the content as a possible scam.',
  TAG_CONTENT_MISMATCH: 'The content does not match the selected category or language.',
};

type SubmissionResponse = {
  ok?: boolean;
  error?: { message?: string; code?: number | null; subcode?: number | null; trace?: string | null };
  response?: { id?: string; status?: string; category?: string };
  submitted_at?: string;
  attempted_at?: string;
  edited_at?: string;
} | null;

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[140px_1fr] gap-2 border-b border-slate-800/70 py-2 text-sm last:border-0">
      <dt className="text-slate-500">{label}</dt>
      <dd className="min-w-0 break-words text-slate-200">{children}</dd>
    </div>
  );
}

export function TemplateDetailsDialog({
  row,
  mode,
  onOpenChange,
}: {
  row: TemplateRow | null;
  mode: 'preview' | 'details';
  onOpenChange: (open: boolean) => void;
}) {
  const response = (row?.submission_response ?? null) as SubmissionResponse;

  return (
    <Dialog open={!!row} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto border-slate-700 bg-slate-950 sm:max-w-3xl">
        {row && (
          <>
            <DialogHeader>
              <DialogTitle className="flex flex-wrap items-center gap-2 text-white">
                {row.name}
                <StatusBadge status={row.status} />
              </DialogTitle>
              <DialogDescription className="text-slate-400">
                {mode === 'preview' ? 'How this template looks on WhatsApp, with example values.' : 'Submission and review details from Meta.'}
              </DialogDescription>
            </DialogHeader>

            <div className="grid gap-6 md:grid-cols-[1fr_300px]">
              <dl>
                <Row label="Category"><CategoryBadge category={row.category} /></Row>
                <Row label="Language">{languageLabel(row.language)} ({row.language ?? '—'})</Row>
                <Row label="Type">{row.template_type === 'otp' ? 'OTP / one-time password' : 'Standard'}</Row>
                <Row label="Meta status">{row.meta_status ?? 'Not submitted'}</Row>
                <Row label="Meta template ID"><code className="text-xs">{row.meta_template_id ?? '—'}</code></Row>
                <Row label="WABA ID"><code className="text-xs">{row.waba_id ?? '—'}</code></Row>
                <Row label="Quality">{row.quality_score ?? '—'}</Row>
                {row.rejection_reason && (
                  <Row label="Rejection reason">
                    <span className="text-red-300">{row.rejection_reason}</span>
                    {REJECTION_HELP[row.rejection_reason] && (
                      <span className="block text-xs text-slate-400">{REJECTION_HELP[row.rejection_reason]}</span>
                    )}
                  </Row>
                )}
                <Row label="Created">{formatDate(row.created_at, true)}</Row>
                <Row label="Submitted">{formatDate(row.submitted_at, true)}</Row>
                <Row label="Last synced">{formatDate(row.last_synced_at, true)}</Row>
                {response && (
                  <Row label="Last submission">
                    {response.ok ? (
                      <span className="text-primary">
                        Accepted by Meta{response.response?.status ? ` — ${response.response.status}` : ''}
                        {response.edited_at ? ' (edit)' : ''}
                      </span>
                    ) : (
                      <span className="text-red-300">
                        Failed: {response.error?.message ?? 'unknown error'}
                        {response.error?.code ? ` (code ${response.error.code}${response.error.subcode ? `/${response.error.subcode}` : ''})` : ''}
                        {response.error?.trace && <span className="block text-xs text-slate-500">Meta trace id: {response.error.trace}</span>}
                      </span>
                    )}
                  </Row>
                )}
              </dl>
              <WhatsAppPreview draft={draftFromRow(row)} />
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
