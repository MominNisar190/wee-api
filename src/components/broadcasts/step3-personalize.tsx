'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { Contact, CustomField, MessageTemplate } from '@/types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { ArrowLeft, ArrowRight, FileVideo, Image as ImageIcon, Loader2, Paperclip, Upload, X } from 'lucide-react';
import { isMapped, templateExtraParams } from '@/lib/broadcasts/template-params';
import { resolveMapping } from '@/lib/broadcasts/resolve-variables';
import { draftFromRow } from '@/lib/templates/payload';
import { WhatsAppPreview } from '@/components/templates/whatsapp-preview';
import type { TemplateDraft, TemplateRow } from '@/lib/templates/types';

type VariableType = 'static' | 'field' | 'custom_field';

interface VariableMapping {
  type: VariableType;
  value: string;
}

interface Step3Props {
  template: MessageTemplate;
  variables: Record<string, VariableMapping>;
  onUpdate: (variables: Record<string, VariableMapping>) => void;
  headerMediaUrl: string;
  onHeaderMediaUrlChange: (url: string) => void;
  onNext: () => void;
  onBack: () => void;
}

const contactFields = [
  { value: 'name', label: 'Contact Name' },
  { value: 'phone', label: 'Phone Number' },
  { value: 'email', label: 'Email Address' },
  { value: 'company', label: 'Company' },
];

const SAMPLE_CONTACT: Contact = {
  id: 'sample',
  user_id: '',
  name: 'John Doe',
  phone: '+1234567890',
  email: 'john@example.com',
  company: 'Acme Corp',
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
};

