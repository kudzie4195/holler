'use client';

import Link from 'next/link';
import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import { Button } from './button';
import { Field, controlClasses } from './field';
import { hardNavigate } from './format';
import { Input } from './input';
import { Select } from './select';
import { t, type Lang } from '@/lib/i18n';

export interface RequestTradeGroup {
  label: string | null;
  options: { id: string; label: string }[];
}

type FieldName = 'trade' | 'zip' | 'description' | 'email' | 'consent';
type Errors = Partial<Record<FieldName, string>>;

// Mirrors lib/requests/constants.ts (kept literal so this client file imports no server code).
const DESC_MIN = 20;
const DESC_MAX = 500;
const ORDER: FieldName[] = ['trade', 'zip', 'description', 'email', 'consent'];

const noop = () => () => {};

/**
 * Round 47 (HOLLER_REQUESTS_V2, decided on the server and passed as a prop): the honest "who will see it" line. `routing` says whether
 * HOLLER_REQUEST_ROUTING is on (only then may the line say Holler will look for a business). `labels` are the trade names to print.
 */
export interface RequestPreview {
  routing: boolean;
  labels: Record<string, string>;
}

/** The server answers a band, never an exact count above 1 (lib/requests/precount.ts countBand). */
type Band = 'none' | 'one' | 'few' | 'many';
type CountState = { kind: 'idle' } | { kind: 'checking' } | { kind: 'error' } | { kind: 'count'; band: Band; trade: string; zip: string };
const BANDS: readonly Band[] = ['none', 'one', 'few', 'many'];

/** "Heating and air (HVAC)" reads "heating and air (HVAC)" inside a sentence; "HVAC" stays as it is. */
function inSentence(label: string): string {
  return /^[A-Z][a-z]/.test(label) ? label[0].toLowerCase() + label.slice(1) : label;
}

/** The line under the ZIP field. Exported for tests. */
export function countLine(lang: Lang, state: CountState, preview: RequestPreview): string {
  if (state.kind === 'checking') return t(lang, 'req.count.checking');
  if (state.kind === 'error') return t(lang, 'req.count.error');
  if (state.kind !== 'count') return '';
  const trade = inSentence(preview.labels[state.trade] ?? state.trade);
  if (state.band === 'one') return t(lang, 'req.count.one', { trade, zip: state.zip });
  if (state.band === 'few') return t(lang, 'req.count.few', { trade, zip: state.zip });
  if (state.band === 'many') return t(lang, 'req.count.many', { trade, zip: state.zip });
  return t(lang, preview.routing ? 'req.count.none_routing' : 'req.count.none', { trade, zip: state.zip });
}

/**
 * The /request form. A plain POST to /api/requests that works with no JavaScript (the browser checks required fields and lengths,
 * the server answers with a redirect to /request/sent). With JavaScript it posts JSON instead, keeps what was typed when something
 * needs fixing, and shows each problem next to its field.
 * Round 47: `lang` 'es' is the /es/request form (Spanish words, a hidden lang field, /es/request/sent). `preview` (switch on) adds the
 * count line; `prefill` (switch on) reads ?trade= and ?zip= from the address once, in the browser, so the page itself stays static.
 * With none of them the markup is what it was.
 */
