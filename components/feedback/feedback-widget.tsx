'use client';

import { usePathname } from 'next/navigation';
import { useRef, useState, useSyncExternalStore, type FormEvent, type MouseEvent } from 'react';
import { buttonClasses } from '@/components/button';
import type { FeedbackError } from '@/lib/site-feedback/model';
import type { FeedbackWords } from '@/lib/site-feedback/words';
import { FeedbackFields } from './feedback-fields';

/**
 * Round 49: the "Feedback" button on every page (rendered by app/layout.tsx only while HOLLER_FEEDBACK_WIDGET is on; this component never
 * reads the switch). Without JavaScript it is a plain link to /feedback (or /es/feedback). With JavaScript it opens the same form in a
 * native modal <dialog>: the browser traps focus inside it, Esc closes it, and focus goes back to the button.
 *
 * Placement: fixed at the bottom right, above the safe area, small (one line). A spacer of the same height closes the page, so the last
 * links of the footer can always be scrolled clear of it; the site has no bottom navigation bar to collide with. Not shown on the form
 * pages themselves.
 */
type State = { kind: 'idle' } | { kind: 'sending' } | { kind: 'sent' } | { kind: 'error'; error: FeedbackError };

const ERRORS: readonly FeedbackError[] = ['empty', 'email', 'message', 'fast', 'limited', 'failed'];
const noSubscribe = () => () => {};

export function FeedbackWidget({ words }: { words: { en: FeedbackWords; es: FeedbackWords } }) {
  const pathname = usePathname() ?? '/';
  const dialog = useRef<HTMLDialogElement>(null);
  const [state, setState] = useState<State>({ kind: 'idle' });
  const [token, setToken] = useState<string | null>(null);
  // The member app writes the member's language on <html> before the first paint (components/app-header.tsx AppLangScript).
  const docLang = useSyncExternalStore(noSubscribe, () => document.documentElement.lang, () => '');

  if (pathname === '/feedback' || pathname === '/es/feedback') return null;
  const es = pathname === '/es' || pathname.startsWith('/es/') || (pathname.startsWith('/app') && docLang === 'es');
  const w = es ? words.es : words.en;
  const member = pathname === '/app' || pathname.startsWith('/app/');
  const href = es ? '/es/feedback' : '/feedback';

  async function open(e: MouseEvent<HTMLAnchorElement>) {
    const d = dialog.current;
    if (!d || typeof d.showModal !== 'function') return; // no dialog support: follow the link to the form page
    e.preventDefault();
    setState({ kind: 'idle' });
    setToken(null);
    d.showModal();
    try {
      const res = await fetch('/api/site-feedback', { cache: 'no-store' });
      const body = (await res.json()) as { t?: unknown };
      setToken(typeof body.t === 'string' ? body.t : null);
    } catch {
      setToken(null);
    }
  }

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setState({ kind: 'sending' });
    const data = Object.fromEntries(new FormData(e.currentTarget).entries());
    try {
      const res = await fetch('/api/site-feedback', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...data, page: pathname }),
      });
      const body = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (body.ok) setState({ kind: 'sent' });
      else setState({ kind: 'error', error: ERRORS.includes(body.error as FeedbackError) ? (body.error as FeedbackError) : 'failed' });
    } catch {
      setState({ kind: 'error', error: 'failed' });
    }
  }

  return (
    <>
      <div aria-hidden="true" className="h-16 print:hidden" />
      <a
        href={href}
        onClick={open}
        className="fixed bottom-[max(0.75rem,env(safe-area-inset-bottom))] right-3 z-30 inline-flex min-h-11 items-center rounded-control border border-line-strong bg-surface px-4 text-sm font-semibold text-ink shadow-lift hover:border-ink print:hidden"
      >
        {w.button}
      </a>
      <dialog
        ref={dialog}
        aria-labelledby="fb-dialog-h"
        lang={w.lang}
        className="m-0 mt-auto max-h-[90dvh] w-full max-w-none overflow-y-auto rounded-t-card border border-line bg-surface p-0 text-ink backdrop:bg-ink/40 sm:m-auto sm:max-w-lg sm:rounded-card"
      >
        <div className="p-5 sm:p-6">
          <div className="flex items-start justify-between gap-4">
            <h2 id="fb-dialog-h" className="text-2xl text-ink">
              {w.title}
            </h2>
            <button type="button" onClick={() => dialog.current?.close()} className={buttonClasses({ variant: 'ghost', size: 'sm' })}>
              {w.close}
            </button>
          </div>
          {state.kind === 'sent' ? (
            <p role="status" className="mt-4 text-ink">
              {w.thanks}
            </p>
          ) : (
            <form onSubmit={submit} className="relative mt-3 flex flex-col gap-5" noValidate>
              <p className="text-muted">{w.intro}</p>
              <FeedbackFields words={w} member={member} idPrefix="fbd" page={pathname} token={token} />
              {state.kind === 'error' ? (
                <p role="alert" className="text-sm font-medium text-danger">
                  {w.errors[state.error]}
                </p>
              ) : null}
              <div>
                <button type="submit" disabled={state.kind === 'sending'} className={buttonClasses({ variant: 'primary', size: 'md' })}>
                  {state.kind === 'sending' ? w.sending : w.send}
                </button>
              </div>
            </form>
          )}
        </div>
      </dialog>
    </>
  );
}
