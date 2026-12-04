'use client';

import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent, type MouseEvent } from 'react';
import { buttonClasses } from '@/components/button';
import type { FeedbackError } from '@/lib/site-feedback/model';
import type { FeedbackWords } from '@/lib/site-feedback/words';
import { FeedbackFields } from './feedback-fields';

/**
 * Round 49: the "Feedback" button on every page (rendered by app/layout.tsx only while HOLLER_FEEDBACK_WIDGET is on; this component never
 * reads the switch). Without JavaScript it is a plain link to /feedback (or /es/feedback). With JavaScript it opens the same form in a
 * native modal <dialog>: the browser traps focus inside it, Esc closes it, and focus goes back to the button.
 *
 * Placement, tested at 375 px (round 49 report): without JavaScript the link sits in the page flow after the footer, so it can never
 * cover anything. With JavaScript it is fixed at the bottom right, above the safe area, one line high, and it steps aside (fades out,
 * not clickable, out of the tab order) whenever a link, button or form control is under it, so it never covers a call to action; it
 * comes back as soon as the page scrolls clear. A spacer of its height closes the page, so at the very bottom nothing is under it. The
 * site has no bottom navigation bar. Not shown on the form pages themselves.
 *
 * Payload (review P2-5): the page carries only the button's few words in each language (FeedbackLabels). The form's words, the trade list,
 * a fresh time token and whether the visitor is a signed-in member (review P2-4: no email field for a member on any page) come from
 * GET /api/site-feedback when the dialog opens.
 */
export interface FeedbackLabels {
  button: string;
  close: string;
  loading: string;
  failed: string;
}
type State = { kind: 'idle' } | { kind: 'sending' } | { kind: 'sent' } | { kind: 'error'; error: FeedbackError };

const ERRORS: readonly FeedbackError[] = ['empty', 'email', 'message', 'fast', 'limited', 'failed'];
const noSubscribe = () => () => {};
const INTERACTIVE = 'a[href], button, input, select, textarea, summary, label, [role="button"], [tabindex]:not([tabindex="-1"])';

/** Is a link, button or form control under the fixed button (sampled at its centre and four inner corners)? */
function coversControl(btn: HTMLElement): boolean {
  const r = btn.getBoundingClientRect();
  const pts: [number, number][] = [
    [r.left + r.width / 2, r.top + r.height / 2],
    [r.left + 2, r.top + 2],
    [r.right - 2, r.top + 2],
    [r.left + 2, r.bottom - 2],
    [r.right - 2, r.bottom - 2],
  ];
  for (const [x, y] of pts) {
    for (const el of document.elementsFromPoint(x, y)) {
      // The button itself, and the open feedback dialog (it sits above everything while open), say nothing about the page under it.
      if (el === btn || btn.contains(el) || el.closest('dialog')) continue;
      if (el.closest(INTERACTIVE)) return true;
      break;
    }
  }
  return false;
}

type Loaded = { t: string; member: boolean; words: FeedbackWords } | 'loading' | 'failed';

