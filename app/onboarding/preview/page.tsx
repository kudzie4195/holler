import type { Metadata } from 'next';
import { Suspense } from 'react';
import { ButtonLink } from '@/components/button';
import { Logo } from '@/components/logo';
import { BODY_TEXT, PAGE_BOX } from '@/components/grid';
import { RecentActivity } from '@/components/feed/recent-activity';
import { getProfile, requireUser } from '@/lib/auth/session';
import { redirect } from 'next/navigation';
import { TrialWaitingCard } from '@/components/trial-waiting-card';
import { loadWaitingView } from '@/lib/trial-wait/view';

export const metadata: Metadata = {
  title: 'What Holler watches near you',
  robots: { index: false, follow: false },
};

export default function OnboardingPreviewPage() {
  return (
    <>
      <header className="on-brand bg-brand">
        <div className={`${PAGE_BOX} flex h-16 items-center`}>
          <Logo />
        </div>
      </header>
      <main id="main" className={`${PAGE_BOX} flex-1 pb-16 pt-6 sm:pt-10 ${BODY_TEXT}`}>
        {/* Centred column, like the auth pages (the one exception to the page grid); the logo stays on the grid edge. */}
        <div className="mx-auto max-w-2xl">
        <h1 className="break-words text-4xl text-ink">You are set up.</h1>
        <p className="mt-3 text-lg text-muted">Here is what Holler watches in your area and trades.</p>
        <Suspense fallback={<div aria-hidden="true" className="skeleton mt-8 h-40 w-full" />}>
          <Preview />
        </Suspense>
        <ButtonLink href="/app" size="lg" className="mt-8">
          See my matches
        </ButtonLink>
        </div>
      </main>
    </>
  );
}

async function Preview() {
  const user = await requireUser('/onboarding/preview');
  // No profile yet: the setup form comes first.
  const profile = await getProfile(user.id);
  if (!profile) redirect('/onboarding');
  // Round 38 (HOLLER_TRIAL_WAITS_ENABLED): a member whose trial waits for their area is told so here, on the sign-up confirmation, with the real
  // counts near them. null while the switch is off or the member is not waiting: the page is what it was.
  const waiting = await loadWaitingView(profile, 'en');
  if (waiting?.kind === 'started') redirect('/app');
  return (
    <div className="mt-8">
      {waiting?.kind === 'waiting' ? <div className="mb-8"><TrialWaitingCard view={waiting} lang="en" /></div> : null}
      <RecentActivity userId={user.id} />
    </div>
  );
}
