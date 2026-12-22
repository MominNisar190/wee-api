'use client';

import { Fragment, type ReactNode } from 'react';
import {
  ArrowLeft,
  Copy,
  ExternalLink,
  FileText,
  ImageIcon,
  Phone,
  Reply,
  SendHorizontal,
  Smile,
  Video,
} from 'lucide-react';
import { fillVariables } from '@/lib/templates/variables';
import type { ButtonDraft, CardButtonDraft, TemplateDraft } from '@/lib/templates/types';
import { cn } from '@/lib/utils';

// ── WhatsApp text formatting (*bold* _italic_ ~strike~ ```mono```) ─────────

const TOKEN = /(```[\s\S]+?```|\*[^*\n]+\*|_[^_\n]+_|~[^~\n]+~|\{\{\d+\}\})/g;

/** Render WhatsApp formatting as React nodes (no HTML injection). */
export function renderWhatsAppText(text: string): ReactNode[] {
  const lines = text.split('\n');
  return lines.map((line, li) => (
    <Fragment key={li}>
      {line.split(TOKEN).map((part, i) => {
        if (!part) return null;
        if (part.startsWith('```') && part.endsWith('```') && part.length > 6)
          return <code key={i} className="rounded bg-black/5 px-0.5 font-mono text-[12px]">{part.slice(3, -3)}</code>;
        if (/^\*[^*]+\*$/.test(part)) return <strong key={i}>{part.slice(1, -1)}</strong>;
        if (/^_[^_]+_$/.test(part)) return <em key={i}>{part.slice(1, -1)}</em>;
        if (/^~[^~]+~$/.test(part)) return <s key={i}>{part.slice(1, -1)}</s>;
        if (/^\{\{\d+\}\}$/.test(part))
          return <span key={i} className="rounded bg-emerald-100 px-0.5 text-emerald-800">{part}</span>;
        return <Fragment key={i}>{part}</Fragment>;
      })}
      {li < lines.length - 1 && <br />}
    </Fragment>
  ));
}

function ButtonIcon({ b }: { b: ButtonDraft | CardButtonDraft | { type: 'OTP' } }) {
  const cls = 'size-3.5';
  switch (b.type) {
    case 'URL':
      return <ExternalLink className={cls} />;
    case 'PHONE_NUMBER':
      return <Phone className={cls} />;
    case 'COPY_CODE':
    case 'OTP':
      return <Copy className={cls} />;
    default:
      return <Reply className={cls} />;
  }
}

function buttonLabel(b: ButtonDraft | CardButtonDraft): string {
  if (b.type === 'COPY_CODE') return 'Copy offer code';
  return b.text?.trim() || (b.type === 'URL' ? 'Visit website' : b.type === 'PHONE_NUMBER' ? 'Call phone' : 'Quick reply');
}

/**
 * The clickable target for a button in the preview, or null when it is
 * not actionable (quick reply, copy code, or a dynamic URL whose {{1}}
 * value hasn't been filled in yet).
 */
