'use client';

import { useMemo, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import {
  Bold,
  Braces,
  CheckCircle2,
  Code,
  Copy,
  ExternalLink,
  FileText,
  ImageIcon,
  Italic,
  Loader2,
  Phone,
  Plus,
  Reply,
  ShieldCheck,
  Strikethrough,
  Trash2,
  Upload,
  Video,
  X,
} from 'lucide-react';
import { Button, buttonVariants } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { LIMITS, MEDIA_RULES, TEMPLATE_LANGUAGES, statusLabel } from '@/lib/templates/constants';
import { buildMetaPayload } from '@/lib/templates/payload';
import type {
  ButtonDraft,
  CardButtonDraft,
  CarouselCardDraft,
  HeaderFormat,
  MediaFormat,
  MetaCategory,
  TemplateDraft,
  ValidationIssue,
} from '@/lib/templates/types';
import { issuesFor, validateTemplate } from '@/lib/templates/validate';
import { nextVariable, resizeExamples, variableCount } from '@/lib/templates/variables';
import { cn } from '@/lib/utils';
import { inputClass, selectClass } from './template-badges';
import { WhatsAppPreview } from './whatsapp-preview';

// ── Small building blocks ───────────────────────────────────────────────────

function Section({ title, hint, children, right }: { title: ReactNode; hint?: ReactNode; children: ReactNode; right?: ReactNode }) {
  return (
    <section className="rounded-xl border border-slate-800 bg-slate-900 p-4 sm:p-5">
      <div className="mb-3 flex items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-white">{title}</h2>
          {hint && <p className="mt-0.5 text-xs text-slate-400">{hint}</p>}
        </div>
        {right}
      </div>
      {children}
    </section>
  );
}

function FieldErrors({ messages, id }: { messages: string[]; id?: string }) {
  if (!messages.length) return null;
  return (
    <ul id={id} className="mt-1 space-y-0.5 text-xs text-red-400" role="alert">
      {messages.map((m, i) => <li key={i}>{m}</li>)}
    </ul>
  );
}

function Counter({ value, max }: { value: number; max: number }) {
  return <span className={cn('text-xs tabular-nums', value > max ? 'text-red-400' : 'text-slate-500')}>{value} / {max}</span>;
}

function Pill({ active, onClick, children, disabled }: { active: boolean; onClick: () => void; children: ReactNode; disabled?: boolean }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-40',
        active ? 'border-primary bg-primary text-primary-foreground' : 'border-slate-700 bg-slate-800 text-slate-300 hover:border-slate-500',
      )}
    >
      {children}
    </button>
  );
}

// ── Media upload ────────────────────────────────────────────────────────────

function MediaUploader({
  format,
  handle,
  fileName,
  onUploaded,
  onClear,
  errors,
}: {
  format: MediaFormat;
  handle: string;
  fileName?: string;
  onUploaded: (v: { handle: string; previewUrl: string; fileName: string }) => void;
  onClear: () => void;
  errors: string[];
}) {
  const [uploading, setUploading] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const rule = MEDIA_RULES[format];

  async function upload(file: File) {
    if (!(rule.mime as readonly string[]).includes(file.type)) {
      toast.error(`Unsupported file. Use ${rule.label}.`);
      return;
    }
    if (file.size > rule.maxBytes) {
      toast.error(`File is too large. Use ${rule.label}.`);
      return;
    }
    setUploading(true);
    try {
      const form = new FormData();
      form.append('file', file);
      form.append('format', format);
      const res = await fetch('/api/templates/media', { method: 'POST', body: form });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error || `Upload failed (HTTP ${res.status})`);
      onUploaded({ handle: body.handle, previewUrl: URL.createObjectURL(file), fileName: file.name });
      toast.success('Sample uploaded to Meta');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setUploading(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  }

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={inputRef}
          type="file"
          accept={rule.mime.join(',')}
          className="sr-only"
          id={`upload-${format}`}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void upload(f);
          }}
        />
        <label
          htmlFor={`upload-${format}`}
          className={cn(buttonVariants({ variant: 'outline', size: 'sm' }), 'cursor-pointer border-slate-700 text-slate-300', uploading && 'pointer-events-none opacity-50')}
        >
          {uploading ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <Upload className="size-3.5" aria-hidden />}
          {handle ? 'Replace sample' : `Upload sample ${format.toLowerCase()}`}
        </label>
        {handle && (
          <span className="inline-flex items-center gap-1 text-xs text-primary">
            <CheckCircle2 className="size-3.5" aria-hidden /> {fileName || 'Sample on file'}
            <button type="button" onClick={onClear} aria-label="Remove sample" className="ml-1 text-slate-500 hover:text-red-400">
              <X className="size-3.5" />
            </button>
          </span>
        )}
      </div>
      <p className="mt-1 text-xs text-slate-500">{rule.label}. Meta reviews this sample; you choose the real media when sending.</p>
      <FieldErrors messages={errors} />
    </div>
  );
}