export function RequestForm({
  groups,
  lang = 'en',
  preview,
  prefill = false,
}: {
  groups: RequestTradeGroup[];
  lang?: Lang;
  preview?: RequestPreview;
  prefill?: boolean;
}) {
  const enhanced = useSyncExternalStore(noop, () => true, () => false);
  const formRef = useRef<HTMLFormElement>(null);
  const [errors, setErrors] = useState<Errors>({});
  const [message, setMessage] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [length, setLength] = useState(0);
  const descId = useId();
  const consentId = useId();
  const [count, setCount] = useState<CountState>({ kind: 'idle' });
  const lastAsk = useRef('');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Round 47: ask the server how many members would see this trade at this ZIP (a count, never a name). Only with `preview`.
  const askCount = useCallback(() => {
    if (!preview || !formRef.current) return;
    const form = formRef.current;
    const trade = String((form.elements.namedItem('trade') as HTMLSelectElement | null)?.value ?? '').trim();
    const zip = String((form.elements.namedItem('zip') as HTMLInputElement | null)?.value ?? '').trim();
    if (!trade || !/^\d{5}$/.test(zip)) {
      lastAsk.current = '';
      setCount({ kind: 'idle' });
      return;
    }
    const key = `${trade}|${zip}`;
    if (key === lastAsk.current) return;
    lastAsk.current = key;
    if (timer.current) clearTimeout(timer.current);
    setCount({ kind: 'checking' });
    timer.current = setTimeout(async () => {
      try {
        const res = await fetch(`/api/requests/count?trade=${encodeURIComponent(trade)}&zip=${encodeURIComponent(zip)}`, { headers: { accept: 'application/json' } });
        const json = (await res.json().catch(() => ({}))) as { ok?: boolean; band?: unknown };
        if (lastAsk.current !== key) return;
        if (res.ok && json.ok && BANDS.includes(json.band as Band)) setCount({ kind: 'count', band: json.band as Band, trade, zip });
        else setCount({ kind: 'error' });
      } catch {
        if (lastAsk.current === key) setCount({ kind: 'error' });
      }
    }, 350);
  }, [preview]);

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  // Round 47: ?trade=roofing&zip=30301 from a trade, city or home page block. Read once in the browser; unknown values are ignored.
  useEffect(() => {
    if (!prefill || !formRef.current) return;
    const q = new URLSearchParams(window.location.search);
    const form = formRef.current;
    const trade = (q.get('trade') ?? '').trim();
    const zip = (q.get('zip') ?? '').trim();
    const select = form.elements.namedItem('trade') as HTMLSelectElement | null;
    if (select && trade && groups.some((g) => g.options.some((o) => o.id === trade))) select.value = trade;
    const zipInput = form.elements.namedItem('zip') as HTMLInputElement | null;
    if (zipInput && /^\d{5}$/.test(zip)) zipInput.value = zip;
    askCount();
  }, [prefill, groups, askCount]);

  function check(form: HTMLFormElement): Errors {
    const v = (n: string) => String((form.elements.namedItem(n) as HTMLInputElement | null)?.value ?? '').trim();
    const e: Errors = {};
    if (!v('trade')) e.trade = t(lang, 'req.form.err.trade');
    if (!/^\d{5}$/.test(v('zip'))) e.zip = t(lang, 'req.form.err.zip');
    const d = v('description');
    if (d.length < DESC_MIN) e.description = t(lang, 'req.form.err.desc_min', { n: DESC_MIN });
    else if (d.length > DESC_MAX) e.description = t(lang, 'req.form.err.desc_max', { n: DESC_MAX });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v('email'))) e.email = t(lang, 'req.form.err.email');
    if (!(form.elements.namedItem('consent') as HTMLInputElement | null)?.checked) e.consent = t(lang, 'req.form.err.consent');
    return e;
  }

  function focusFirst(e: Errors) {
    const first = ORDER.find((k) => e[k]);
    if (!first || !formRef.current) return;
    (formRef.current.elements.namedItem(first) as HTMLElement | null)?.focus();
  }

  async function onSubmit(ev: FormEvent<HTMLFormElement>) {
    if (!enhanced) return; // plain form post
    ev.preventDefault();
    const form = ev.currentTarget;
    const local = check(form);
    setErrors(local);
    setMessage(null);
    if (Object.keys(local).length > 0) {
      setMessage(t(lang, 'req.form.err.fields'));
      focusFirst(local);
      return;
    }
    const fd = new FormData(form);
    const body = {
      trade: fd.get('trade'),
      zip: fd.get('zip'),
      description: fd.get('description'),
      email: fd.get('email'),
      consent: fd.get('consent') === 'on',
      leave_blank: fd.get('leave_blank'),
      ...(lang === 'es' ? { lang: 'es' } : {}),
    };
    setPending(true);
    try {
      const res = await fetch('/api/requests', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(body),
      });
      const json = (await res.json().catch(() => ({}))) as { ok?: boolean; errors?: Errors; message?: string };
      if (res.ok && json.ok) {
        hardNavigate(lang === 'es' ? '/es/request/sent' : '/request/sent');
        return;
      }
      const serverErrors = json.errors ?? {};
      setErrors(serverErrors);
      setMessage(json.message ?? t(lang, 'req.form.err.unavailable'));
      focusFirst(serverErrors);
    } catch {
      setMessage(t(lang, 'req.form.err.network'));
    }
    setPending(false);
  }

  return (
    <form
      ref={formRef}
      action="/api/requests"
      method="post"
      noValidate={enhanced}
      onSubmit={onSubmit}
      className="flex flex-col gap-5"
      aria-describedby={message ? 'request-form-message' : undefined}
    >
      <p id="request-form-message" role="alert" className="text-sm font-medium text-danger empty:hidden">
        {message}
      </p>

      {lang === 'es' ? <input type="hidden" name="lang" value="es" /> : null}
      <Select id="request-trade" name="trade" label={t(lang, 'req.form.trade')} required defaultValue="" error={errors.trade} onChange={preview ? askCount : undefined}>
        <option value="" disabled>
          {t(lang, 'req.form.trade_pick')}
        </option>
        {groups.map((g) =>
          g.label ? (
            <optgroup key={g.label} label={g.label}>
              {g.options.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </optgroup>
          ) : (
            g.options.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))
          ),
        )}
      </Select>

      <div className="sm:w-40">
        <Input
          id="request-zip"
          name="zip"
          label={t(lang, 'req.form.zip')}
          inputMode="numeric"
          autoComplete="postal-code"
          pattern="[0-9]{5}"
          maxLength={5}
          required
          placeholder="30030"
          error={errors.zip}
          onChange={preview ? askCount : undefined}
        />
      </div>
      {preview ? (
        <p role="status" aria-live="polite" className="-mt-2 text-sm font-medium text-ink empty:hidden">
          {countLine(lang, count, preview)}
        </p>
      ) : null}

      <Field
        id={descId}
        label={t(lang, 'req.form.desc')}
        hint={t(lang, 'req.form.desc_hint')}
        error={errors.description}
      >
        <textarea
          id={descId}
          name="description"
          required
          minLength={DESC_MIN}
          maxLength={DESC_MAX}
          rows={5}
          onChange={(e) => setLength(e.target.value.trim().length)}
          aria-invalid={errors.description ? true : undefined}
          aria-describedby={`${errors.description ? `${descId}-error` : `${descId}-hint`} ${descId}-count`}
          className={`${controlClasses} resize-y py-3`}
        />
        <p id={`${descId}-count`} className="text-right font-mono text-xs tabular-nums text-muted">
          {length} / {DESC_MAX}
        </p>
      </Field>

      <Input
        id="request-email"
        name="email"
        type="email"
        label={t(lang, 'req.form.email')}
        autoComplete="email"
        required
        maxLength={254}
        hint={t(lang, 'req.form.email_hint')}
        error={errors.email}
      />

      {/* Honeypot: hidden from people, screen readers and autofill (a name no autofill rule maps, autocomplete off, not focusable).
          A filled-in value means a bot; the server accepts and drops it. */}
      <div aria-hidden="true" className="absolute -left-[10000px] top-auto h-px w-px overflow-hidden">
        <label htmlFor="request-leave-blank">{t(lang, 'req.form.honeypot')}</label>
        <input id="request-leave-blank" name="leave_blank" type="text" tabIndex={-1} autoComplete="off" defaultValue="" />
      </div>

      <div className="flex flex-col gap-1.5">
        <label htmlFor={consentId} className="flex min-h-11 cursor-pointer items-start gap-3 text-sm text-ink">
          <input
            id={consentId}
            name="consent"
            type="checkbox"
            required
            aria-invalid={errors.consent ? true : undefined}
            aria-describedby={errors.consent ? `${consentId}-error` : undefined}
            className="mt-0.5 h-5 w-5 shrink-0 accent-brand"
          />
          <span className="min-w-0 break-words">
            {t(lang, 'req.form.consent_a')}{' '}
            <Link href="/terms" className="font-medium text-brand-text underline">
              {t(lang, 'req.form.terms')}
            </Link>{' '}
            {t(lang, 'req.form.and')}{' '}
            <Link href="/privacy" className="font-medium text-brand-text underline">
              {t(lang, 'req.form.privacy')}
            </Link>
            {t(lang, 'req.form.consent_b')}
          </span>
        </label>
        {errors.consent ? (
          <p id={`${consentId}-error`} role="alert" className="text-sm font-medium text-danger">
            {errors.consent}
          </p>
        ) : null}
      </div>

      <div>
        <Button type="submit" size="lg" disabled={pending} className="w-full sm:w-auto">
          {pending ? t(lang, 'req.form.sending') : t(lang, 'req.form.send')}
        </Button>
      </div>
    </form>
  );
}
