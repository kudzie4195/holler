import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ButtonLink } from '@/components/button';
import { FooterEs } from '@/components/es/footer';
import { TopNavEs } from '@/components/es/top-nav';
import { BODY_TEXT, PAGE_BOX } from '@/components/grid';
import { PageHeader } from '@/components/page-header';
import { t } from '@/lib/i18n';
import { CONFIRM_DAYS } from '@/lib/requests/constants';
import { requestsV2Enabled } from '@/lib/requests/v2-switch';

const L = 'es' as const;

/** /es/request/sent (round 47, HOLLER_REQUESTS_V2): the Spanish twin of /request/sent. Says nothing about the address used. Off: 404. */
export function generateMetadata(): Metadata {
  return { title: t(L, 'req.sent.title'), robots: { index: false, follow: true }, alternates: { canonical: '/es/request/sent' } };
}

export default function RequestSentPageEs() {
  if (!requestsV2Enabled()) notFound();
  return (
    <>
      <TopNavEs englishHref="/request/sent" />
      <main id="main" className={`w-full flex-1 ${BODY_TEXT}`}>
        <PageHeader
          width="narrow"
          size="sm"
          eyebrow={t(L, 'req.sent.eyebrow')}
          title={t(L, 'req.sent.h1')}
          lead={
            <div className="flex flex-col gap-3" role="status">
              <p>{t(L, 'req.sent.p1')}</p>
              <p>{t(L, 'req.sent.p2', { days: CONFIRM_DAYS })}</p>
            </div>
          }
        />
        <div className={`${PAGE_BOX} pb-20 pt-10`}>
          <div className="max-w-2xl">
            <div className="flex flex-col gap-3 text-ink">
              <p>{t(L, 'req.sent.p3')}</p>
              <p>{t(L, 'req.sent.p4')}</p>
            </div>
            <div className="mt-8">
              <ButtonLink href="/es/request" variant="secondary">
                {t(L, 'req.sent.back')}
              </ButtonLink>
            </div>
          </div>
        </div>
      </main>
      <FooterEs englishHref="/request/sent" />
    </>
  );
}