// ── Buttons editor ──────────────────────────────────────────────────────────

const BUTTON_META: Record<ButtonDraft['type'], { label: string; Icon: typeof Reply }> = {
  QUICK_REPLY: { label: 'Quick reply', Icon: Reply },
  URL: { label: 'Visit website', Icon: ExternalLink },
  PHONE_NUMBER: { label: 'Call phone', Icon: Phone },
  COPY_CODE: { label: 'Copy offer code', Icon: Copy },
};

function newButton(type: ButtonDraft['type']): ButtonDraft {
  switch (type) {
    case 'QUICK_REPLY': return { type, text: '' };
    case 'URL': return { type, text: '', url: 'https://', example: '' };
    case 'PHONE_NUMBER': return { type, text: '', phone_number: '+91' };
    case 'COPY_CODE': return { type, example: '' };
  }
}

function ButtonsEditor<T extends ButtonDraft | CardButtonDraft>({
  buttons,
  onChange,
  allowed,
  max,
  base,
  issues,
}: {
  buttons: T[];
  onChange: (b: T[]) => void;
  allowed: T['type'][];
  max: number;
  base: string;
  issues: ValidationIssue[];
}) {
  const update = (i: number, patch: Partial<ButtonDraft>) =>
    onChange(buttons.map((b, j) => (j === i ? ({ ...b, ...patch } as T) : b)));
  const remove = (i: number) => onChange(buttons.filter((_, j) => j !== i));
  const own = issues.filter((x) => x.field === base).map((x) => x.message);

  return (
    <div className="space-y-2">
      {buttons.map((b, i) => {
        const f = `${base}.${i}`;
        const M = BUTTON_META[b.type];
        const errs = issuesFor(issues, f);
        return (
          <div key={i} className="rounded-lg border border-slate-800 bg-slate-950/40 p-3">
            <div className="mb-2 flex items-center justify-between">
              <span className="flex items-center gap-1.5 text-xs font-medium text-slate-300">
                <M.Icon className="size-3.5 text-primary" aria-hidden /> {M.label}
              </span>
              <button type="button" onClick={() => remove(i)} aria-label={`Remove ${M.label} button`} className="text-slate-500 hover:text-red-400">
                <Trash2 className="size-4" />
              </button>
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              {b.type !== 'COPY_CODE' && (
                <label className="text-xs text-slate-400">
                  Button text
                  <input
                    value={b.text}
                    maxLength={40}
                    onChange={(e) => update(i, { text: e.target.value })}
                    placeholder={b.type === 'URL' ? 'Visit website' : b.type === 'PHONE_NUMBER' ? 'Call us' : 'Yes, interested'}
                    className={cn(inputClass, 'mt-1')}
                  />
                  <span className="mt-0.5 block text-right"><Counter value={b.text.length} max={LIMITS.BUTTON_TEXT_MAX} /></span>
                </label>
              )}
              {b.type === 'URL' && (
                <>
                  <label className="text-xs text-slate-400">
                    Website URL
                    <input value={b.url} onChange={(e) => update(i, { url: e.target.value })} placeholder="https://example.com/order/{{1}}" className={cn(inputClass, 'mt-1')} />
                    {!b.url.includes('{{1}}') && (
                      <button type="button" className="mt-1 text-[11px] text-primary hover:underline" onClick={() => update(i, { url: b.url.replace(/\/?$/, '/') + '{{1}}' })}>
                        + Add dynamic part {'{{1}}'} at the end
                      </button>
                    )}
                  </label>
                  {b.url.includes('{{1}}') && (
                    <label className="text-xs text-slate-400 sm:col-span-2">
                      Example for {'{{1}}'} in the URL
                      <input value={b.example ?? ''} onChange={(e) => update(i, { example: e.target.value })} placeholder="order-123" className={cn(inputClass, 'mt-1')} />
                    </label>
                  )}
                </>
              )}
              {b.type === 'PHONE_NUMBER' && (
                <label className="text-xs text-slate-400">
                  Phone number (with country code)
                  <input value={b.phone_number} onChange={(e) => update(i, { phone_number: e.target.value })} inputMode="tel" placeholder="+919876543210" className={cn(inputClass, 'mt-1')} />
                </label>
              )}
              {b.type === 'COPY_CODE' && (
                <label className="text-xs text-slate-400">
                  Offer code
                  <input value={b.example} maxLength={20} onChange={(e) => update(i, { example: e.target.value.toUpperCase() })} placeholder="SAVE20" className={cn(inputClass, 'mt-1')} />
                </label>
              )}
            </div>
            <FieldErrors messages={errs} />
          </div>
        );
      })}

      {buttons.length < max && (
        <div className="flex flex-wrap gap-2">
          {allowed.map((t) => {
            const M = BUTTON_META[t];
            return (
              <Button key={t} type="button" variant="outline" size="sm" onClick={() => onChange([...buttons, newButton(t) as T])} className="border-slate-700 text-slate-300">
                <Plus className="size-3.5" aria-hidden /> {M.label}
              </Button>
            );
          })}
        </div>
      )}
      <FieldErrors messages={own} />
    </div>
  );
}

