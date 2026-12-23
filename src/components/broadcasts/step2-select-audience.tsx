'use client';

import { useEffect, useState, useCallback, useRef } from 'react';
import { createClient } from '@/lib/supabase/client';
import { CustomField, Tag } from '@/types';
import { Button } from '@/components/ui/button';
import {
  Users,
  Tags,
  Filter,
  Upload,
  Loader2,
  ArrowRight,
  ArrowLeft,
  X,
  FileText,
  AlertCircle,
  CheckCircle2,
  Download,
  ListChecks,
  Search,
} from 'lucide-react';

type AudienceType = 'all' | 'manual' | 'tags' | 'custom_field' | 'csv';
type CustomFieldOperator = 'is' | 'is_not' | 'contains';

interface CustomFieldFilter {
  fieldId: string;
  operator: CustomFieldOperator;
  value: string;
}

export interface CsvContact {
  phone: string;
  name?: string;
  firstName?: string;
  lastName?: string;
  email?: string;
  languageCode?: string;
  country?: string;
  groups?: string;
}

interface AudienceConfig {
  type: AudienceType;
  tagIds?: string[];
  customField?: CustomFieldFilter;
  csvContacts?: CsvContact[];
  /** Contacts picked one by one (type 'manual'). */
  contactIds?: string[];
  excludeTagIds?: string[];
}

interface Step2Props {
  audience: AudienceConfig;
  onUpdate: (audience: AudienceConfig) => void;
  onNext: () => void;
  onBack: () => void;
}

const audienceOptions: {
  type: AudienceType;
  label: string;
  description: string;
  icon: typeof Users;
}[] = [
  { type: 'all', label: 'All Contacts', description: 'Send to every contact in your database', icon: Users },
  { type: 'manual', label: 'Select Contacts', description: 'Pick contacts one by one from your list', icon: ListChecks },
  { type: 'tags', label: 'Filter by Tags', description: 'Target contacts with specific tags', icon: Tags },
  { type: 'custom_field', label: 'Custom Field', description: 'Filter by a custom field value', icon: Filter },
  { type: 'csv', label: 'Upload CSV', description: 'Upload a list of contacts', icon: Upload },
];

const OPERATOR_OPTIONS: { value: CustomFieldOperator; label: string }[] = [
  { value: 'is', label: 'is' },
  { value: 'is_not', label: 'is not' },
  { value: 'contains', label: 'contains' },
];

// ── CSV column spec ────────────────────────────────────────────────────────
// Expected header (case-insensitive, trimmed):
//   First Name, Last Name, Mobile Number, Language Code, Country, Email, Groups
const CSV_TEMPLATE_HEADER = 'First Name,Last Name,Mobile Number,Language Code,Country,Email,Groups'
const CSV_TEMPLATE_EXAMPLE = 'John,Doe,+917620905072,en,IN,john@example.com,VIP'

interface CsvParseResult {
  contacts: CsvContact[]
  errors: string[]
  skipped: number
}

function normalizeHeader(h: string): string {
  return h.trim().toLowerCase().replace(/\s+/g, '_')
}