export function Step3Personalize({
  template,
  variables,
  onUpdate,
  headerMediaUrl,
  onHeaderMediaUrlChange,
  onNext,
  onBack,
}: Step3Props) {
  const [customFields, setCustomFields] = useState<CustomField[]>([]);
  const [loadingFields, setLoadingFields] = useState(true);
  const [firstContact, setFirstContact] = useState<Contact | null>(null);
  const [firstContactCustomValues, setFirstContactCustomValues] = useState<
    Map<string, string>
  >(new Map());
  const [loadingPreview, setLoadingPreview] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [previewObjectUrl, setPreviewObjectUrl] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Load user's custom fields + a representative contact for the
  // live preview. Fall back to sample data if no contacts exist yet.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const supabase = createClient();
      const [fieldsRes, contactRes] = await Promise.all([
        supabase.from('custom_fields').select('*').order('field_name'),
        supabase
          .from('contacts')
          .select('*')
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle(),
      ]);
      if (cancelled) return;

      setCustomFields(fieldsRes.data ?? []);
      setLoadingFields(false);

      const contact = contactRes.data ?? null;
      setFirstContact(contact);

      if (contact) {
        const { data: customVals } = await supabase
          .from('contact_custom_values')
          .select('custom_field_id, value')
          .eq('contact_id', contact.id);
        if (!cancelled) {
          const map = new Map<string, string>();
          for (const row of customVals ?? []) {
            map.set(row.custom_field_id, row.value ?? '');
          }
          setFirstContactCustomValues(map);
        }
      }
      setLoadingPreview(false);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Revoke the local object URL when component unmounts or URL changes
  useEffect(() => {
    return () => {
      if (previewObjectUrl) URL.revokeObjectURL(previewObjectUrl);
    };
  }, [previewObjectUrl]);

  async function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;

    // Local preview for images
    if (file.type.startsWith('image/')) {
      if (previewObjectUrl) URL.revokeObjectURL(previewObjectUrl);
      setPreviewObjectUrl(URL.createObjectURL(file));
    } else {
      setPreviewObjectUrl(null);
    }

    setUploading(true);
    setUploadError(null);

    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await fetch('/api/uploads/media', { method: 'POST', body: fd });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Upload failed');
      onHeaderMediaUrlChange(data.url);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Upload failed');
      setPreviewObjectUrl(null);
    } finally {
      setUploading(false);
      // Reset input so the same file can be re-selected after clearing
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }

  function handleClearMedia() {
    onHeaderMediaUrlChange('');
    setPreviewObjectUrl(null);
    setUploadError(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  }

  const placeholders = useMemo(() => {
    const matches = template.body_text.match(/\{\{(\d+)\}\}/g);
    if (!matches) return [];
    return [...new Set(matches)].sort();
  }, [template.body_text]);

  const hasMediaHeader =
    template.header_type === 'image' ||
    template.header_type === 'video' ||
    template.header_type === 'document';

  const mediaHeaderLabel: Record<string, string> = {
    image: 'Image',
    video: 'Video',
    document: 'Document',
  };

  /**
   * A placeholder is "unmapped" if the user hasn't picked either a
   * static value or a field/custom-field source. Blocks Next until
   * every placeholder has something — otherwise the broadcast would
   * ship with empty strings and confuse recipients.
   */
  const unmappedKeys = useMemo(() => {
    const missing: string[] = [];
    for (const placeholder of placeholders) {
      const key = placeholder.replace(/^\{\{|\}\}$/g, '');
      const mapping = variables[key];
      if (!mapping || !mapping.value?.trim()) {
        missing.push(placeholder);
      }
    }
    return missing;
  }, [placeholders, variables]);

  const mediaUrlMissing = hasMediaHeader && !headerMediaUrl.trim();

  const extraParams = useMemo(() => templateExtraParams(template), [template]);
  const unmappedExtras = extraParams.filter((p) => !isMapped(p, variables[p.key])).map((p) => p.label);

  function mappingFields(key: string, mapping: VariableMapping) {
    return (
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <label className="mb-1.5 block text-xs font-medium text-slate-400">Mapping Type</label>
          <Select
            value={mapping.type}
            onValueChange={(val) => updateVariable(key, { type: (val ?? 'static') as VariableType, value: '' })}
          >
            <SelectTrigger className="w-full border-slate-700 bg-slate-800 text-white">
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="border-slate-700 bg-slate-800">
              <SelectItem value="static">Static Value</SelectItem>
              <SelectItem value="field">Contact Field</SelectItem>
              <SelectItem value="custom_field">Custom Field</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div>
          <label className="mb-1.5 block text-xs font-medium text-slate-400">
            {mapping.type === 'static' ? 'Value' : 'Field'}
          </label>
          {mapping.type === 'static' ? (
            <Input
              value={mapping.value ?? ''}
              onChange={(e) => updateVariable(key, { value: e.target.value })}
              placeholder="Enter value..."
              className="border-slate-700 bg-slate-800 text-white placeholder:text-slate-500"
            />
          ) : mapping.type === 'field' ? (
            <Select value={mapping.value || ''} onValueChange={(val) => updateVariable(key, { value: val ?? '' })}>
              <SelectTrigger className="w-full border-slate-700 bg-slate-800 text-white">
                <SelectValue placeholder="Select field..." />
              </SelectTrigger>
              <SelectContent className="border-slate-700 bg-slate-800">
                {contactFields.map((field) => (
                  <SelectItem key={field.value} value={field.value}>
                    {field.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <Select value={mapping.value || ''} onValueChange={(val) => updateVariable(key, { value: val ?? '' })}>
              <SelectTrigger className="w-full border-slate-700 bg-slate-800 text-white">
                <SelectValue
                  placeholder={
                    loadingFields ? 'Loading…' : customFields.length === 0 ? 'No custom fields' : 'Select custom field…'
                  }
                />
              </SelectTrigger>
              <SelectContent className="border-slate-700 bg-slate-800">
                {customFields.map((f) => (
                  <SelectItem key={f.id} value={f.id}>
                    {f.field_name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </div>
      </div>
    );
  }

  function updateVariable(key: string, patch: Partial<VariableMapping>) {
    const current = variables[key] ?? { type: 'static' as VariableType, value: '' };
    onUpdate({
      ...variables,
      [key]: { ...current, ...patch },
    });
  }

  // A realistic WhatsApp preview, filled with the first real contact's
  // values (or sample data) — same component the template builder uses.
  const previewDraft = useMemo<TemplateDraft>(() => {
    const contact = firstContact ?? SAMPLE_CONTACT;
    const customValues = firstContact ? firstContactCustomValues : new Map<string, string>();
    const resolve = (key: string, fallback: string) => {
      const m = variables[key];
      const v = m ? resolveMapping(m, contact, customValues) : '';
      return v || fallback;
    };
    // Build a draft from the stored template, then fill examples/handles
    // with the mapped values so the preview matches what will be sent.
    const draft = draftFromRow(template as unknown as TemplateRow);
    draft.body.examples = draft.body.examples.map((_, i) => resolve(String(i + 1), `{{${i + 1}}}`));
    if (draft.header.format === 'TEXT') {
      draft.header.textExample = resolve('header_1', draft.header.textExample || '{{1}}');
    } else if (draft.header.format !== 'NONE') {
      draft.header.mediaPreviewUrl = (previewObjectUrl ?? headerMediaUrl) || undefined;
    }
    draft.buttons = draft.buttons.map((b, i) => {
      if (b.type === 'URL' && b.url.includes('{{1}}')) return { ...b, example: resolve(`button_${i}`, b.example ?? '') };
      if (b.type === 'COPY_CODE') return { ...b, example: resolve(`button_${i}`, b.example) };
      return b;
    });
    return draft;
  }, [template, variables, firstContact, firstContactCustomValues, headerMediaUrl, previewObjectUrl]);

  const previewLabel = firstContact
    ? firstContact.name || firstContact.phone
    : 'sample data';

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-semibold text-white">Personalize Message</h2>
        <p className="mt-1 text-sm text-slate-400">
          Map template variables to contact fields, custom fields, or static
          values.
        </p>
      </div>

      {/* ── Media header upload ──────────────────────────────────────── */}
      {hasMediaHeader && (
        <div className="rounded-xl border border-slate-700 bg-slate-900/50 p-4">
          <div className="mb-3 flex items-center gap-2">
            {template.header_type === 'image' && <ImageIcon className="h-4 w-4 text-primary" />}
            {template.header_type === 'video' && <FileVideo className="h-4 w-4 text-primary" />}
            {template.header_type === 'document' && <Paperclip className="h-4 w-4 text-primary" />}
            <p className="text-sm font-medium text-white">
              {mediaHeaderLabel[template.header_type!]} Header
            </p>
            <span className="ml-auto rounded-full bg-amber-500/15 px-2 py-0.5 text-xs text-amber-300">
              Required
            </span>
          </div>

          {/* Hidden file input */}
          <input
            ref={fileInputRef}
            type="file"
            accept={
              template.header_type === 'image'
                ? 'image/jpeg,image/png,image/webp'
                : template.header_type === 'video'
                  ? 'video/mp4,video/3gpp'
                  : 'application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document'
            }
            className="hidden"
            onChange={handleFileChange}
          />

          {/* Upload area / preview */}
          {headerMediaUrl ? (
            <div className="relative">
              {/* Image preview */}
              {template.header_type === 'image' && (
                <div className="overflow-hidden rounded-lg border border-slate-700">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={previewObjectUrl ?? headerMediaUrl}
                    alt="Header preview"
                    className="max-h-48 w-full object-cover"
                  />
                </div>
              )}

              {/* Video / doc confirmation */}
              {template.header_type !== 'image' && (
                <div className="flex items-center gap-3 rounded-lg border border-slate-700 bg-slate-800 px-4 py-3">
                  {template.header_type === 'video'
                    ? <FileVideo className="h-5 w-5 shrink-0 text-primary" />
                    : <Paperclip className="h-5 w-5 shrink-0 text-primary" />}
                  <span className="truncate text-sm text-slate-300">File uploaded ✓</span>
                </div>
              )}

              {/* Change / clear buttons */}
              <div className="mt-2 flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="border-slate-700 text-slate-300 text-xs"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={uploading}
                >
                  <Upload className="h-3.5 w-3.5 mr-1" />
                  Change
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="text-slate-500 hover:text-red-400 text-xs"
                  onClick={handleClearMedia}
                >
                  <X className="h-3.5 w-3.5 mr-1" />
                  Remove
                </Button>
              </div>
            </div>
          ) : (
            /* Drop zone / click to upload */
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={uploading}
              className="flex w-full flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed border-slate-700 bg-slate-800/40 py-8 text-slate-400 transition-colors hover:border-primary/50 hover:bg-slate-800/70 hover:text-slate-300 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {uploading ? (
                <>
                  <Loader2 className="h-8 w-8 animate-spin text-primary" />
                  <span className="text-sm">Uploading…</span>
                </>
              ) : (
                <>
                  {template.header_type === 'image' && <ImageIcon className="h-8 w-8" />}
                  {template.header_type === 'video' && <FileVideo className="h-8 w-8" />}
                  {template.header_type === 'document' && <Paperclip className="h-8 w-8" />}
                  <span className="text-sm font-medium">
                    Click to upload {mediaHeaderLabel[template.header_type!].toLowerCase()}
                  </span>
                  <span className="text-xs text-slate-500">
                    {template.header_type === 'image' && 'JPG, PNG, WebP · max 16 MB'}
                    {template.header_type === 'video' && 'MP4, 3GP · max 16 MB'}
                    {template.header_type === 'document' && 'PDF, DOC, DOCX · max 16 MB'}
                  </span>
                </>
              )}
            </button>
          )}

          {uploadError && (
            <p className="mt-2 text-xs text-red-400">{uploadError}</p>
          )}
        </div>
      )}

      {placeholders.length === 0 && !hasMediaHeader && extraParams.length === 0 ? (
        <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-6 text-center">
          <p className="text-sm text-slate-400">
            This template has no variables to personalize.
          </p>
        </div>
      ) : placeholders.length === 0 ? null : (
        <div className="space-y-4">
          {placeholders.map((placeholder) => {
            const key = placeholder.replace(/^\{\{|\}\}$/g, '');
            const mapping = variables[key] ?? { type: 'static', value: '' };

            return (
              <div
                key={placeholder}
                className="rounded-xl border border-slate-800 bg-slate-900/50 p-4"
              >
                <div className="mb-3 flex items-center gap-2">
                  <span className="inline-flex items-center rounded-md bg-primary/10 px-2 py-0.5 text-xs font-mono font-medium text-primary">
                    {placeholder}
                  </span>
                </div>

                {mappingFields(key, mapping)}
              </div>
            );
          })}
        </div>
      )}

      {/* ── Header-text and button parameters (#131008 if missing) ───── */}
      {extraParams.length > 0 && (
        <div className="space-y-4">
          {extraParams.map((p) => {
            const mapping = variables[p.key] ?? { type: 'static' as VariableType, value: '' };
            return (
              <div key={p.key} className="rounded-xl border border-slate-800 bg-slate-900/50 p-4">
                <div className="mb-1 flex items-center gap-2">
                  <span className="inline-flex items-center rounded-md bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">
                    {p.label}
                  </span>
                  {!(p.kind === 'copy_code' && p.defaultValue) && (
                    <span className="ml-auto rounded-full bg-amber-500/15 px-2 py-0.5 text-xs text-amber-300">Required</span>
                  )}
                </div>
                <p className="mb-3 text-xs text-slate-500">
                  {p.kind === 'url' && (
                    <>Link opened: <span className="font-mono text-slate-300">{p.urlPrefix}<span className="text-primary">{'{{1}}'}</span></span> — enter what replaces {'{{1}}'}.</>
                  )}
                  {p.kind === 'header_text' && <>Value for {'{{1}}'} in the header.</>}
                  {p.kind === 'copy_code' && (
                    <>Code copied by the customer{p.defaultValue ? <> (leave empty to use <span className="font-mono text-slate-300">{p.defaultValue}</span>)</> : null}.</>
                  )}
                </p>
                {mappingFields(p.key, mapping)}
              </div>
            );
          })}
        </div>
      )}

      {/* Live Preview — the same realistic WhatsApp preview used in the
          template builder, filled with the first contact's values. */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-4">
        <div className="mb-3 flex items-center justify-center gap-2">
          <p className="text-xs text-slate-500">Live preview ({previewLabel})</p>
          {loadingPreview && <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />}
        </div>
        <WhatsAppPreview draft={previewDraft} />
      </div>

      {unmappedKeys.length > 0 && (
        <div className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
          Map every placeholder before continuing — still missing{' '}
          <span className="font-mono font-semibold">
            {unmappedKeys.join(', ')}
          </span>
          . Otherwise those placeholders will ship to Meta as empty strings.
        </div>
      )}

      {unmappedExtras.length > 0 && (
        <div className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
          Fill in {unmappedExtras.join(', ')} before continuing — Meta rejects the message (#131008) without it.
        </div>
      )}

      {mediaUrlMissing && (
        <div className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
          A publicly accessible URL is required for the{' '}
          <span className="font-semibold">{mediaHeaderLabel[template.header_type!]}</span>{' '}
          header before continuing.
        </div>
      )}

      <div className="flex items-center justify-between border-t border-slate-800 pt-4">
        <Button
          variant="outline"
          onClick={onBack}
          className="border-slate-700 text-slate-300"
        >
          <ArrowLeft className="h-4 w-4" />
          Back
        </Button>
        <Button
          onClick={onNext}
          disabled={unmappedKeys.length > 0 || unmappedExtras.length > 0 || mediaUrlMissing}
          className="bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
        >
          Next
          <ArrowRight className="h-4 w-4" />
        </Button>
      </div>
    </div>
  );
}
