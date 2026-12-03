'use client';

import { useId, useState } from 'react';
import { submitOutcome } from '@/app/app/actions';
import { Button } from '../button';
import { controlClasses } from '../field';
import { t, type Lang } from '@/lib/i18n';
import { JOB_VALUE_MAX, JOB_VALUE_MIN, parseJobValue } from '@/lib/feedback/types';
import { ACT_OUTCOMES, isActOutcome, type ActOutcome, type ActState } from '@/lib/act/outcome';

const LABEL: Record<ActOutcome, 'act.q.job' | 'act.q.quote' | 'act.q.no_luck'> = { job: 'act.q.job', quote: 'act.q.quote', no_luck: 'act.q.no_luck' };

/**
 * Round 44 (HOLLER_ACT_ON_CARD): the one question on a Done card, in place of "Was this helpful?". Got the job / Sent a quote / No luck, and
 * for "Got the job" an optional whole-dollar amount. One answer per card; picking another replaces it. The server action checks the match
 * is the member's own and does the real validation.
 */
export function ActOutcomeQuestion({ matchId, initial, lang }: { matchId: number; initial: ActState | null; lang: Lang }) {
  const [outcome, setOutcome] = useState<ActOutcome | null>(initial?.outcome ?? null);
  const [saved, setSaved] = useState<number | null>(initial?.valueUsd ?? null);
  const [amount, setAmount] = useState(initial?.valueUsd != null ? String(initial.valueUsd) : '');
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const id = useId();

  async function send(next: ActOutcome, value: number | null) {
    setPending(true);
    setError(null);
    setMessage(null);
    try {
      const res = await submitOutcome(matchId, next, value);
      if (res.ok && isActOutcome(res.outcome)) {
        setOutcome(res.outcome);
        setSaved(res.valueUsd ?? null);
        if (res.outcome !== 'job') setAmount('');
        setMessage(t(lang, 'act.q.thanks'));
      } else {
        setError(t(lang, res.error === 'not_ready' ? 'act.q.not_ready' : 'card.save_error'));
      }
    } catch {
      setError(t(lang, 'card.save_error'));
    }
    setPending(false);
  }

  function pick(next: ActOutcome) {
    if (pending || next === outcome) return;
    void send(next, next === 'job' ? saved : null);
  }

  function saveAmount() {
    const value = parseJobValue(amount);
    if (value === undefined) {
      setError(t(lang, 'card.feedback.amount_error'));
      return;
    }
    void send('job', value);
  }

  return (
    <div className="mt-4 border-t border-line pt-3" data-testid="act-outcome">
      <div role="group" aria-labelledby={`${id}-q`} className="flex flex-wrap items-center gap-2">
        <span id={`${id}-q`} className="text-sm font-semibold text-ink">
          {t(lang, 'act.q')}
        </span>
        {ACT_OUTCOMES.map((o) => (
          <Button key={o} size="sm" variant={outcome === o ? 'primary' : 'secondary'} aria-pressed={outcome === o} disabled={pending} onClick={() => pick(o)}>
            {t(lang, LABEL[o])}
          </Button>
        ))}
      </div>
      {outcome === 'job' ? (
        <div className="mt-3 flex flex-wrap items-end gap-2">
          <div className="flex flex-col gap-1">
            <label htmlFor={`${id}-value`} className="text-sm font-medium text-ink">
              {t(lang, 'act.q.amount')}
            </label>
            <input
              id={`${id}-value`}
              type="number"
              inputMode="numeric"
              min={JOB_VALUE_MIN}
              max={JOB_VALUE_MAX}
              step={1}
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder={t(lang, 'act.q.dollars')}
              className={`${controlClasses} w-40`}
            />
          </div>
          <Button size="sm" variant="secondary" disabled={pending} onClick={saveAmount}>
            {t(lang, 'act.q.save_amount')}
          </Button>
        </div>
      ) : null}
      <p className="mt-2 text-xs text-muted">{t(lang, 'act.q.note')}</p>
      <p role="status" className="mt-2 text-sm text-muted empty:hidden">
        {message}
      </p>
      <p role="alert" className="mt-2 text-sm font-medium text-danger empty:hidden">
        {error}
      </p>
    </div>
  );
}
