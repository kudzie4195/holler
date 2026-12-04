import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { FooterEs } from '@/components/es/footer';
import { TopNavEs } from '@/components/es/top-nav';
import { BODY_TEXT, PAGE_BOX } from '@/components/grid';
import { RequestForm } from '@/components/request-form';
import { t } from '@/lib/i18n';
import { CONFIRM_DAYS, MAX_REPLIES_PER_REQUEST, OPEN_DAYS, PURGE_AFTER_DAYS } from '@/lib/requests/constants';
import { requestsEnabled } from '@/lib/requests/enabled';
import { requestTradeGroups } from '@/lib/requests/trades';
import { requestRoutingEnabled, requestsV2Enabled } from '@/lib/requests/v2-switch';
import { tradeComingSoon } from '@/lib/seo/signal-types';

const L = 'es' as const;

/**
 * /es/request (round 47, HOLLER_REQUESTS_V2): the Spanish twin of /request. Same form, same rules, same "who will see it" line, words from
 * lib/i18n/es-requests.ts. The request it sends carries lang 'es', so every email and page the resident gets after it is in Spanish.
 * Off: 404 (proxy.ts first, notFound() here as the backstop), not in the sitemap, no hreflang to it.
 */
export function generateMetadata(): Metadata {
  if (!requestsV2Enabled()) return { title: 'No encontrado', robots: { index: false, follow: false } };
  const title = t(L, 'req.page.title');
  const description = t(L, 'req.page.desc');
  return {
    title,
    description,
    alternates: { canonical: '/es/request', languages: { en: '/request', es: '/es/request', 'x-default': '/request' } },
    robots: { index: true, follow: true },
    openGraph: {
      type: 'website',
      siteName: 'Holler',
      locale: 'es_US',
      title: `${title} | Holler`,
      description,
      url: '/es/request',
      images: [{ url: '/og.png', width: 1200, height: 630, alt: title }],
    },
    twitter: { card: 'summary_large_image', title: `${title} | Holler`, description, images: ['/og.png'] },
  };
}

export default function RequestPageEs() {
  if (!requestsV2Enabled()) notFound();
  const groups = requestTradeGroups((x) => tradeComingSoon(x), L);
  const enabled = requestsEnabled();
  const preview = { routing: requestRoutingEnabled(), labels: Object.fromEntries(groups.flatMap((g) => g.options.map((o) => [o.id, o.label]))) };
  const steps = [
    t(L, 'req.page.step1', { days: CONFIRM_DAYS }),
    t(L, 'req.page.step2'),
    t(L, 'req.page.step3'),
    t(L, 'req.page.step4'),
    t(L, 'req.page.step5', { days: OPEN_DAYS }),
  ];
  return (
    <>
      <TopNavEs englishHref="/request" />
      <main id="main" className={`w-full flex-1 ${BODY_TEXT}`}>
        <div className="on-brand bg-brand">
          <div className={`${PAGE_BOX} pb-24 pt-6 md:pb-28 md:pt-10`}>
            <p className="eyebrow mb-3">{t(L, 'req.page.eyebrow')}</p>
            <h1 className="max-w-[22ch] text-5xl sm:text-6xl md:text-7xl">{t(L, 'req.page.h1')}</h1>
            <p className="mt-4 max-w-xl text-lg text-on-brand-muted">{t(L, 'req.page.intro')}</p>
          </div>
        </div>
        <div className={`${PAGE_BOX} pb-20`}>
          <div className="max-w-3xl">
            <section aria-labelledby="request-form-title" className="on-light relative -mt-16 rounded-card border border-line bg-surface p-5 shadow-lift md:-mt-20 md:p-7">
              <h2 id="request-form-title" className="h-plain text-2xl text-ink">
                {t(L, 'req.page.form_title')}
              </h2>
              <div className="mt-5">
                {enabled ? (
                  <RequestForm groups={groups} lang={L} preview={preview} prefill />
                ) : (
                  <p role="status" className="text-ink">
                    {t(L, 'req.page.paused')}
                  </p>
                )}
              </div>
            </section>

            <section aria-labelledby="request-next" className="mt-12">
              <h2 id="request-next" className="text-3xl text-ink md:text-4xl">
                {t(L, 'req.page.next_title')}
              </h2>
              <ol className="mt-6 flex list-none flex-col gap-5 text-ink [counter-reset:step] [&>li]:relative [&>li]:pl-12 [&>li]:[counter-increment:step] [&>li]:before:absolute [&>li]:before:left-0 [&>li]:before:top-0 [&>li]:before:inline-flex [&>li]:before:size-8 [&>li]:before:items-center [&>li]:before:justify-center [&>li]:before:rounded-full [&>li]:before:bg-brand [&>li]:before:font-mono [&>li]:before:text-sm [&>li]:before:text-signal [&>li]:before:content-[counter(step)]">
                {steps.map((s) => (
                  <li key={s}>{s}</li>
                ))}
              </ol>
              <p className="mt-5 text-ink">{t(L, 'req.page.status_note')}</p>
            </section>

            <section aria-labelledby="request-know" className="mt-12">
              <h2 id="request-know" className="text-3xl text-ink md:text-4xl">
                {t(L, 'req.page.know_title')}
              </h2>
              <div className="mt-6 flex flex-col border-t-2 border-ink text-ink [&>p]:border-b [&>p]:border-line [&>p]:py-4">
                <p>{t(L, 'req.page.know1', { n: MAX_REPLIES_PER_REQUEST })}</p>
                <p>{t(L, 'req.page.know2')}</p>
                <p>{t(L, 'req.page.know3')}</p>
                <p>
                  {t(L, 'req.page.know4a', { days: PURGE_AFTER_DAYS })}{' '}
                  <Link href="/privacy" hrefLang="en" className="font-medium text-brand-text underline decoration-1 underline-offset-4">
                    {t(L, 'req.page.know4_link')}
                  </Link>{' '}
                  {t(L, 'req.page.know4b')}
                </p>
                <p>{t(L, 'req.page.know5')}</p>
              </div>
            </section>
          </div>
        </div>
      </main>
      <FooterEs englishHref="/request" />
    </>
  );
}
