import Link from 'next/link';
import { Card } from '@/components/card';
import { TRIAL_DAYS } from '@/lib/auth/membership';
import { t, type Lang } from '@/lib/i18n';
import type { WaitingView } from '@/lib/trial-wait/view';

/**
 * Round 38: the card a member sees while their free trial waits for their area to go live (HOLLER_TRIAL_WAITS_ENABLED). In the app (/app), on the
 * sign-up confirmation (/onboarding/preview, /es/onboarding/preview) and above the billing block in Settings. Words from the dictionary (tw.*),
 * English and Spanish; the counts sentence is built from real records (lib/trial-wait/counts.ts) and is left out when it could not be read.
 * Never shows a trial end, a day count of the trial or a price: the trial has not started.
 */
export function TrialWaitingCard({ view, lang, settingsLink = true }: { view: WaitingView; lang: Lang; settingsLink?: boolean }) {
  return (
    <Card as="section" aria-labelledby="trial-waiting-h" data-testid="trial-waiting">
      <h2 id="trial-waiting-h" className="h-plain text-2xl text-ink">
        {t(lang, 'tw.wait.h')}
      </h2>
      <p className="mt-2 text-muted">{t(lang, 'tw.wait.p1', { trade: view.trade, place: view.place, days: TRIAL_DAYS })}</p>
      {view.counts ? <p className="mt-3 text-ink">{view.counts}</p> : null}
      <p className="mt-3 text-muted">{t(lang, 'tw.wait.p2')}</p>
      {settingsLink ? (
        <p className="mt-4">
          <Link href="/app/settings" className="inline-flex min-h-11 items-center text-sm font-semibold text-brand-text underline md:min-h-9">
            {t(lang, 'tw.wait.settings')}
          </Link>
        </p>
      ) : null}
    </Card>
  );
}

/** The billing block's replacement in Settings while the trial waits. */
export function WaitingBilling({ lang }: { lang: Lang }) {
  return <p className="text-muted">{t(lang, 'tw.wait.billing')}</p>;
}
