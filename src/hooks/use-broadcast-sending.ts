'use client';

import { useState, useCallback, useRef, useEffect } from 'react';
import { createClient } from '@/lib/supabase/client';
import { Contact, MessageTemplate } from '@/types';
import { resolveVariables, type VariableMapping } from '@/lib/broadcasts/resolve-variables';

export type { VariableMapping };
export { resolveVariables };

export type CustomFieldOperator = 'is' | 'is_not' | 'contains';

export interface CustomFieldFilter {
  fieldId: string;
  operator: CustomFieldOperator;
  value: string;
}

export interface AudienceConfig {
  type: 'all' | 'tags' | 'custom_field' | 'csv';
  tagIds?: string[];
  customField?: CustomFieldFilter;
  csvContacts?: { phone: string; name?: string }[];
  excludeTagIds?: string[];
}

interface BroadcastPayload {
  name: string;
  template: MessageTemplate;
  audience: AudienceConfig;
  variables: Record<string, VariableMapping>;
  /** Public URL for header media — required when template.header_type is image/video/document. */
  headerMediaUrl?: string;
  /** ISO 8601 time to send at. Omit to send now. */
  scheduledAt?: string;
}

interface UseBroadcastSendingReturn {
  createAndSendBroadcast: (payload: BroadcastPayload) => Promise<string>;
  isProcessing: boolean;
  progress: number;
}

const INSERT_BATCH_SIZE = 200;

async function fetchCustomValueIndex(
  supabase: ReturnType<typeof createClient>,
  contactIds: string[],
): Promise<Map<string, Map<string, string>>> {
  const index = new Map<string, Map<string, string>>();
  if (contactIds.length === 0) return index;

  const PAGE = 500;
  for (let i = 0; i < contactIds.length; i += PAGE) {
    const slice = contactIds.slice(i, i + PAGE);
    const { data } = await supabase
      .from('contact_custom_values')
      .select('contact_id, custom_field_id, value')
      .in('contact_id', slice);

    for (const row of data ?? []) {
      const bucket = index.get(row.contact_id) ?? new Map<string, string>();
      bucket.set(row.custom_field_id, row.value ?? '');
      index.set(row.contact_id, bucket);
    }
  }
  return index;
}

