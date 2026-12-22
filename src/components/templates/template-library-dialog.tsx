'use client';

import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ImageIcon, Search, ShieldCheck } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { LIBRARY_INDUSTRIES, industryLabel, searchLibrary, type LibraryTemplate } from '@/lib/templates/library';
import { languageLabel } from '@/lib/templates/constants';
import { CategoryBadge, inputClass, selectClass } from './template-badges';
import { renderWhatsAppText } from './whatsapp-preview';

function LibraryCard({ t, onPick }: { t: LibraryTemplate; onPick: () => void }) {
  return (
    <article className="flex flex-col rounded-xl border border-slate-800 bg-slate-900/60 p-4">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="font-medium text-white">{t.title}</h3>
          <p className="text-xs text-slate-500">
            {industryLabel(t.industry)} · {languageLabel(t.language)}
          </p>
        </div>
        <CategoryBadge category={t.category} />
      </div>

      <div className="mt-3 flex-1 space-y-1.5 text-sm text-slate-300">
        {t.templateType === 'otp' ? (
          <p className="flex items-center gap-1.5 text-slate-400">
            <ShieldCheck className="size-4 text-primary" aria-hidden />
            OTP template — Meta generates the text: “123456 is your verification code.” with a Copy code button.
          </p>
        ) : (
          <>
            {t.header.format === 'TEXT' && <p className="font-semibold text-white">{t.header.text}</p>}
            {t.header.format === 'IMAGE' && (
              <p className="flex items-center gap-1 text-xs text-slate-500">
                <ImageIcon className="size-3.5" aria-hidden /> Image header (add your own image)
              </p>
            )}
            <p className="break-words whitespace-pre-wrap">{renderWhatsAppText(t.body)}</p>
            {t.footer && <p className="text-xs text-slate-500">{t.footer}</p>}
            {t.buttons.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {t.buttons.map((b, i) => (
                  <span key={i} className="rounded-md border border-primary/30 bg-primary/10 px-2 py-0.5 text-xs text-primary">
                    {b.type === 'COPY_CODE' ? `Copy code: ${b.example}` : b.text}
                  </span>
                ))}
              </div>
            )}
          </>
        )}
      </div>

      <Button onClick={onPick} className="mt-4 w-fit bg-primary text-primary-foreground hover:bg-primary/90">
        Edit &amp; submit
      </Button>
    </article>
  );
}

export function TemplateLibraryDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const router = useRouter();
  const [query, setQuery] = useState('');
  const [industry, setIndustry] = useState<string>('all');
  const results = useMemo(() => searchLibrary(query, industry), [query, industry]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[85vh] max-h-[85vh] flex-col gap-3 overflow-hidden border-slate-700 bg-slate-950 p-0 sm:max-w-4xl">
        <DialogHeader className="shrink-0 border-b border-slate-800 px-5 pt-5 pb-4">
          <DialogTitle className="text-lg text-white">Template Library — ready-made templates</DialogTitle>
          <DialogDescription className="text-slate-400">
            Pick a template, edit the text as you like, then submit it to Meta for approval. Variables like {'{{1}}'} are
            filled with contact details or your own values when sending.
          </DialogDescription>
        </DialogHeader>

        <div className="flex shrink-0 flex-col gap-2 px-5 sm:flex-row">
          <label className="relative flex-1">
            <span className="sr-only">Search templates</span>
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-slate-500" aria-hidden />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search template (offer, order, fee, appointment…)"
              className={`${inputClass} pl-9`}
            />
          </label>
          <label className="sm:w-64">
            <span className="sr-only">Industry</span>
            <select value={industry} onChange={(e) => setIndustry(e.target.value)} className={`${selectClass} w-full`}>
              <option value="all">All industries</option>
              {LIBRARY_INDUSTRIES.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.label}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="flex shrink-0 items-center justify-between px-5 text-xs text-slate-500">
          <span>
            {results.length} template{results.length === 1 ? '' : 's'}
          </span>
          {(query || industry !== 'all') && (
            <button
              type="button"
              className="text-primary hover:underline"
              onClick={() => {
                setQuery('');
                setIndustry('all');
              }}
            >
              Show all templates
            </button>
          )}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-5 [scrollbar-width:thin]">
          {results.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-800 py-12 text-center text-sm text-slate-400">
              No templates match your search.
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {results.map((t) => (
                <LibraryCard
                  key={t.key}
                  t={t}
                  onPick={() => {
                    onOpenChange(false);
                    router.push(`/templates/new?library=${encodeURIComponent(t.key)}`);
                  }}
                />
              ))}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