function parseCSV(text: string): CsvParseResult {
  const lines = text.split(/\r?\n/).filter((l) => l.trim())
  if (lines.length < 2) {
    return { contacts: [], errors: ['CSV must have a header row and at least one data row.'], skipped: 0 }
  }

  const rawHeaders = lines[0].split(',').map(normalizeHeader)

  // Map normalized header → column index
  const col = (names: string[]): number => {
    for (const n of names) {
      const idx = rawHeaders.indexOf(n)
      if (idx !== -1) return idx
    }
    return -1
  }

  const phoneIdx = col(['mobile_number', 'phone', 'mobile', 'number', 'phone_number'])
  const firstIdx = col(['first_name', 'firstname', 'first'])
  const lastIdx  = col(['last_name', 'lastname', 'last'])
  const emailIdx = col(['email', 'email_address'])
  const langIdx  = col(['language_code', 'language', 'lang'])
  const countryIdx = col(['country', 'country_code'])
  const groupsIdx  = col(['groups', 'group', 'tags'])

  if (phoneIdx === -1) {
    return {
      contacts: [],
      errors: ['Could not find a phone/mobile column. Expected header: "Mobile Number"'],
      skipped: 0,
    }
  }

  const contacts: CsvContact[] = []
  const errors: string[] = []
  let skipped = 0

  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(',').map((c) => c.trim().replace(/^"|"$/g, ''))
    const phone = cols[phoneIdx]?.trim()

    if (!phone) {
      skipped++
      continue
    }

    // Basic phone sanity — must have at least 7 digits
    const digits = phone.replace(/\D/g, '')
    if (digits.length < 7) {
      errors.push(`Row ${i + 1}: "${phone}" doesn't look like a valid phone number — skipped.`)
      skipped++
      continue
    }

    const firstName = firstIdx !== -1 ? cols[firstIdx]?.trim() : undefined
    const lastName  = lastIdx  !== -1 ? cols[lastIdx]?.trim()  : undefined
    const name = [firstName, lastName].filter(Boolean).join(' ') || undefined

    contacts.push({
      phone,
      name,
      firstName,
      lastName,
      email:        emailIdx   !== -1 ? cols[emailIdx]?.trim()   : undefined,
      languageCode: langIdx    !== -1 ? cols[langIdx]?.trim()    : undefined,
      country:      countryIdx !== -1 ? cols[countryIdx]?.trim() : undefined,
      groups:       groupsIdx  !== -1 ? cols[groupsIdx]?.trim()  : undefined,
    })
  }

  return { contacts, errors, skipped }
}

// ── CSV Upload Panel ───────────────────────────────────────────────────────

interface CsvUploadPanelProps {
  csvContacts: CsvContact[]
  onChange: (contacts: CsvContact[]) => void
}

