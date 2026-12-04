import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { buttonClasses } from '@/components/button';
import { tradeLabel } from '@/lib/check/trades';
import { loadFeedbackSummary, type FeedbackListRow } from '@/lib/site-feedback/service';
import { feedbackOwnerGate } from '@/lib/site-feedback/owner-gate';
import { createAdminClient } from '@/lib/supabase/admin';
import { markHandledAction } from './actions';

export const metadata: Metadata = {
  title: 'Feedback',
  robots: { index: false, follow: false },
};

const APP_LABEL: Record<string, string> = { iphone: 'iPhone app', android: 'Android app', web: 'The website is fine', unsure: 'Not sure' };

function tradeOf(r: Pick<FeedbackListRow, 'missing_trade' | 'missing_trade_other'>): string | null {
  if (!r.missing_trade) return null;
  if (r.missing_trade === 'other') return r.missing_trade_other ? `Other: ${r.missing_trade_other}` : 'Other';
  return tradeLabel(r.missing_trade, 'en');
}

/**
 * Round 49 (HOLLER_FEEDBACK_WIDGET): what visitors and members said in the feedback form. Owner only: the proxy and this page both check
 * HOLLER_OWNER_USER_ID. Counts per answer (missing trades ranked, the phone app split) and the latest answers with "Mark handled".
 * English only (no member sees this page). Emails are shown only so the owner can answer; they are wiped after 365 days.
 */
export default async function OwnerFeedbackPage() {
  const gate = await feedbackOwnerGate();
  if (!gate.ok) notFound();
  const s = await loadFeedbackSummary(createAdminClient());
  if (!s) {
    return (
      <div>
        <h1 className="font-display text-3xl font-semibold text-ink">Feedback</h1>
        <p role="alert" className="mt-6 text-danger">
          The feedback could not be read. Has migration 0048 been run?
        </p>
      </div>
    );
  }
  const appTotal = s.apps.reduce((n, a) => n + a.n, 0);
  return (
    <div>
      <h1 className="font-display text-3xl font-semibold text-ink">Feedback</h1>
      <p className="mt-2 text-muted">
        {s.total} {s.total === 1 ? 'answer' : 'answers'}, {s.unhandled} not handled yet{s.capped ? ' (counts are of the newest 5,000)' : ''}.
      </p>

      <section className="mt-8" aria-labelledby="fb-trades">
        <h2 id="fb-trades" className="text-xl font-semibold text-ink">
          Missing trades
        </h2>
        {s.trades.length === 0 ? (
          <p className="mt-2 text-ink">Nobody named a trade yet.</p>
        ) : (
          <ol className="mt-2 flex flex-col divide-y divide-line rounded-card border border-line bg-surface">
            {s.trades.map((x) => (
              <li key={x.trade} className="flex justify-between gap-4 px-4 py-2" data-trade={x.trade}>
                <span className="text-ink">{x.label}</span>
                <span className="font-mono tabular-nums">{x.n}</span>
              </li>
            ))}
          </ol>
        )}
        {s.otherTrades.length > 0 ? <p className="mt-2 text-sm text-muted">Other, in their words: {s.otherTrades.join('; ')}</p> : null}
      </section>

      <section className="mt-8" aria-labelledby="fb-app">
        <h2 id="fb-app" className="text-xl font-semibold text-ink">
          Would they use a phone app?
        </h2>
        <ul className="mt-2 flex flex-col divide-y divide-line rounded-card border border-line bg-surface">
          {s.apps.map((a) => (
            <li key={a.choice} className="flex justify-between gap-4 px-4 py-2" data-app={a.choice}>
              <span className="text-ink">{APP_LABEL[a.choice]}</span>
              <span className="font-mono tabular-nums">
                {a.n}
                {appTotal > 0 ? ` (${Math.round((a.n / appTotal) * 100)}%)` : ''}
              </span>
            </li>
          ))}
        </ul>
      </section>

      <section className="mt-8" aria-labelledby="fb-latest">
        <h2 id="fb-latest" className="text-xl font-semibold text-ink">
          Latest answers
        </h2>
        {s.latest.length === 0 ? (
          <p className="mt-2 text-ink">No answers yet.</p>
        ) : (
          <ul className="mt-3 flex flex-col gap-4">
            {s.latest.map((r) => (
              <li key={r.id} className="rounded-card border border-line bg-surface p-4" data-feedback={r.id}>
                <p className="text-sm text-muted">
                  {r.created_at.slice(0, 16).replace('T', ' ')} UTC, {r.lang === 'es' ? 'Spanish' : 'English'}, from {r.page_path}
                  {r.user_id ? ', a member' : ''}
                </p>
                <dl className="mt-2 grid gap-1 text-sm">
                  {tradeOf(r) ? <Row k="Missing trade" v={tradeOf(r) as string} /> : null}
                  {r.app_choice ? <Row k="Phone app" v={APP_LABEL[r.app_choice] ?? r.app_choice} /> : null}
                  {r.place ? <Row k="Works in" v={r.place} /> : null}
                  {r.email ? <Row k="Email" v={r.email} /> : null}
                </dl>
                {r.message ? <blockquote className="mt-2 whitespace-pre-line break-words rounded-card border border-line bg-background p-3 text-ink">{r.message}</blockquote> : null}
                <div className="mt-3">
                  {r.handled_at ? (
                    <p className="text-sm text-muted">Handled {r.handled_at.slice(0, 10)}</p>
                  ) : (
                    <form action={markHandledAction}>
                      <input type="hidden" name="id" value={r.id} />
                      <button type="submit" className={buttonClasses({ variant: 'secondary', size: 'sm' })}>
                        Mark handled
                      </button>
                    </form>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex flex-wrap gap-x-2">
      <dt className="font-semibold text-ink">{k}:</dt>
      <dd className="break-words text-ink">{v}</dd>
    </div>
  );
}
