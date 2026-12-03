'use client';

import { useState } from 'react';
import { Button } from '../button';
import { hardNavigate } from '../format';
import { t, type Lang } from '@/lib/i18n';
import type { ActCard, ActLink } from '@/lib/act/next-step';

/**
 * Round 44 (HOLLER_ACT_ON_CARD): the card's next step. One line built on the server from what the card holds (lib/act/next-step.ts), then
 * one main button and at most one second one. Real links and buttons, at least 44 px tall on phones, wrapping at any width.
 */
const linkBase = 'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-control px-4 text-sm font-semibold md:min-h-9';
const primaryClass = `${linkBase} border border-brand bg-brand text-on-brand hover:bg-brand-raised`;
const secondaryClass = `${linkBase} border border-line-strong bg-surface text-ink hover:border-ink hover:bg-sand`;

function ActAnchor({ link, primary, lang }: { link: ActLink; primary: boolean; lang: Lang }) {
  return (
    <a
      href={link.href}
      {...(link.external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
      className={primary ? primaryClass : secondaryClass}
      data-testid={primary ? 'act-primary' : 'act-secondary'}
    >
      {link.label}
      {link.external ? <span className="sr-only">{` ${t(lang, 'act.sr_new_tab')}`}</span> : null}
    </a>
  );
}

export function ActRow({ matchId, card, lang }: { matchId: number; card: ActCard; lang: Lang }) {
  return (
    <div className="mt-3" data-testid="act-row" data-kind={card.kind}>
      <p className="break-words text-sm text-ink" data-testid="act-next">
        <span className="font-semibold">{`${t(lang, 'brief.h.next')}: `}</span>
        {card.countdown ? <span className="font-semibold" data-testid="act-countdown">{`${card.countdown} `}</span> : null}
        {card.line}
      </p>
      {card.primary || card.secondary || card.message ? (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {card.primary ? <ActAnchor link={card.primary} primary lang={lang} /> : null}
          {card.secondary ? <ActAnchor link={card.secondary} primary={false} lang={lang} /> : null}
          {card.message ? <CopyMessage matchId={matchId} name={card.message.name} label={card.message.label} lang={lang} /> : null}
        </div>
      ) : null}
    </div>
  );
}

/**
 * "Copy a short message": asks the existing AI drafter (app/api/act/message) for 3 lines to the builder, shows them in an editable box and
 * copies them. The member sends it themselves; Holler never sends anything. Errors use the reply drafts' own words.
 */
function CopyMessage({ matchId, name, label, lang }: { matchId: number; name: string; label: string; lang: Lang }) {
  const [pending, setPending] = useState(false);
  const [text, setText] = useState<string | null>(null);
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [error, setError] = useState<string | null>(null);

  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setState('copied');
    } catch {
      setState('failed');
    }
  }

  async function run() {
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      const res = await fetch('/api/act/message', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ matchId }) });
      if (res.status === 401) {
        hardNavigate('/login');
        return;
      }
      const body = (await res.json().catch(() => ({}))) as { message?: unknown };
      if (res.ok && typeof body.message === 'string' && body.message) {
        setText(body.message);
        await copy(body.message);
      } else if ((res.status === 403 || res.status === 429 || res.status === 503 || res.status === 400) && typeof (body as { message?: unknown }).message === 'string') {
        setError((body as { message: string }).message);
      } else {
        setError(t(lang, 'card.draft_err.generic'));
      }
    } catch {
      setError(t(lang, 'card.draft_err.network'));
    }
    setPending(false);
  }

  return (
    <>
      <Button size="sm" variant="secondary" onClick={run} disabled={pending}>
        {pending ? t(lang, 'card.writing') : label}
      </Button>
      {text !== null ? (
        <div className="mt-2 w-full rounded-card border border-line bg-background p-4" data-testid="act-message">
          <label htmlFor={`act-msg-${matchId}`} className="text-sm font-semibold text-ink">
            {t(lang, 'act.msg.label', { name })}
          </label>
          <textarea
            id={`act-msg-${matchId}`}
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={4}
            className="mt-2 w-full resize-y rounded-control border border-line-strong bg-surface p-3 text-base text-ink hover:border-ink"
          />
          <div className="mt-2 flex flex-wrap items-center gap-3">
            <Button size="sm" variant="secondary" onClick={() => void copy(text)}>
              {t(lang, 'act.msg.copy_again')}
            </Button>
            <span role="status" className="text-sm text-muted">
              {state === 'copied' ? t(lang, 'act.msg.copied') : state === 'failed' ? t(lang, 'act.msg.copy_failed') : ''}
            </span>
          </div>
        </div>
      ) : null}
      <p role="alert" className="w-full text-sm text-danger empty:hidden">
        {error}
      </p>
    </>
  );
}