// ── Variable examples ───────────────────────────────────────────────────────

function ExamplesEditor({ count, examples, onChange, base, issues }: {
  count: number; examples: string[]; onChange: (e: string[]) => void; base: string; issues: ValidationIssue[];
}) {
  if (!count) return null;
  const values = resizeExamples(examples, count);
  return (
    <div className="mt-3 rounded-lg border border-slate-800 bg-slate-950/40 p-3">
      <p className="mb-2 text-xs font-medium text-slate-300">Variable examples <span className="font-normal text-slate-500">— shown to Meta reviewers and in the preview</span></p>
      <div className="grid gap-2 sm:grid-cols-2">
        {values.map((v, i) => (
          <label key={i} className="text-xs text-slate-400">
            {`{{${i + 1}}}`}
            <input
              value={v}
              onChange={(e) => onChange(values.map((x, j) => (j === i ? e.target.value : x)))}
              placeholder={i === 0 ? 'e.g. Priya' : 'Example value'}
              aria-invalid={issues.some((x) => x.field === `${base}.${i}`) || undefined}
              className={cn(inputClass, 'mt-1')}
            />
          </label>
        ))}
      </div>
      <FieldErrors messages={issues.filter((x) => x.field.startsWith(`${base}.`)).map((x) => x.message)} />
    </div>
  );
}

// ── Body editor with formatting toolbar ─────────────────────────────────────

const FORMAT_TOOLS = [
  { label: 'Bold', Icon: Bold, mark: '*' },
  { label: 'Italic', Icon: Italic, mark: '_' },
  { label: 'Strikethrough', Icon: Strikethrough, mark: '~' },
  { label: 'Monospace', Icon: Code, mark: '```' },
] as const;

function BodyEditor({ value, onChange, max, rows = 6, invalid, id }: {
  value: string; onChange: (v: string) => void; max: number; rows?: number; invalid?: boolean; id: string;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);

  function apply(transform: (sel: string) => { text: string; cursorOffset?: number }) {
    const el = ref.current;
    const start = el?.selectionStart ?? value.length;
    const end = el?.selectionEnd ?? value.length;
    const { text, cursorOffset } = transform(value.slice(start, end));
    const next = value.slice(0, start) + text + value.slice(end);
    onChange(next);
    requestAnimationFrame(() => {
      if (!el) return;
      el.focus();
      const pos = start + (cursorOffset ?? text.length);
      el.setSelectionRange(pos, pos);
    });
  }
  function wrap(mark: string) {
    apply((sel) => (sel ? { text: `${mark}${sel}${mark}` } : { text: `${mark}${mark}`, cursorOffset: mark.length }));
  }

  return (
    <div>
      <div className="mb-1.5 flex flex-wrap items-center gap-1 rounded-lg border border-slate-800 bg-slate-950/40 p-1" role="toolbar" aria-label="Formatting">
        {FORMAT_TOOLS.map((t) => (
          <button key={t.label} type="button" title={t.label} aria-label={t.label} onClick={() => wrap(t.mark)} className="rounded p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white">
            <t.Icon className="size-4" />
          </button>
        ))}
        <button
          type="button"
          onClick={() => apply(() => ({ text: `{{${nextVariable(value)}}}` }))}
          className="ml-1 inline-flex items-center gap-1 rounded-md border border-primary/40 bg-primary/10 px-2 py-1 text-xs font-medium text-primary hover:bg-primary/20"
        >
          <Braces className="size-3.5" aria-hidden /> Add variable
        </button>
        <span className="ml-auto pr-1"><Counter value={value.length} max={max} /></span>
      </div>
      <textarea
        id={id}
        ref={ref}
        value={value}
        rows={rows}
        onChange={(e) => onChange(e.target.value)}
        placeholder="Message body. Use {{1}}, {{2}} for variables"
        aria-invalid={invalid || undefined}
        className={cn(inputClass, 'h-auto resize-y py-2 leading-relaxed')}
      />
    </div>
  );
}

// ── Main builder ────────────────────────────────────────────────────────────

export interface BuilderProps {
  initialDraft: TemplateDraft;
  /** Set when editing an existing row. */
  template?: { id: string; status: string; submitted: boolean };
}

type Outcome =
  | { ok: true; title: string; detail: string; metaId?: string | null }
  | { ok: false; title: string; detail: string; issues?: ValidationIssue[] };

