'use client';

import { useEffect, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { MessageTemplate } from '@/types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { ArrowLeft, Send, Loader2, Users, Save, CalendarClock, Gauge } from 'lucide-react';
import {
  SEND_RATES,
  estimateSeconds,
  formatDuration,
  type SendRate,
} from '@/lib/broadcasts/send-rate';

interface AudienceConfig {
  type: string;
  tagIds?: string[];
  csvContacts?: { phone: string; name?: string }[];
  customField?: { fieldId: string; operator: string; value: string };
  contactIds?: string[];
  excludeTagIds?: string[];
}

interface Step4Props {
  name: string;
  onNameChange: (name: string) => void;
  template: MessageTemplate;
  audience: AudienceConfig;
  sendRate: SendRate;
  onSendRateChange: (rate: SendRate) => void;
  /** Saves the broadcast. Called with an ISO time when scheduling. */
  onSave: (scheduledAt?: string) => void;
  onBack: () => void;
  isProcessing: boolean;
  progress: number;
}

export function Step4ScheduleSend({
  name,
  onNameChange,
  template,
  audience,
  sendRate,
  onSendRateChange,
  onSave,
  onBack,
  isProcessing,
  progress,
}: Step4Props) {
  const [showConfirm, setShowConfirm] = useState(false);
  const [estimatedReach, setEstimatedReach] = useState<number>(0);
  const [loadingReach, setLoadingReach] = useState(true);
  const [mode, setMode] = useState<'now' | 'later'>('now');
  // Value of the <input type="datetime-local">, in the browser's local time.
  const [scheduleLocal, setScheduleLocal] = useState('');

  const [scheduleError, setScheduleError] = useState<string | null>(null);
  const scheduleDate = scheduleLocal ? new Date(scheduleLocal) : null;
  const hasValidDate = !!scheduleDate && !Number.isNaN(scheduleDate.getTime());
  const canSubmit = !!name.trim() && !isProcessing && (mode === 'now' || hasValidDate);

  /**
   * Same rules the server enforces (lib/broadcasts/schedule.ts): at least
   * 1 minute ahead, at most 30 days. Checked at click time, not in render,
   * because it depends on the current time.
   */
  function validateSchedule(): string | null {
    if (mode !== 'later') return null;
    if (!hasValidDate) return 'Pick a date and time';
    const lead = scheduleDate!.getTime() - Date.now();
    if (lead < 60_000) return 'Must be at least 1 minute from now';
    if (lead > 30 * 24 * 60 * 60 * 1000) return 'Must be within the next 30 days';
    return null;
  }

  useEffect(() => {
    async function calculateReach() {
      setLoadingReach(true);
      try {
        const supabase = createClient();

        if (audience.type === 'all') {
          const { count } = await supabase
            .from('contacts')
            .select('*', { count: 'exact', head: true });
          setEstimatedReach(count ?? 0);
        } else if (audience.type === 'tags' && audience.tagIds && audience.tagIds.length > 0) {
          const { data: contactTags } = await supabase
            .from('contact_tags')
            .select('contact_id')
            .in('tag_id', audience.tagIds);

          const uniqueIds = new Set((contactTags ?? []).map((ct) => ct.contact_id));
          setEstimatedReach(uniqueIds.size);
        } else if (audience.type === 'manual' && audience.contactIds) {
          setEstimatedReach(new Set(audience.contactIds).size);
        } else if (audience.type === 'csv' && audience.csvContacts) {
          setEstimatedReach(audience.csvContacts.length);
        } else if (audience.type === 'custom_field' && audience.customField?.fieldId && audience.customField.value) {
          const { fieldId, operator, value } = audience.customField;
          let q = supabase
            .from('contact_custom_values')
            .select('contact_id')
            .eq('custom_field_id', fieldId);
          if (operator === 'is') q = q.eq('value', value);
          else if (operator === 'is_not') q = q.neq('value', value);
          else q = q.ilike('value', `%${value}%`);
          const { data } = await q;
          const ids = new Set((data ?? []).map((r) => r.contact_id));
          setEstimatedReach(ids.size);
        } else {
          setEstimatedReach(0);
        }
      } finally {
        setLoadingReach(false);
      }
    }

    calculateReach();
  }, [audience]);

  const audienceLabel =
    audience.type === 'all'
      ? 'All Contacts'
      : audience.type === 'manual'
        ? `Selected contacts (${audience.contactIds?.length ?? 0})`
      : audience.type === 'tags'
        ? `Tags (${audience.tagIds?.length ?? 0} selected)`
        : audience.type === 'csv'
          ? 'CSV Upload'
          : 'Custom';

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-semibold text-white">Review & Save</h2>
        <p className="mt-1 text-sm text-slate-400">
          Name your broadcast, pick a sending speed and save it. You start sending from the broadcast page.
        </p>
      </div>

      {/* Broadcast Name */}
      <div>
        <label className="mb-1.5 block text-sm font-medium text-white">Broadcast Name</label>
        <Input
          value={name}
          onChange={(e) => onNameChange(e.target.value)}
          placeholder="e.g. Summer Sale Announcement"
          className="border-slate-700 bg-slate-800 text-white placeholder:text-slate-500"
        />
      </div>

      {/* Summary Card */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-4 space-y-3">
        <p className="text-sm font-medium text-white">Summary</p>
        <div className="grid grid-cols-2 gap-3 text-sm">
          <div>
            <p className="text-xs text-slate-400">Template</p>
            <p className="text-white">{template.name}</p>
          </div>
          <div>
            <p className="text-xs text-slate-400">Audience</p>
            <p className="text-white">{audienceLabel}</p>
          </div>
          <div>
            <p className="text-xs text-slate-400">Estimated Reach</p>
            <div className="flex items-center gap-1.5">
              {loadingReach ? (
                <Loader2 className="h-3 w-3 animate-spin text-primary" />
              ) : (
                <>
                  <Users className="h-3.5 w-3.5 text-primary" />
                  <p className="font-medium text-white">{estimatedReach.toLocaleString()}</p>
                </>
              )}
            </div>
          </div>
          <div>
            <p className="text-xs text-slate-400">Language</p>
            <p className="text-white">{template.language ?? 'en_US'}</p>
          </div>
        </div>
      </div>

      {/* Sending speed */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-4 space-y-3">
        <div className="flex items-center gap-2">
          <Gauge className="h-4 w-4 text-primary" />
          <p className="text-sm font-medium text-white">Sending speed</p>
        </div>
        <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Sending speed">
          {SEND_RATES.map((rate) => (
            <button
              key={rate}
              type="button"
              role="radio"
              aria-checked={sendRate === rate}
              onClick={() => onSendRateChange(rate)}
              disabled={isProcessing}
              className={`rounded-lg border px-3 py-2 text-left transition-colors ${
                sendRate === rate
                  ? 'border-primary/40 bg-primary/10'
                  : 'border-slate-700 hover:bg-slate-800'
              }`}
            >
              <p className={`text-sm font-semibold ${sendRate === rate ? 'text-primary' : 'text-white'}`}>
                {rate} msg/sec
              </p>
              <p className="text-xs text-slate-400">
                {loadingReach
                  ? '…'
                  : `~${formatDuration(estimateSeconds(estimatedReach, rate))}`}
              </p>
            </button>
          ))}
        </div>
        <p className="text-xs text-slate-500">
          80 msg/sec is WhatsApp&apos;s default limit per phone number.
        </p>
      </div>

      {/* When to send */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-4 space-y-3">
        <p className="text-sm font-medium text-white">When to send</p>
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="When to send">
          {([
            { key: 'now', label: 'Send when I press Start', icon: Send },
            { key: 'later', label: 'Schedule for later', icon: CalendarClock },
          ] as const).map(({ key, label, icon: Icon }) => (
            <button
              key={key}
              type="button"
              role="radio"
              aria-checked={mode === key}
              onClick={() => { setMode(key); setScheduleError(null); }}
              disabled={isProcessing}
              className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-sm font-medium transition-colors ${
                mode === key
                  ? 'border-primary/30 bg-primary/10 text-primary'
                  : 'border-slate-700 text-slate-400 hover:bg-slate-800 hover:text-white'
              }`}
            >
              <Icon className="h-4 w-4" />
              {label}
            </button>
          ))}
        </div>
        {mode === 'later' && (
          <div className="space-y-1">
            <label htmlFor="schedule-at" className="block text-xs text-slate-400">
              Send at (your local time)
            </label>
            <Input
              id="schedule-at"
              type="datetime-local"
              value={scheduleLocal}
              onChange={(e) => { setScheduleLocal(e.target.value); setScheduleError(null); }}
              className="max-w-xs border-slate-700 bg-slate-800 text-white"
            />
            {scheduleError && <p className="text-xs text-red-400">{scheduleError}</p>}
            <p className="text-xs text-slate-500">
              Contacts are captured now. Anyone added to the audience later won&apos;t be included.
            </p>
          </div>
        )}
      </div>

      {/* Processing overlay */}
      {isProcessing && (
        <div className="rounded-xl border border-primary/20 bg-primary/5 p-4">
          <div className="mb-2 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Loader2 className="h-4 w-4 animate-spin text-primary" />
              <p className="text-sm font-medium text-white">Saving broadcast and contacts…</p>
            </div>
            <span className="text-xs font-medium text-primary">{progress}%</span>
          </div>
          <div className="h-1.5 w-full rounded-full bg-slate-800">
            <div
              className="h-1.5 rounded-full bg-primary transition-all duration-300"
              style={{ width: `${progress}%` }}
            />
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 pt-4">
        <Button
          variant="outline"
          onClick={onBack}
          disabled={isProcessing}
          className="border-slate-700 text-slate-300"
        >
          <ArrowLeft className="h-4 w-4" />
          Back
        </Button>

        <div className="flex items-center gap-2">
          <Button
            disabled={!canSubmit}
            onClick={() => {
              const err = validateSchedule();
              setScheduleError(err);
              if (!err) setShowConfirm(true);
            }}
            className="bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
          >
            <Save className="h-4 w-4" />
            Save Broadcast
          </Button>
          <Dialog open={showConfirm} onOpenChange={setShowConfirm}>
          <DialogContent className="border-slate-700 bg-slate-900 sm:max-w-md">
            <DialogHeader>
              <DialogTitle className="text-white">Save broadcast</DialogTitle>
              <DialogDescription className="text-slate-400">
                <span className="font-medium text-white">{estimatedReach.toLocaleString()}</span>{' '}
                contacts with the{' '}
                <span className="font-medium text-white">{template.name}</span> template at{' '}
                <span className="font-medium text-white">{sendRate} msg/sec</span>
                {mode === 'later' && scheduleDate ? (
                  <>, scheduled for <span className="font-medium text-white">{scheduleDate.toLocaleString()}</span></>
                ) : null}
                . Nothing is sent yet: after saving, press <span className="font-medium text-white">Start Broadcasting</span> on the broadcast page.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button
                variant="outline"
                onClick={() => setShowConfirm(false)}
                className="border-slate-700 text-slate-300"
              >
                Cancel
              </Button>
              <Button
                onClick={() => {
                  // Re-check: time may have passed while the dialog was open.
                  const err = validateSchedule();
                  if (err) {
                    setScheduleError(err);
                    setShowConfirm(false);
                    return;
                  }
                  setShowConfirm(false);
                  onSave(mode === 'later' && scheduleDate ? scheduleDate.toISOString() : undefined);
                }}
                className="bg-primary text-primary-foreground hover:bg-primary/90"
              >
                <Save className="h-4 w-4" />
                Save
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
        </div>
      </div>
    </div>
  );
}