function CsvUploadPanel({ csvContacts, onChange }: CsvUploadPanelProps) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [parseErrors, setParseErrors] = useState<string[]>([])
  const [skipped, setSkipped] = useState(0)
  const [fileName, setFileName] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)

  function processFile(file: File) {
    if (!file.name.endsWith('.csv') && file.type !== 'text/csv') {
      setParseErrors(['Please upload a .csv file.'])
      return
    }
    setFileName(file.name)
    const reader = new FileReader()
    reader.onload = (e) => {
      const text = e.target?.result as string
      const result = parseCSV(text)
      setParseErrors(result.errors)
      setSkipped(result.skipped)
      onChange(result.contacts)
    }
    reader.readAsText(file)
  }

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (file) processFile(file)
    e.target.value = ''
  }

  function handleDrop(e: React.DragEvent) {
    e.preventDefault()
    setDragging(false)
    const file = e.dataTransfer.files?.[0]
    if (file) processFile(file)
  }

  function downloadTemplate() {
    const content = `${CSV_TEMPLATE_HEADER}\n${CSV_TEMPLATE_EXAMPLE}\n`
    const blob = new Blob([content], { type: 'text/csv' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = 'broadcast-template.csv'
    a.click()
    URL.revokeObjectURL(url)
  }

  function clearFile() {
    setFileName(null)
    setParseErrors([])
    setSkipped(0)
    onChange([])
  }

  return (
    <div className="space-y-3 rounded-xl border border-slate-800 bg-slate-900/50 p-4">
      {/* Header */}
      <div className="flex items-center justify-between">
        <p className="text-sm font-medium text-white">Upload CSV File</p>
        <button
          onClick={downloadTemplate}
          className="inline-flex items-center gap-1.5 text-xs text-primary hover:text-primary/80 transition-colors"
        >
          <Download className="h-3.5 w-3.5" />
          Download template
        </button>
      </div>

      {/* Column spec */}
      <div className="rounded-lg bg-slate-800/60 px-3 py-2">
        <p className="text-xs text-slate-400 mb-1">Required column format:</p>
        <code className="text-xs text-slate-300 break-all">
          First Name, Last Name, <span className="text-primary font-semibold">Mobile Number</span>, Language Code, Country, Email, Groups
        </code>
        <p className="text-xs text-slate-500 mt-1">Only <span className="text-slate-300">Mobile Number</span> is required. All other columns are optional.</p>
      </div>

      {/* Drop zone */}
      {!csvContacts.length ? (
        <div
          onDragOver={(e) => { e.preventDefault(); setDragging(true) }}
          onDragLeave={() => setDragging(false)}
          onDrop={handleDrop}
          onClick={() => inputRef.current?.click()}
          className={`flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed py-8 transition-colors ${
            dragging
              ? 'border-primary bg-primary/5'
              : 'border-slate-700 hover:border-slate-600 hover:bg-slate-800/30'
          }`}
        >
          <Upload className="h-8 w-8 text-slate-500 mb-2" />
          <p className="text-sm text-slate-300">Drop your CSV here or <span className="text-primary">browse</span></p>
          <p className="text-xs text-slate-500 mt-1">Supports .csv files</p>
          <input
            ref={inputRef}
            type="file"
            accept=".csv,text/csv"
            className="hidden"
            onChange={handleFileChange}
          />
        </div>
      ) : (
        <div className="rounded-xl border border-primary/20 bg-primary/5 p-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <FileText className="h-4 w-4 text-primary" />
              <span className="text-sm text-white">{fileName}</span>
            </div>
            <button onClick={clearFile} className="text-slate-400 hover:text-white transition-colors">
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="mt-2 flex items-center gap-2">
            <CheckCircle2 className="h-3.5 w-3.5 text-green-400" />
            <span className="text-xs text-green-400">
              {csvContacts.length.toLocaleString()} contacts loaded
            </span>
            {skipped > 0 && (
              <span className="text-xs text-amber-400">· {skipped} rows skipped</span>
            )}
          </div>
        </div>
      )}

      {/* Parse errors */}
      {parseErrors.length > 0 && (
        <div className="rounded-lg border border-red-500/20 bg-red-500/5 p-3 space-y-1">
          <div className="flex items-center gap-1.5 mb-1">
            <AlertCircle className="h-3.5 w-3.5 text-red-400" />
            <span className="text-xs font-medium text-red-400">Parse warnings</span>
          </div>
          {parseErrors.slice(0, 5).map((err, i) => (
            <p key={i} className="text-xs text-red-300">{err}</p>
          ))}
          {parseErrors.length > 5 && (
            <p className="text-xs text-red-400">…and {parseErrors.length - 5} more</p>
          )}
        </div>
      )}

      {/* Preview table */}
      {csvContacts.length > 0 && (
        <div className="overflow-x-auto rounded-lg border border-slate-800">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-slate-800 bg-slate-800/50">
                <th className="px-3 py-2 text-left text-slate-400 font-medium">Name</th>
                <th className="px-3 py-2 text-left text-slate-400 font-medium">Mobile Number</th>
                <th className="px-3 py-2 text-left text-slate-400 font-medium">Language</th>
                <th className="px-3 py-2 text-left text-slate-400 font-medium">Country</th>
                <th className="px-3 py-2 text-left text-slate-400 font-medium">Groups</th>
              </tr>
            </thead>
            <tbody>
              {csvContacts.slice(0, 5).map((c, i) => (
                <tr key={i} className="border-b border-slate-800/50 last:border-0">
                  <td className="px-3 py-2 text-slate-300">{c.name || '—'}</td>
                  <td className="px-3 py-2 text-white font-mono">{c.phone}</td>
                  <td className="px-3 py-2 text-slate-400">{c.languageCode || '—'}</td>
                  <td className="px-3 py-2 text-slate-400">{c.country || '—'}</td>
                  <td className="px-3 py-2 text-slate-400">{c.groups || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {csvContacts.length > 5 && (
            <p className="px-3 py-2 text-xs text-slate-500 border-t border-slate-800">
              …and {(csvContacts.length - 5).toLocaleString()} more rows
            </p>
          )}
        </div>
      )}
    </div>
  )
}

// ── Contact picker panel ───────────────────────────────────────────────────

interface PickerContact {
  id: string
  name: string | null
  phone: string
}

/** Rows rendered at once; search narrows the list further. */
const PICKER_RENDER_LIMIT = 300
/** Supabase returns at most 1000 rows per request — page through them. */
const PICKER_PAGE = 1000

interface ContactPickerPanelProps {
  selectedIds: string[]
  onChange: (ids: string[]) => void
}

function ContactPickerPanel({ selectedIds, onChange }: ContactPickerPanelProps) {
  const [contacts, setContacts] = useState<PickerContact[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [search, setSearch] = useState('')

  useEffect(() => {
    let cancelled = false
    async function load() {
      const supabase = createClient()
      const all: PickerContact[] = []
      for (let from = 0; ; from += PICKER_PAGE) {
        const { data, error } = await supabase
          .from('contacts')
          .select('id, name, phone')
          .order('name', { ascending: true })
          .range(from, from + PICKER_PAGE - 1)
        if (cancelled) return
        if (error) {
          setLoadError(error.message)
          break
        }
        all.push(...((data ?? []) as PickerContact[]))
        if (!data || data.length < PICKER_PAGE) break
      }
      if (!cancelled) {
        setContacts(all)
        setLoading(false)
      }
    }
    load()
    return () => {
      cancelled = true
    }
  }, [])

  const selected = new Set(selectedIds)
  const term = search.trim().toLowerCase()
  const termDigits = term.replace(/\D/g, '')
  const filtered = term
    ? contacts.filter(
        (c) =>
          (c.name ?? '').toLowerCase().includes(term) ||
          (termDigits.length > 0 && c.phone.replace(/\D/g, '').includes(termDigits)),
      )
    : contacts
  const visible = filtered.slice(0, PICKER_RENDER_LIMIT)
  const allFilteredSelected = filtered.length > 0 && filtered.every((c) => selected.has(c.id))

  function toggle(id: string) {
    const next = new Set(selected)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    onChange([...next])
  }

  function toggleAllFiltered() {
    const next = new Set(selected)
    if (allFilteredSelected) filtered.forEach((c) => next.delete(c.id))
    else filtered.forEach((c) => next.add(c.id))
    onChange([...next])
  }

  return (
    <div className="space-y-3 rounded-xl border border-slate-800 bg-slate-900/50 p-4">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-medium text-white">Select Contacts</p>
        <span className="text-xs text-primary">{selectedIds.length.toLocaleString()} selected</span>
      </div>

      <div className="relative">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search by name or number"
          className="h-9 w-full rounded-lg border border-slate-700 bg-slate-800 pl-8 pr-2.5 text-sm text-white outline-none placeholder:text-slate-500 focus:border-primary focus:ring-1 focus:ring-primary"
        />
      </div>

      {loading ? (
        <div className="flex items-center gap-2 py-4">
          <Loader2 className="h-4 w-4 animate-spin text-primary" />
          <span className="text-xs text-slate-400">Loading contacts…</span>
        </div>
      ) : loadError ? (
        <p className="text-xs text-red-400">Could not load contacts: {loadError}</p>
      ) : contacts.length === 0 ? (
        <p className="text-xs text-slate-400">No contacts yet. Add or import contacts first.</p>
      ) : (
        <>
          <div className="flex items-center justify-between text-xs">
            <button
              type="button"
              onClick={toggleAllFiltered}
              disabled={filtered.length === 0}
              className="text-primary hover:text-primary/80 disabled:opacity-40"
            >
              {allFilteredSelected ? 'Unselect' : 'Select'} all{term ? ' matching' : ''} ({filtered.length.toLocaleString()})
            </button>
            {selectedIds.length > 0 && (
              <button type="button" onClick={() => onChange([])} className="text-slate-400 hover:text-white">
                Clear selection
              </button>
            )}
          </div>

          <div className="max-h-80 overflow-y-auto rounded-lg border border-slate-800">
            {visible.length === 0 ? (
              <p className="px-3 py-4 text-xs text-slate-500">No contacts match “{search}”.</p>
            ) : (
              visible.map((c) => (
                <label
                  key={c.id}
                  className="flex cursor-pointer items-center gap-3 border-b border-slate-800/60 px-3 py-2 last:border-0 hover:bg-slate-800/40"
                >
                  <input
                    type="checkbox"
                    checked={selected.has(c.id)}
                    onChange={() => toggle(c.id)}
                    className="h-4 w-4 accent-primary"
                  />
                  <span className="min-w-0 flex-1 truncate text-sm text-white">{c.name || '—'}</span>
                  <span className="font-mono text-xs text-slate-400">{c.phone}</span>
                </label>
              ))
            )}
          </div>
          {filtered.length > PICKER_RENDER_LIMIT && (
            <p className="text-xs text-slate-500">
              Showing {PICKER_RENDER_LIMIT} of {filtered.length.toLocaleString()} — search to narrow the list.
              “Select all” still includes every matching contact.
            </p>
          )}
        </>
      )}
    </div>
  )
}

// ── Main component ─────────────────────────────────────────────────────────

export function Step2SelectAudience({ audience, onUpdate, onNext, onBack }: Step2Props) {
  const [tags, setTags] = useState<Tag[]>([]);
  const [customFields, setCustomFields] = useState<CustomField[]>([]);
  const [loadingTags, setLoadingTags] = useState(false);
  const [loadingFields, setLoadingFields] = useState(false);
  const [estimatedCount, setEstimatedCount] = useState<number | null>(null);
  const [loadingCount, setLoadingCount] = useState(false);

  useEffect(() => {
    async function fetchTags() {
      setLoadingTags(true);
      try {
        const supabase = createClient();
        const { data } = await supabase.from('tags').select('*').order('name');
        setTags(data ?? []);
      } finally {
        setLoadingTags(false);
      }
    }
    fetchTags();
  }, []);

  useEffect(() => {
    if (audience.type !== 'custom_field') return;
    async function fetchFields() {
      setLoadingFields(true);
      try {
        const supabase = createClient();
        const { data } = await supabase.from('custom_fields').select('*').order('field_name');
        setCustomFields(data ?? []);
      } finally {
        setLoadingFields(false);
      }
    }
    fetchFields();
  }, [audience.type]);

  const fetchEstimatedCount = useCallback(async () => {
    setLoadingCount(true);
    try {
      const supabase = createClient();
      let baseIds: Set<string> | null = null;

      if (audience.type === 'all') {
        // handled below
      } else if (audience.type === 'manual' && audience.contactIds?.length) {
        baseIds = new Set(audience.contactIds);
      } else if (audience.type === 'tags' && audience.tagIds?.length) {
        const { data } = await supabase.from('contact_tags').select('contact_id').in('tag_id', audience.tagIds);
        baseIds = new Set((data ?? []).map((r) => r.contact_id));
      } else if (audience.type === 'custom_field' && audience.customField?.fieldId && audience.customField.value) {
        const { fieldId, operator, value } = audience.customField;
        let q = supabase.from('contact_custom_values').select('contact_id').eq('custom_field_id', fieldId);
        if (operator === 'is') q = q.eq('value', value);
        else if (operator === 'is_not') q = q.neq('value', value);
        else q = q.ilike('value', `%${value}%`);
        const { data } = await q;
        baseIds = new Set((data ?? []).map((r) => r.contact_id));
      } else if (audience.type === 'csv' && audience.csvContacts?.length) {
        setEstimatedCount(audience.csvContacts.length);
        return;
      } else {
        setEstimatedCount(null);
        return;
      }

      let excludeSet: Set<string> | null = null;
      if (audience.excludeTagIds?.length) {
        const { data: excludeRows } = await supabase.from('contact_tags').select('contact_id').in('tag_id', audience.excludeTagIds);
        excludeSet = new Set((excludeRows ?? []).map((r) => r.contact_id));
      }

      if (baseIds) {
        setEstimatedCount([...baseIds].filter((id) => !excludeSet?.has(id)).length);
      } else {
        const { count } = await supabase.from('contacts').select('*', { count: 'exact', head: true });
        const total = count ?? 0;
        setEstimatedCount(excludeSet ? Math.max(0, total - excludeSet.size) : total);
      }
    } finally {
      setLoadingCount(false);
    }
  }, [audience.type, audience.tagIds, audience.customField, audience.csvContacts, audience.contactIds, audience.excludeTagIds]);

  useEffect(() => { fetchEstimatedCount(); }, [fetchEstimatedCount]);

  function toggleTag(tagId: string) {
    const current = audience.tagIds ?? [];
    onUpdate({ ...audience, tagIds: current.includes(tagId) ? current.filter((id) => id !== tagId) : [...current, tagId] });
  }

  function toggleExcludeTag(tagId: string) {
    const current = audience.excludeTagIds ?? [];
    onUpdate({ ...audience, excludeTagIds: current.includes(tagId) ? current.filter((id) => id !== tagId) : [...current, tagId] });
  }

  function updateCustomField(patch: Partial<CustomFieldFilter>) {
    const prev = audience.customField ?? { fieldId: '', operator: 'is' as CustomFieldOperator, value: '' };
    onUpdate({ ...audience, customField: { ...prev, ...patch } });
  }

  const isValid =
    audience.type === 'all' ||
    (audience.type === 'manual' && !!audience.contactIds?.length) ||
    (audience.type === 'tags' && !!audience.tagIds?.length) ||
    (audience.type === 'custom_field' && !!audience.customField?.fieldId && !!audience.customField.value) ||
    (audience.type === 'csv' && !!audience.csvContacts?.length);

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-semibold text-white">Select Audience</h2>
        <p className="mt-1 text-sm text-slate-400">Choose who will receive this broadcast.</p>
      </div>

      {/* Audience type selector */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {audienceOptions.map((option) => {
          const isSelected = audience.type === option.type;
          const Icon = option.icon;
          return (
            <button
              key={option.type}
              onClick={() => onUpdate({
                ...audience,
                type: option.type,
                tagIds: option.type === 'tags' ? audience.tagIds : undefined,
                customField: option.type === 'custom_field' ? audience.customField : undefined,
                csvContacts: option.type === 'csv' ? audience.csvContacts : undefined,
                contactIds: option.type === 'manual' ? audience.contactIds : undefined,
              })}
              className={`flex items-start gap-3 rounded-xl border p-4 text-left transition-all ${
                isSelected ? 'border-primary bg-primary/5 ring-1 ring-primary/30' : 'border-slate-800 bg-slate-900/50 hover:border-slate-700'
              }`}
            >
              <div className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${isSelected ? 'bg-primary/10 text-primary' : 'bg-slate-800 text-slate-400'}`}>
                <Icon className="h-4 w-4" />
              </div>
              <div>
                <p className="text-sm font-medium text-white">{option.label}</p>
                <p className="mt-0.5 text-xs text-slate-400">{option.description}</p>
              </div>
            </button>
          );
        })}
      </div>

      {/* Contact picker panel */}
      {audience.type === 'manual' && (
        <ContactPickerPanel
          selectedIds={audience.contactIds ?? []}
          onChange={(ids) => onUpdate({ ...audience, contactIds: ids })}
        />
      )}

      {/* Tags panel */}
      {audience.type === 'tags' && (
        <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-4">
          <p className="mb-3 text-sm font-medium text-white">Select Tags</p>
          {loadingTags ? (
            <Loader2 className="h-5 w-5 animate-spin text-primary" />
          ) : tags.length === 0 ? (
            <p className="text-xs text-slate-400">No tags found. Create tags in Settings.</p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {tags.map((tag) => {
                const isSelected = audience.tagIds?.includes(tag.id);
                return (
                  <button key={tag.id} onClick={() => toggleTag(tag.id)}
                    className={`inline-flex items-center rounded-full border px-3 py-1 text-xs font-medium transition-all ${isSelected ? 'border-primary/30 bg-primary/10 text-primary' : 'border-slate-700 bg-slate-800 text-slate-300 hover:border-slate-600'}`}
                  >
                    <span className="mr-1.5 h-2 w-2 rounded-full" style={{ backgroundColor: tag.color }} />
                    {tag.name}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Custom field panel */}
      {audience.type === 'custom_field' && (
        <div className="space-y-3 rounded-xl border border-slate-800 bg-slate-900/50 p-4">
          <p className="text-sm font-medium text-white">Custom Field Filter</p>
          {loadingFields ? (
            <Loader2 className="h-5 w-5 animate-spin text-primary" />
          ) : customFields.length === 0 ? (
            <p className="text-xs text-slate-400">No custom fields defined. Create one in Settings → Custom Fields.</p>
          ) : (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_140px_minmax(0,1fr)]">
              <select value={audience.customField?.fieldId ?? ''} onChange={(e) => updateCustomField({ fieldId: e.target.value })}
                className="h-9 rounded-lg border border-slate-700 bg-slate-800 px-2.5 text-sm text-white outline-none focus:border-primary focus:ring-1 focus:ring-primary">
                <option value="">Select field…</option>
                {customFields.map((f) => <option key={f.id} value={f.id}>{f.field_name}</option>)}
              </select>
              <select value={audience.customField?.operator ?? 'is'} onChange={(e) => updateCustomField({ operator: e.target.value as CustomFieldOperator })}
                className="h-9 rounded-lg border border-slate-700 bg-slate-800 px-2.5 text-sm text-white outline-none focus:border-primary focus:ring-1 focus:ring-primary">
                {OPERATOR_OPTIONS.map((op) => <option key={op.value} value={op.value}>{op.label}</option>)}
              </select>
              <input type="text" value={audience.customField?.value ?? ''} onChange={(e) => updateCustomField({ value: e.target.value })}
                placeholder="Value"
                className="h-9 rounded-lg border border-slate-700 bg-slate-800 px-2.5 text-sm text-white outline-none placeholder:text-slate-500 focus:border-primary focus:ring-1 focus:ring-primary" />
            </div>
          )}
        </div>
      )}

      {/* CSV upload panel */}
      {audience.type === 'csv' && (
        <CsvUploadPanel
          csvContacts={audience.csvContacts ?? []}
          onChange={(contacts) => onUpdate({ ...audience, csvContacts: contacts })}
        />
      )}

      {/* Exclude tags */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-4">
        <div className="mb-3 flex items-center gap-2">
          <X className="h-4 w-4 text-red-400" />
          <p className="text-sm font-medium text-white">Exclude contacts with these tags</p>
          <span className="text-xs text-slate-500">(optional)</span>
        </div>
        {tags.length === 0 ? (
          <p className="text-xs text-slate-500">No tags available.</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {tags.map((tag) => {
              const isExcluded = audience.excludeTagIds?.includes(tag.id);
              return (
                <button key={tag.id} onClick={() => toggleExcludeTag(tag.id)}
                  className={`inline-flex items-center rounded-full border px-3 py-1 text-xs font-medium transition-all ${isExcluded ? 'border-red-500/30 bg-red-500/10 text-red-300' : 'border-slate-700 bg-slate-800 text-slate-300 hover:border-slate-600'}`}
                >
                  <span className="mr-1.5 h-2 w-2 rounded-full" style={{ backgroundColor: tag.color }} />
                  {tag.name}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Audience summary */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-4">
        <p className="mb-2 text-sm font-medium text-white">Audience Summary</p>
        {loadingCount ? (
          <div className="flex items-center gap-2">
            <Loader2 className="h-4 w-4 animate-spin text-primary" />
            <span className="text-xs text-slate-400">Calculating…</span>
          </div>
        ) : estimatedCount !== null ? (
          <div className="flex items-center gap-2">
            <Users className="h-4 w-4 text-primary" />
            <span className="text-sm text-white">{estimatedCount.toLocaleString()}</span>
            <span className="text-xs text-slate-400">estimated recipients</span>
          </div>
        ) : (
          <p className="text-xs text-slate-500">Select an audience type to see the estimate.</p>
        )}
      </div>

      <div className="flex items-center justify-between border-t border-slate-800 pt-4">
        <Button variant="outline" onClick={onBack} className="border-slate-700 text-slate-300">
          <ArrowLeft className="h-4 w-4" />
          Back
        </Button>
        <Button onClick={onNext} disabled={!isValid} className="bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50">
          Next
          <ArrowRight className="h-4 w-4" />
        </Button>
      </div>
    </div>
  );
}
