import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { Footer } from '@/components/footer';
import { FooterEs } from '@/components/es/footer';
import { RequestStatusBody } from '@/components/request-status';
import { TopNav } from '@/components/top-nav';
import { TopNavEs } from '@/components/es/top-nav';
import { BODY_TEXT, PAGE_BOX } from '@/components/grid';
import { env } from '@/lib/env';
import { htmlPageText } from '@/lib/requests/status-text';
import { loadStatus } from '@/lib/requests/status';
import { requestsV2Enabled } from '@/lib/requests/v2-switch';
import { createAdminClient } from '@/lib/supabase/admin';

/**
 * /request/status?token=... (round 47, HOLLER_REQUESTS_V2): the resident's private status page. noindex, not in the sitemap,
 * Referrer-Policy no-referrer (lib/security-headers.ts TOKEN_PAGE_PATHS). The token is looked up by its hash (lib/requests/status.ts).
 * Off: 404 (proxy.ts first, notFound() here as the backstop). The language is the one the resident used for the request.
 */
export const metadata: Metadata = {
  title: 'Your request | Su solicitud',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default function RequestStatusPage(props: PageProps<'/request/status'>) {
  if (!requestsV2Enabled()) notFound();
  return (
    <Suspense fallback={<Loading />}>
      <StatusContent searchParams={props.searchParams} />
    </Suspense>
  );
}

function Loading() {
  return (
    <main id="main" className={`w-full flex-1 ${BODY_TEXT}`}>
      <div className={`${PAGE_BOX} py-16`} role="status" aria-live="polite">
        <div className="h-8 w-2/3 max-w-md animate-pulse rounded bg-line" />
        <div className="mt-4 h-4 w-1/2 max-w-sm animate-pulse rounded bg-line" />
      </div>
    </main>
  );
}

async function StatusContent({ searchParams }: Pick<PageProps<'/request/status'>, 'searchParams'>) {
  const q = await searchParams;
  const token = typeof q.token === 'string' ? q.token.trim() : '';
  const lang = q.lang === 'es' ? 'es' : 'en';
  let view: Awaited<ReturnType<typeof loadStatus>>;
  try {
    view = await loadStatus(createAdminClient(), token, env.CRON_SECRET);
  } catch {
    view = 'error';
  }
  if (view === 'invalid' || view === 'error') {
    const msg = htmlPageText(lang, view);
    return (
      <>
        {lang === 'es' ? <TopNavEs /> : <TopNav />}
        <main id="main" className={`w-full flex-1 ${BODY_TEXT}`}>
          <div className={`${PAGE_BOX} py-16`}>
            <div className="max-w-2xl text-ink">
              <h1 className="text-4xl">{msg.title}</h1>
              <p className="mt-3 text-muted" role={view === 'error' ? 'alert' : undefined}>
                {msg.body}
              </p>
            </div>
          </div>
        </main>
        {lang === 'es' ? <FooterEs /> : <Footer />}
      </>
    );
  }
  return (
    <>
      {view.lang === 'es' ? <TopNavEs /> : <TopNav />}
      <RequestStatusBody view={view} />
      {view.lang === 'es' ? <FooterEs englishHref="/request" /> : <Footer />}
    </>
  );
}