function buttonHref(b: ButtonDraft | CardButtonDraft): string | null {
  if (b.type === 'PHONE_NUMBER') {
    const num = b.phone_number?.replace(/[\s-]/g, '');
    return num ? `tel:${num}` : null;
  }
  if (b.type === 'URL') {
    const url = b.url?.trim();
    if (!url || !/^https?:\/\//i.test(url)) return null;
    if (url.includes('{{1}}')) {
      // Dynamic link — only clickable once an example value is given.
      const example = (b.example ?? '').trim();
      return example ? url.replace('{{1}}', example) : null;
    }
    return url;
  }
  return null;
}

function MediaBox({ format, url, name, className }: { format: string; url?: string; name?: string; className?: string }) {
  if (url && format === 'IMAGE') {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={url} alt="Header sample" className={cn('w-full rounded-md object-cover', className)} />;
  }
  if (url && format === 'VIDEO') {
    return <video src={url} className={cn('w-full rounded-md', className)} muted playsInline controls={false} />;
  }
  const Icon = format === 'VIDEO' ? Video : format === 'DOCUMENT' ? FileText : ImageIcon;
  return (
    <div className={cn('flex h-32 w-full flex-col items-center justify-center gap-1 rounded-md bg-[#d8dee3] text-slate-500', className)}>
      <Icon className="size-8" />
      <span className="max-w-[90%] truncate text-[11px]">{name || format.toLowerCase()}</span>
    </div>
  );
}

function ButtonList({ buttons }: { buttons: (ButtonDraft | CardButtonDraft)[] }) {
  if (!buttons.length) return null;
  // WhatsApp shows up to 3 buttons, then "See all options".
  const shown = buttons.length > 3 ? buttons.slice(0, 2) : buttons;
  return (
    <div className="mt-1 divide-y divide-black/5 border-t border-black/5">
      {shown.map((b, i) => {
        const href = buttonHref(b);
        const inner = (
          <>
            <ButtonIcon b={b} />
            <span className="truncate">{buttonLabel(b)}</span>
          </>
        );
        const cls = 'flex items-center justify-center gap-1.5 py-2 text-[13px] font-medium text-[#00a5f4]';
        return href ? (
          <a
            key={i}
            href={href}
            target={href.startsWith('http') ? '_blank' : undefined}
            rel="noopener noreferrer"
            className={`${cls} hover:underline`}
            // Preview-only click: don't let it bubble to any parent handler.
            onClick={(e) => e.stopPropagation()}
          >
            {inner}
          </a>
        ) : (
          <div key={i} className={cls}>
            {inner}
          </div>
        );
      })}
      {buttons.length > 3 && (
        <div className="flex items-center justify-center gap-1.5 py-2 text-[13px] font-medium text-[#00a5f4]">
          See all options
        </div>
      )}
    </div>
  );
}

function Bubble({ children, time }: { children: ReactNode; time: string }) {
  return (
    <div className="relative max-w-[88%] rounded-lg rounded-tl-none bg-white px-2 pt-1.5 pb-1 text-[13.5px] leading-snug text-[#111b21] shadow-sm">
      {children}
      <div className="mt-0.5 text-right text-[10px] text-slate-500">{time}</div>
    </div>
  );
}

export function WhatsAppPreview({
  draft,
  businessName = 'Business',
  className,
}: {
  draft: TemplateDraft;
  businessName?: string;
  className?: string;
}) {
  const time = '10:13 am';
  const body = fillVariables(draft.body.text, draft.body.examples);
  const headerText = fillVariables(draft.header.text, [draft.header.textExample]);
  const isOtp = draft.templateType === 'otp';
  const empty = !isOtp && !draft.body.text.trim() && draft.header.format === 'NONE' && !draft.carousel.enabled;

  return (
    <div
      className={cn(
        'mx-auto flex h-[560px] w-full max-w-[300px] flex-col overflow-hidden rounded-[2rem] border-[6px] border-slate-950 bg-slate-950 shadow-xl',
        className,
      )}
      aria-label="WhatsApp message preview"
    >
      <div className="flex items-center gap-2 bg-[#075e54] px-3 py-2.5 text-white">
        <ArrowLeft className="size-4" aria-hidden />
        <div className="flex size-7 items-center justify-center rounded-full bg-white/20 text-xs font-semibold">
          {businessName.charAt(0).toUpperCase()}
        </div>
        <span className="text-sm font-medium">{businessName}</span>
      </div>

      <div
        className="flex-1 space-y-2 overflow-y-auto px-2.5 py-3"
        style={{
          backgroundColor: '#efe7dd',
          backgroundImage:
            'radial-gradient(circle at 12px 12px, rgba(0,0,0,0.045) 2px, transparent 2.5px), radial-gradient(circle at 36px 36px, rgba(0,0,0,0.035) 3px, transparent 3.5px)',
          backgroundSize: '48px 48px',
        }}
      >
        <div className="mx-auto w-fit rounded-md bg-white/80 px-2 py-0.5 text-[10px] text-slate-500 shadow-sm">Today</div>

        {empty ? (
          <Bubble time={time}>
            <span className="text-slate-500">Your message will appear here…</span>
          </Bubble>
        ) : isOtp ? (
          <Bubble time={time}>
            <p>
              <strong>123456</strong> is your verification code.
              {draft.otp.addSecurityRecommendation && ' For your security, do not share this code.'}
            </p>
            {draft.otp.codeExpirationMinutes !== null && (
              <p className="mt-1 text-[12px] text-slate-500">This code expires in {draft.otp.codeExpirationMinutes} minutes.</p>
            )}
            <div className="mt-1 flex items-center justify-center gap-1.5 border-t border-black/5 py-2 text-[13px] font-medium text-[#00a5f4]">
              <Copy className="size-3.5" />
              {draft.otp.buttonText || 'Copy code'}
            </div>
          </Bubble>
        ) : (
          <>
            <Bubble time={time}>
              {!draft.carousel.enabled && draft.header.format === 'TEXT' && headerText.trim() && (
                <p className="mb-1 font-bold">{renderWhatsAppText(headerText)}</p>
              )}
              {!draft.carousel.enabled && ['IMAGE', 'VIDEO', 'DOCUMENT'].includes(draft.header.format) && (
                <MediaBox
                  format={draft.header.format}
                  url={draft.header.mediaPreviewUrl}
                  name={draft.header.mediaFileName}
                  className="mb-1.5"
                />
              )}
              <p className="break-words whitespace-pre-wrap">
                {body.trim() ? renderWhatsAppText(body) : <span className="text-slate-400">Body text…</span>}
              </p>
              {!draft.carousel.enabled && draft.footer.text.trim() && (
                <p className="mt-1 text-[12px] text-slate-500">{draft.footer.text}</p>
              )}
              {!draft.carousel.enabled && <ButtonList buttons={draft.buttons} />}
            </Bubble>

            {draft.carousel.enabled && draft.carousel.cards.length > 0 && (
              <div className="-mx-1 flex snap-x gap-2 overflow-x-auto px-1 pb-1">
                {draft.carousel.cards.map((card, i) => (
                  <div key={i} className="w-[200px] shrink-0 snap-start rounded-lg bg-white p-1.5 shadow-sm">
                    <MediaBox format={draft.carousel.format} url={card.mediaPreviewUrl} name={card.mediaFileName} className="h-28" />
                    <p className="mt-1.5 px-0.5 text-[13px] break-words whitespace-pre-wrap text-[#111b21]">
                      {card.body.trim() ? renderWhatsAppText(fillVariables(card.body, card.bodyExamples)) : <span className="text-slate-400">Card text…</span>}
                    </p>
                    <ButtonList buttons={card.buttons} />
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>

      <div className="flex items-center gap-2 bg-[#f0f2f5] px-2 py-2">
        <div className="flex flex-1 items-center gap-2 rounded-full bg-white px-3 py-1.5 text-slate-400">
          <Smile className="size-4" aria-hidden />
          <span className="text-xs">Message</span>
        </div>
        <div className="flex size-8 items-center justify-center rounded-full bg-[#075e54] text-white">
          <SendHorizontal className="size-4" aria-hidden />
        </div>
      </div>
    </div>
  );
}