export function TemplateBuilder({ initialDraft, template }: BuilderProps) {
  const router = useRouter();
  const [d, setD] = useState<TemplateDraft>(initialDraft);
  const [showErrors, setShowErrors] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState<null | 'save' | 'submit'>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);

  // A failed first submission leaves a saved draft; reuse it on retry.
  const [savedId, setSavedId] = useState<string | null>(null);
  const target = template ?? (savedId ? { id: savedId, status: 'Draft', submitted: false } : undefined);
  const submitted = !!template?.submitted;
  const issues = useMemo(() => validateTemplate(d), [d]);
  const visible = showErrors ? issues : [];
  const errs = (prefix: string) => issuesFor(visible, prefix);

  const set = (patch: Partial<TemplateDraft>) => setD((prev) => ({ ...prev, ...patch }));
  const isOtp = d.templateType === 'otp';
  const carousel = d.carousel.enabled;

  function setCategory(category: MetaCategory) {
    setD((prev) => ({
      ...prev,
      category,
      templateType: category === 'AUTHENTICATION' ? 'otp' : prev.templateType === 'otp' ? 'standard' : prev.templateType,
      carousel: category === 'MARKETING' ? prev.carousel : { ...prev.carousel, enabled: false },
      buttons: category === 'MARKETING' ? prev.buttons : prev.buttons.filter((b) => b.type !== 'COPY_CODE'),
    }));
  }

  function setType(t: 'standard' | 'otp') {
    setD((prev) => ({
      ...prev,
      templateType: t,
      category: t === 'otp' ? 'AUTHENTICATION' : prev.category === 'AUTHENTICATION' ? 'UTILITY' : prev.category,
      carousel: t === 'otp' ? { ...prev.carousel, enabled: false } : prev.carousel,
    }));
  }

  function setHeaderFormat(format: HeaderFormat) {
    setD((prev) => ({ ...prev, header: { format, text: '', textExample: '', mediaHandle: '' } }));
  }

  function toggleCarousel(on: boolean) {
    setD((prev) => ({
      ...prev,
      header: on ? { format: 'NONE', text: '', textExample: '', mediaHandle: '' } : prev.header,
      footer: on ? { text: '' } : prev.footer,
      buttons: on ? [] : prev.buttons,
      carousel: {
        ...prev.carousel,
        enabled: on,
        cards: on && prev.carousel.cards.length === 0 ? [emptyCard(), emptyCard()] : prev.carousel.cards,
      },
    }));
  }

  function updateCard(i: number, patch: Partial<CarouselCardDraft>) {
    setD((prev) => ({
      ...prev,
      carousel: { ...prev.carousel, cards: prev.carousel.cards.map((c, j) => (j === i ? { ...c, ...patch } : c)) },
    }));
  }

  function addOptOut() {
    setD((prev) => {
      const stop: ButtonDraft = { type: 'QUICK_REPLY', text: 'Stop promotions' };
      const has = prev.buttons.some((b) => b.type === 'QUICK_REPLY' && b.text === stop.text);
      // Keep quick replies grouped: new quick reply goes with the others, first.
      const buttons: ButtonDraft[] = has
        ? prev.buttons
        : [stop, ...prev.buttons.filter((b) => b.type === 'QUICK_REPLY'), ...prev.buttons.filter((b) => b.type !== 'QUICK_REPLY')].slice(0, LIMITS.BUTTONS_MAX);
      return { ...prev, footer: { text: 'Reply STOP to unsubscribe' }, buttons };
    });
  }

  function checkValid(): boolean {
    setShowErrors(true);
    if (issues.length) {
      toast.error(issues[0].message);
      requestAnimationFrame(() => document.querySelector('[role="alert"]')?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
      return false;
    }
    return true;
  }

  async function call(url: string, method: string, body?: unknown) {
    const res = await fetch(url, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (typeof data?.templateId === 'string') setSavedId(data.templateId);
      const err = new Error(data?.error || `Request failed (HTTP ${res.status})`) as Error & { issues?: ValidationIssue[] };
      err.issues = data?.issues;
      throw err;
    }
    return data;
  }

  async function saveDraft() {
    if (!checkValid()) return;
    setBusy('save');
    try {
      if (target) await call(`/api/templates/${target.id}`, 'PATCH', { draft: d });
      else await call('/api/templates', 'POST', { draft: d, submit: false });
      toast.success('Draft saved');
      router.push('/templates');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not save');
    } finally {
      setBusy(null);
    }
  }

  async function submit() {
    setBusy('submit');
    try {
      let row: { id: string; status: string; meta_template_id: string | null };
      if (!target) {
        row = (await call('/api/templates', 'POST', { draft: d, submit: true })).row;
      } else if (submitted) {
        row = (await call(`/api/templates/${target.id}`, 'PATCH', { draft: d })).row;
      } else {
        await call(`/api/templates/${target.id}`, 'PATCH', { draft: d });
        row = (await call(`/api/templates/${target.id}/submit`, 'POST')).row;
      }
      setOutcome({
        ok: true,
        title: 'Submitted to Meta',
        detail: `Meta accepted "${d.name}" for review. Status: ${statusLabel(row.status)}. Approval usually takes minutes to a few hours — use Sync with WhatsApp on the Templates page to refresh it.`,
        metaId: row.meta_template_id,
      });
    } catch (err) {
      const e = err as Error & { issues?: ValidationIssue[] };
      setOutcome({ ok: false, title: 'Submission failed', detail: e.message, issues: e.issues });
    } finally {
      setBusy(null);
      setConfirming(false);
    }
  }

  const bodyVars = variableCount(d.body.text);
  const headerHasVar = /\{\{1\}\}/.test(d.header.text);
  const payload = confirming ? buildMetaPayload(d) : null;

  return (
    <div className="space-y-5">
      {/* Title bar */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          <span className="flex size-11 items-center justify-center rounded-xl bg-primary/15 text-primary">
            <FileText className="size-5" aria-hidden />
          </span>
          <div>
            <h1 className="text-2xl font-bold text-white">{template ? 'Edit Template' : 'Create Template'}</h1>
            <p className="text-sm text-slate-400">
              {submitted ? 'Changes are sent to Meta and the template goes back into review.' : 'Design your WhatsApp template with live preview.'}
            </p>
          </div>
        </div>
        <div className="flex gap-2">
          <Link href="/templates" className={cn(buttonVariants({ variant: 'outline' }), 'border-slate-700 text-slate-300')}>Cancel</Link>
          {!submitted && (
            <Button variant="outline" disabled={!!busy} onClick={() => void saveDraft()} className="border-slate-700 text-slate-200">
              {busy === 'save' && <Loader2 className="size-4 animate-spin" aria-hidden />} Save draft
            </Button>
          )}
          <Button disabled={!!busy} onClick={() => checkValid() && setConfirming(true)} className="bg-primary text-primary-foreground hover:bg-primary/90">
            {busy === 'submit' && <Loader2 className="size-4 animate-spin" aria-hidden />} {submitted ? 'Submit changes' : 'Submit'}
          </Button>
        </div>
      </div>

      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="space-y-4">
          {/* Basics */}
          <Section title="Basic information">
            <div className="grid gap-3 md:grid-cols-3">
              <label className="text-xs text-slate-400">
                Template name <span className="text-red-400">*</span>
                <input
                  value={d.name}
                  disabled={submitted}
                  onChange={(e) => set({ name: e.target.value.toLowerCase().replace(/[\s-]+/g, '_') })}
                  placeholder="template_name"
                  aria-invalid={errs('name').length > 0 || undefined}
                  className={cn(inputClass, 'mt-1')}
                />
                <span className="mt-0.5 block text-[11px] text-slate-500">Lowercase letters, numbers and underscores.</span>
                <FieldErrors messages={errs('name')} />
              </label>
              <label className="text-xs text-slate-400">
                Category <span className="text-red-400">*</span>
                <select value={d.category} onChange={(e) => setCategory(e.target.value as MetaCategory)} className={cn(selectClass, 'mt-1 w-full')}>
                  <option value="MARKETING">Marketing</option>
                  <option value="UTILITY">Utility</option>
                  <option value="AUTHENTICATION">Authentication</option>
                </select>
                <FieldErrors messages={errs('category')} />
              </label>
              <label className="text-xs text-slate-400">
                Language <span className="text-red-400">*</span>
                <select value={d.language} disabled={submitted} onChange={(e) => set({ language: e.target.value })} className={cn(selectClass, 'mt-1 w-full')}>
                  {TEMPLATE_LANGUAGES.map((l) => (
                    <option key={l.code} value={l.code}>{l.label} · {l.code}</option>
                  ))}
                </select>
                <FieldErrors messages={errs('language')} />
              </label>
            </div>
          </Section>

          {/* Type */}
          <Section title="Template type">
            <div className="flex flex-wrap gap-2">
              <Pill active={!isOtp} onClick={() => setType('standard')}>Standard</Pill>
              <Pill active={isOtp} onClick={() => setType('otp')}><ShieldCheck className="size-4" aria-hidden /> OTP / one-time password</Pill>
            </div>
            <FieldErrors messages={errs('templateType')} />
          </Section>

          {isOtp ? (
            <Section title="One-time password" hint="Meta writes the message text for authentication templates. You choose the options below.">
              <div className="space-y-3 text-sm text-slate-300">
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={d.otp.addSecurityRecommendation} onChange={(e) => set({ otp: { ...d.otp, addSecurityRecommendation: e.target.checked } })} className="size-4 accent-[var(--color-primary)]" />
                  Add security recommendation (“For your security, do not share this code.”)
                </label>
                <div className="flex flex-wrap items-center gap-2">
                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={d.otp.codeExpirationMinutes !== null}
                      onChange={(e) => set({ otp: { ...d.otp, codeExpirationMinutes: e.target.checked ? 10 : null } })}
                      className="size-4 accent-[var(--color-primary)]"
                    />
                    Show code expiry
                  </label>
                  {d.otp.codeExpirationMinutes !== null && (
                    <label className="flex items-center gap-2 text-xs text-slate-400">
                      <input
                        type="number"
                        min={LIMITS.OTP_EXPIRY_MIN}
                        max={LIMITS.OTP_EXPIRY_MAX}
                        value={d.otp.codeExpirationMinutes}
                        onChange={(e) => set({ otp: { ...d.otp, codeExpirationMinutes: Number(e.target.value) } })}
                        className={cn(inputClass, 'w-20')}
                        aria-label="Expiry in minutes"
                      />
                      minutes
                    </label>
                  )}
                </div>
                <FieldErrors messages={errs('otp.codeExpirationMinutes')} />
                <label className="block text-xs text-slate-400">
                  Copy-code button text
                  <input value={d.otp.buttonText} maxLength={40} onChange={(e) => set({ otp: { ...d.otp, buttonText: e.target.value } })} className={cn(inputClass, 'mt-1 max-w-xs')} />
                </label>
                <FieldErrors messages={errs('otp.buttonText')} />
              </div>
            </Section>
          ) : (
            <>
              {/* Header */}
              <Section title={<>Header <span className="font-normal text-slate-500">(optional)</span></>} hint="Add a title or choose which type of media you'll use for this header.">
                <div className="flex flex-wrap gap-2">
                  {([
                    ['NONE', 'None', null],
                    ['TEXT', 'Text', null],
                    ['IMAGE', 'Image', ImageIcon],
                    ['VIDEO', 'Video', Video],
                    ['DOCUMENT', 'Document', FileText],
                  ] as const).map(([f, label, Icon]) => (
                    <Pill key={f} active={d.header.format === f} disabled={carousel && f !== 'NONE'} onClick={() => setHeaderFormat(f)}>
                      {Icon && <Icon className="size-4" aria-hidden />} {label}
                    </Pill>
                  ))}
                </div>
                {carousel && <p className="mt-2 text-xs text-slate-500">Carousel templates use media on each card instead of a header.</p>}
                {d.header.format === 'TEXT' && (
                  <div className="mt-3">
                    <div className="flex items-center gap-2">
                      <input
                        value={d.header.text}
                        maxLength={80}
                        onChange={(e) => set({ header: { ...d.header, text: e.target.value } })}
                        placeholder="Header text"
                        aria-label="Header text"
                        aria-invalid={errs('header.text').length > 0 || undefined}
                        className={inputClass}
                      />
                      {!headerHasVar && (
                        <Button type="button" variant="outline" size="sm" onClick={() => set({ header: { ...d.header, text: `${d.header.text}{{1}}` } })} className="shrink-0 border-slate-700 text-slate-300">
                          <Braces className="size-3.5" aria-hidden /> Variable
                        </Button>
                      )}
                    </div>
                    <div className="mt-0.5 text-right"><Counter value={d.header.text.length} max={LIMITS.HEADER_TEXT_MAX} /></div>
                    <FieldErrors messages={errs('header.text')} />
                    {headerHasVar && (
                      <label className="mt-2 block text-xs text-slate-400">
                        Example for {'{{1}}'}
                        <input value={d.header.textExample} onChange={(e) => set({ header: { ...d.header, textExample: e.target.value } })} className={cn(inputClass, 'mt-1')} />
                        <FieldErrors messages={errs('header.textExample')} />
                      </label>
                    )}
                  </div>
                )}
                {(d.header.format === 'IMAGE' || d.header.format === 'VIDEO' || d.header.format === 'DOCUMENT') && (
                  <div className="mt-3">
                    <MediaUploader
                      format={d.header.format}
                      handle={d.header.mediaHandle}
                      fileName={d.header.mediaFileName}
                      errors={errs('header.media')}
                      onUploaded={(v) => set({ header: { ...d.header, mediaHandle: v.handle, mediaPreviewUrl: v.previewUrl, mediaFileName: v.fileName } })}
                      onClear={() => set({ header: { ...d.header, mediaHandle: '', mediaPreviewUrl: undefined, mediaFileName: undefined } })}
                    />
                  </div>
                )}
              </Section>

              {/* Body + footer */}
              <Section title={<>Body <span className="text-red-400">*</span></>}>
                <BodyEditor id="template-body" value={d.body.text} max={LIMITS.BODY_MAX} invalid={errs('body.text').length > 0} onChange={(text) => set({ body: { text, examples: resizeExamples(d.body.examples, variableCount(text)) } })} />
                <p className="mt-1.5 text-xs text-slate-500">
                  Formatting: *bold* _italic_ ~strikethrough~ ```monospace```. Meta rejects a body that starts or ends with a variable or is mostly variables — finish the sentence after the last {'{{…}}'}.
                </p>
                <FieldErrors messages={errs('body.text')} />
                <ExamplesEditor count={bodyVars} examples={d.body.examples} base="body.examples" issues={visible} onChange={(examples) => set({ body: { ...d.body, examples } })} />

                {!carousel && (
                  <div className="mt-4">
                    <div className="flex items-center justify-between">
                      <label htmlFor="template-footer" className="text-sm font-semibold text-white">Footer <span className="font-normal text-slate-500">(optional)</span></label>
                      <Counter value={d.footer.text.length} max={LIMITS.FOOTER_MAX} />
                    </div>
                    <input
                      id="template-footer"
                      value={d.footer.text}
                      maxLength={80}
                      onChange={(e) => set({ footer: { text: e.target.value } })}
                      placeholder="Add a short line of text to the bottom of your message template."
                      className={cn(inputClass, 'mt-1.5')}
                    />
                    <FieldErrors messages={errs('footer.text')} />
                    {d.category === 'MARKETING' && (
                      <button type="button" onClick={addOptOut} className="mt-1.5 text-xs text-primary hover:underline">
                        + Add opt-out (footer “Reply STOP to unsubscribe” + a “Stop promotions” button)
                      </button>
                    )}
                  </div>
                )}
              </Section>

              {/* Carousel */}
              <Section
                title={
                  <label className="flex items-center gap-2">
                    <input type="checkbox" checked={carousel} disabled={d.category !== 'MARKETING'} onChange={(e) => toggleCarousel(e.target.checked)} className="size-4 accent-[var(--color-primary)]" />
                    Carousel template <span className="font-normal text-slate-500">(2–10 swipe cards, each with media + buttons)</span>
                  </label>
                }
                hint={d.category !== 'MARKETING' ? 'Carousel is available for Marketing templates only.' : undefined}
              >
                {carousel && (
                  <div className="space-y-3">
                    <div className="flex gap-2">
                      <Pill active={d.carousel.format === 'IMAGE'} onClick={() => set({ carousel: { ...d.carousel, format: 'IMAGE', cards: d.carousel.cards.map((c) => ({ ...c, mediaHandle: '', mediaPreviewUrl: undefined, mediaFileName: undefined })) } })}>
                        <ImageIcon className="size-4" aria-hidden /> Image cards
                      </Pill>
                      <Pill active={d.carousel.format === 'VIDEO'} onClick={() => set({ carousel: { ...d.carousel, format: 'VIDEO', cards: d.carousel.cards.map((c) => ({ ...c, mediaHandle: '', mediaPreviewUrl: undefined, mediaFileName: undefined })) } })}>
                        <Video className="size-4" aria-hidden /> Video cards
                      </Pill>
                    </div>
                    {d.carousel.cards.map((card, i) => (
                      <div key={i} className="rounded-lg border border-slate-800 bg-slate-950/40 p-3">
                        <div className="mb-2 flex items-center justify-between">
                          <span className="text-xs font-semibold text-slate-200">Card {i + 1}</span>
                          <button
                            type="button"
                            disabled={d.carousel.cards.length <= LIMITS.CAROUSEL_MIN_CARDS}
                            onClick={() => set({ carousel: { ...d.carousel, cards: d.carousel.cards.filter((_, j) => j !== i) } })}
                            aria-label={`Remove card ${i + 1}`}
                            className="text-slate-500 hover:text-red-400 disabled:opacity-30"
                          >
                            <Trash2 className="size-4" />
                          </button>
                        </div>
                        <MediaUploader
                          format={d.carousel.format}
                          handle={card.mediaHandle}
                          fileName={card.mediaFileName}
                          errors={errs(`carousel.cards.${i}.media`)}
                          onUploaded={(v) => updateCard(i, { mediaHandle: v.handle, mediaPreviewUrl: v.previewUrl, mediaFileName: v.fileName })}
                          onClear={() => updateCard(i, { mediaHandle: '', mediaPreviewUrl: undefined, mediaFileName: undefined })}
                        />
                        <div className="mt-3">
                          <BodyEditor id={`card-${i}-body`} rows={3} value={card.body} max={LIMITS.CARD_BODY_MAX} onChange={(body) => updateCard(i, { body, bodyExamples: resizeExamples(card.bodyExamples, variableCount(body)) })} />
                          <FieldErrors messages={errs(`carousel.cards.${i}.body`)} />
                          <ExamplesEditor count={variableCount(card.body)} examples={card.bodyExamples} base={`carousel.cards.${i}.bodyExamples`} issues={visible} onChange={(bodyExamples) => updateCard(i, { bodyExamples })} />
                        </div>
                        <div className="mt-3">
                          <ButtonsEditor<CardButtonDraft>
                            buttons={card.buttons}
                            onChange={(buttons) => updateCard(i, { buttons })}
                            allowed={['QUICK_REPLY', 'URL', 'PHONE_NUMBER']}
                            max={LIMITS.CARD_BUTTONS_MAX}
                            base={`carousel.cards.${i}.buttons`}
                            issues={visible}
                          />
                        </div>
                      </div>
                    ))}
                    {d.carousel.cards.length < LIMITS.CAROUSEL_MAX_CARDS && (
                      <Button type="button" variant="outline" size="sm" onClick={() => set({ carousel: { ...d.carousel, cards: [...d.carousel.cards, emptyCard(d.carousel.cards[0])] } })} className="border-slate-700 text-slate-300">
                        <Plus className="size-3.5" aria-hidden /> Add card
                      </Button>
                    )}
                    <FieldErrors messages={visible.filter((x) => x.field === 'carousel.cards' || x.field === 'carousel').map((x) => x.message)} />
                  </div>
                )}
              </Section>

              {/* Buttons */}
              {!carousel && (
                <Section
                  title={<>Buttons <span className="font-normal text-slate-500">(optional)</span></>}
                  hint={`Create buttons that let customers respond to your message or take action. Up to ${LIMITS.BUTTONS_MAX}; quick replies stay grouped together.`}
                >
                  <ButtonsEditor<ButtonDraft>
                    buttons={d.buttons}
                    onChange={(buttons) => set({ buttons })}
                    allowed={d.category === 'MARKETING' ? ['QUICK_REPLY', 'URL', 'PHONE_NUMBER', 'COPY_CODE'] : ['QUICK_REPLY', 'URL', 'PHONE_NUMBER']}
                    max={LIMITS.BUTTONS_MAX}
                    base="buttons"
                    issues={visible}
                  />
                </Section>
              )}
            </>
          )}

          {showErrors && issues.length > 0 && (
            <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-300">
              Fix {issues.length} problem{issues.length === 1 ? '' : 's'} above before saving or submitting.
            </p>
          )}
        </div>

        <aside className="lg:sticky lg:top-4">
          <p className="mb-2 text-center text-xs text-slate-500">Live preview</p>
          <WhatsAppPreview draft={d} />
        </aside>
      </div>

      {/* Confirm submission */}
      <Dialog open={confirming} onOpenChange={(o) => !busy && setConfirming(o)}>
        <DialogContent className="max-h-[90vh] overflow-y-auto border-slate-700 bg-slate-900 sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="text-white">{submitted ? 'Submit changes to Meta?' : 'Submit to Meta for review?'}</DialogTitle>
            <DialogDescription className="text-slate-400">
              <strong className="text-white">{d.name}</strong> ({d.language}, {d.category.toLowerCase()}) will be sent to your connected WhatsApp Business
              Account. It stays “In review” until Meta approves or rejects it.
              {submitted && ' Editing an approved template is limited by Meta to once a day.'}
            </DialogDescription>
          </DialogHeader>
          {payload && (
            <details className="rounded-lg border border-slate-800 bg-slate-950 p-2 text-xs text-slate-400">
              <summary className="cursor-pointer text-slate-300">Payload sent to Meta</summary>
              <pre className="mt-2 max-h-60 overflow-auto whitespace-pre-wrap">{JSON.stringify(payload, null, 2)}</pre>
            </details>
          )}
          <DialogFooter className="border-slate-800 bg-slate-900">
            <Button variant="outline" disabled={!!busy} onClick={() => setConfirming(false)} className="border-slate-700 text-slate-300">Cancel</Button>
            <Button disabled={!!busy} onClick={() => void submit()} className="bg-primary text-primary-foreground hover:bg-primary/90">
              {busy === 'submit' && <Loader2 className="size-4 animate-spin" aria-hidden />} Submit
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Result */}
      <Dialog open={!!outcome} onOpenChange={(o) => !o && setOutcome(null)}>
        <DialogContent className="border-slate-700 bg-slate-900 sm:max-w-md">
          {outcome && (
            <>
              <DialogHeader>
                <DialogTitle className={cn('flex items-center gap-2', outcome.ok ? 'text-primary' : 'text-red-300')}>
                  {outcome.ok ? <CheckCircle2 className="size-5" aria-hidden /> : <X className="size-5" aria-hidden />}
                  {outcome.title}
                </DialogTitle>
                <DialogDescription className="text-slate-300">{outcome.detail}</DialogDescription>
              </DialogHeader>
              {outcome.ok && outcome.metaId && <p className="text-xs text-slate-400">Meta template ID: <code>{outcome.metaId}</code></p>}
              {!outcome.ok && outcome.issues && outcome.issues.length > 1 && (
                <ul className="list-disc space-y-0.5 pl-5 text-xs text-red-300">
                  {outcome.issues.map((x, i) => <li key={i}>{x.message}</li>)}
                </ul>
              )}
              <DialogFooter className="border-slate-800 bg-slate-900">
                {outcome.ok ? (
                  <Button onClick={() => router.push('/templates')} className="bg-primary text-primary-foreground hover:bg-primary/90">Back to templates</Button>
                ) : (
                  <Button variant="outline" onClick={() => setOutcome(null)} className="border-slate-700 text-slate-300">Keep editing</Button>
                )}
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function emptyCard(like?: CarouselCardDraft): CarouselCardDraft {
  // New cards copy the button layout of card 1 (Meta requires identical layouts).
  return {
    mediaHandle: '',
    body: '',
    bodyExamples: [],
    buttons: like ? like.buttons.map((b) => ({ ...b })) : [{ type: 'QUICK_REPLY', text: 'Shop now' }],
  };
}