export function FeedbackWidget({ labels }: { labels: { en: FeedbackLabels; es: FeedbackLabels } }) {
  const pathname = usePathname() ?? '/';
  const dialog = useRef<HTMLDialogElement>(null);
  const [state, setState] = useState<State>({ kind: 'idle' });
  const [form, setForm] = useState<Loaded>('loading');
  // The member app writes the member's language on <html> before the first paint (components/app-header.tsx AppLangScript).
  const docLang = useSyncExternalStore(noSubscribe, () => document.documentElement.lang, () => '');
  // False in the server HTML and before hydration: the in-flow link. True in the browser: the fixed button.
  const hydrated = useSyncExternalStore(noSubscribe, () => true, () => false);
  const btn = useRef<HTMLAnchorElement>(null);
  const [covering, setCovering] = useState(false);
  useEffect(() => {
    if (!hydrated) return;
    let frame = 0;
    const check = () => {
      frame = 0;
      const b = btn.current;
      if (b) setCovering(document.activeElement !== b && coversControl(b));
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(check);
    };
    schedule();
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    const mo = new MutationObserver(schedule);
    mo.observe(document.body, { childList: true, subtree: true });
    return () => {
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      mo.disconnect();
    };
  }, [hydrated, pathname]);

  if (pathname === '/feedback' || pathname === '/es/feedback') return null;
  const es = pathname === '/es' || pathname.startsWith('/es/') || (pathname.startsWith('/app') && docLang === 'es');
  const lang = es ? 'es' : 'en';
  const l = es ? labels.es : labels.en;
  const href = es ? '/es/feedback' : '/feedback';

  async function open(e: MouseEvent<HTMLAnchorElement>) {
    const d = dialog.current;
    if (!d || typeof d.showModal !== 'function') return; // no dialog support: follow the link to the form page
    e.preventDefault();
    setState({ kind: 'idle' });
    setForm('loading');
    d.showModal();
    try {
      const res = await fetch(`/api/site-feedback?lang=${lang}`, { cache: 'no-store' });
      const body = (await res.json()) as { t?: unknown; member?: unknown; words?: FeedbackWords };
      setForm(typeof body.t === 'string' && body.words && typeof body.words.title === 'string' ? { t: body.t, member: body.member === true, words: body.words } : 'failed');
    } catch {
      setForm('failed');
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

  if (!hydrated) {
    return (
      <div className="flex justify-end px-3 py-3 print:hidden">
        <a href={href} className="inline-flex min-h-11 items-center rounded-control border border-line-strong bg-surface px-4 text-sm font-semibold text-ink hover:border-ink">
          {l.button}
        </a>
      </div>
    );
  }

  return (
    <>
      <div aria-hidden="true" className="h-16 print:hidden" />
      <a
        ref={btn}
        href={href}
        onClick={open}
        tabIndex={covering ? -1 : undefined}
        aria-hidden={covering ? true : undefined}
        data-covering={covering ? 'true' : undefined}
        className={`fixed bottom-[max(0.75rem,env(safe-area-inset-bottom))] right-3 z-30 inline-flex min-h-11 items-center rounded-control border border-line-strong bg-surface px-4 text-sm font-semibold text-ink shadow-lift transition-opacity duration-150 hover:border-ink print:hidden ${covering ? 'pointer-events-none opacity-0' : 'opacity-100'}`}
      >
        {l.button}
      </a>
      <dialog
        ref={dialog}
        aria-labelledby="fb-dialog-h"
        lang={lang}
        className="m-0 mt-auto max-h-[90dvh] w-full max-w-none overflow-y-auto rounded-t-card border border-line bg-surface p-0 text-ink backdrop:bg-ink/40 sm:m-auto sm:max-w-lg sm:rounded-card"
      >
        <div className="p-5 sm:p-6">
          <div className="flex items-start justify-between gap-4">
            <h2 id="fb-dialog-h" className="text-2xl text-ink">
              {typeof form === 'object' ? form.words.title : l.button}
            </h2>
            <button type="button" onClick={() => dialog.current?.close()} className={buttonClasses({ variant: 'ghost', size: 'sm' })}>
              {l.close}
            </button>
          </div>
          {form === 'loading' ? (
            <p role="status" className="mt-4 text-muted">
              {l.loading}
            </p>
          ) : form === 'failed' ? (
            <p role="alert" className="mt-4 text-danger">
              {l.failed}
            </p>
          ) : state.kind === 'sent' ? (
            <p role="status" className="mt-4 text-ink">
              {form.words.thanks}
            </p>
          ) : (
            <form onSubmit={submit} className="relative mt-3 flex flex-col gap-5" noValidate>
              <p className="text-muted">{form.words.intro}</p>
              <FeedbackFields words={form.words} member={form.member} idPrefix="fbd" page={pathname} token={form.t} />
              {state.kind === 'error' ? (
                <p role="alert" className="text-sm font-medium text-danger">
                  {form.words.errors[state.error]}
                </p>
              ) : null}
              <div>
                <button type="submit" disabled={state.kind === 'sending'} className={buttonClasses({ variant: 'primary', size: 'md' })}>
                  {state.kind === 'sending' ? form.words.sending : form.words.send}
                </button>
              </div>
            </form>
          )}
        </div>
      </dialog>
    </>
  );
}