export function useBroadcastSending(): UseBroadcastSendingReturn {
  const [isProcessing, setIsProcessing] = useState(false);
  const [progress, setProgress] = useState(0);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Cleanup poll on unmount
  useEffect(() => {
    return () => {
      if (pollRef.current) {
        clearInterval(pollRef.current);
        pollRef.current = null;
      }
    };
  }, []);

  // ── Audience resolution (unchanged from original) ──────────────────────

  async function resolveAudience(audience: AudienceConfig): Promise<Contact[]> {
    const supabase = createClient();
    let contacts: Contact[] = [];

    if (audience.type === 'all') {
      const { data, error } = await supabase.from('contacts').select('*');
      if (error) throw new Error(`Failed to fetch contacts: ${error.message}`);
      contacts = data ?? [];
    } else if (audience.type === 'tags' && audience.tagIds?.length) {
      const { data: contactTags, error: tagError } = await supabase
        .from('contact_tags')
        .select('contact_id')
        .in('tag_id', audience.tagIds);
      if (tagError) throw new Error(`Failed to fetch contact tags: ${tagError.message}`);
      if (contactTags?.length) {
        const ids = [...new Set(contactTags.map((ct) => ct.contact_id))];
        const { data, error } = await supabase.from('contacts').select('*').in('id', ids);
        if (error) throw new Error(`Failed to fetch contacts: ${error.message}`);
        contacts = data ?? [];
      }
    } else if (audience.type === 'custom_field' && audience.customField) {
      contacts = await resolveCustomFieldAudience(supabase, audience.customField);
    } else if (audience.type === 'csv' && audience.csvContacts) {
      contacts = await upsertCsvContacts(supabase, audience.csvContacts);
    }

    if (audience.excludeTagIds?.length) {
      const { data: excludeRows } = await supabase
        .from('contact_tags')
        .select('contact_id')
        .in('tag_id', audience.excludeTagIds);
      const excludedIds = new Set((excludeRows ?? []).map((r) => r.contact_id));
      contacts = contacts.filter((c) => !excludedIds.has(c.id));
    }

    return contacts;
  }

  async function upsertCsvContacts(
    supabase: ReturnType<typeof createClient>,
    csvRows: { phone: string; name?: string }[],
  ): Promise<Contact[]> {
    if (csvRows.length === 0) return [];
    const { data: { session } } = await supabase.auth.getSession();
    const user = session?.user;
    if (!user) throw new Error('You are not signed in.');

    const uniqueByPhone = new Map<string, { phone: string; name?: string }>();
    for (const row of csvRows) {
      if (row.phone) uniqueByPhone.set(row.phone, row);
    }
    const phones = [...uniqueByPhone.keys()];

    const { data: existing, error: lookupErr } = await supabase
      .from('contacts').select('*').eq('user_id', user.id).in('phone', phones);
    if (lookupErr) throw new Error(`Failed to look up CSV contacts: ${lookupErr.message}`);

    const byPhone = new Map<string, Contact>();
    for (const c of (existing ?? []) as Contact[]) {
      if (c.phone) byPhone.set(c.phone, c);
    }

    const missing = phones
      .filter((p) => !byPhone.has(p))
      .map((phone) => ({ user_id: user.id, phone, name: uniqueByPhone.get(phone)?.name ?? null }));

    for (let i = 0; i < missing.length; i += INSERT_BATCH_SIZE) {
      const { data: inserted, error: insertErr } = await supabase
        .from('contacts').insert(missing.slice(i, i + INSERT_BATCH_SIZE)).select();
      if (insertErr) throw new Error(`Failed to create CSV contacts: ${insertErr.message}`);
      for (const c of (inserted ?? []) as Contact[]) {
        if (c.phone) byPhone.set(c.phone, c);
      }
    }

    return phones.map((p) => byPhone.get(p)).filter((c): c is Contact => Boolean(c));
  }

  async function resolveCustomFieldAudience(
    supabase: ReturnType<typeof createClient>,
    filter: CustomFieldFilter,
  ): Promise<Contact[]> {
    const { fieldId, operator, value } = filter;
    let query = supabase.from('contact_custom_values').select('contact_id').eq('custom_field_id', fieldId);
    if (operator === 'is') query = query.eq('value', value);
    else if (operator === 'is_not') query = query.neq('value', value);
    else if (operator === 'contains') query = query.ilike('value', `%${value}%`);

    const { data: matches, error: matchErr } = await query;
    if (matchErr) throw new Error(`Custom-field filter failed: ${matchErr.message}`);

    const contactIds = [...new Set((matches ?? []).map((m) => m.contact_id))];
    if (contactIds.length === 0) return [];

    const { data, error } = await supabase.from('contacts').select('*').in('id', contactIds);
    if (error) throw new Error(`Failed to fetch contacts: ${error.message}`);
    return data ?? [];
  }

  // ── Main entry point ────────────────────────────────────────────────────

  const createAndSendBroadcast = useCallback(async (payload: BroadcastPayload): Promise<string> => {
    setIsProcessing(true);
    setProgress(2);

    const supabase = createClient();

    try {
      const { data: { session } } = await supabase.auth.getSession();
      const user = session?.user;
      if (!user) throw new Error('You are not signed in.');

      // Step 1: Resolve audience client-side (fast — just DB reads)
      setProgress(10);
      const contacts = await resolveAudience(payload.audience);
      if (contacts.length === 0) throw new Error('No contacts found for this audience.');

      setProgress(20);

      // Step 2: POST to queue API — returns immediately with broadcastId
      // The server creates the broadcast row, inserts recipients, and
      // enqueues the campaign job. Browser is free after this call.
      const res = await fetch('/api/broadcasts/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: payload.name,
          template_name: payload.template.name,
          template_language: payload.template.language ?? 'en_US',
          template_variables: payload.variables,
          header_media_url: payload.headerMediaUrl ?? null,
          header_media_type:
            payload.headerMediaUrl && payload.template.header_type !== 'text'
              ? payload.template.header_type
              : null,
          audience_filter: {
            type: payload.audience.type,
            tagIds: payload.audience.tagIds,
            customField: payload.audience.customField,
            excludeTagIds: payload.audience.excludeTagIds,
          },
          contacts: contacts.map((c) => ({ id: c.id, phone: c.phone, name: c.name ?? null })),
          scheduled_at: payload.scheduledAt ?? null,
        }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to start campaign');

      const broadcastId: string = data.broadcastId;

      // A scheduled broadcast won't make progress until its send time, so
      // there is nothing to poll for.
      if (data.status === 'scheduled') {
        setProgress(100);
        setIsProcessing(false);
        return broadcastId;
      }

      setProgress(30);

      // Step 3: Poll progress from server — updates UI while workers run
      if (pollRef.current) clearInterval(pollRef.current);

      pollRef.current = setInterval(async () => {
        try {
          const statusRes = await fetch(`/api/broadcasts/status/${broadcastId}`);
          if (!statusRes.ok) return;
          const status = await statusRes.json();

          setProgress(Math.max(30, status.progress_pct));

          // Stop polling when done
          if (status.status === 'sent' || status.status === 'failed' || status.status === 'cancelled') {
            if (pollRef.current) {
              clearInterval(pollRef.current);
              pollRef.current = null;
            }
            setProgress(100);
            setIsProcessing(false);
          }
        } catch {
          // ignore poll errors
        }
      }, 2000);

      return broadcastId;
    } catch (err) {
      setIsProcessing(false);
      if (pollRef.current) {
        clearInterval(pollRef.current);
        pollRef.current = null;
      }
      throw err;
    }
  }, []);

  return { createAndSendBroadcast, isProcessing, progress };
}
