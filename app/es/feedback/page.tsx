import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { connection } from 'next/server';
import { Suspense } from 'react';
import { FeedbackPageBody } from '@/components/feedback/feedback-page';
import { FooterEs } from '@/components/es/footer';
import { TopNavEs } from '@/components/es/top-nav';
import { t } from '@/lib/i18n';
import { feedbackPageData } from '@/lib/site-feedback/page-data';
import { FEEDBACK_PATH, FEEDBACK_PATH_ES, feedbackWidgetEnabled } from '@/lib/site-feedback/switch';
import { feedbackWords } from '@/lib/site-feedback/words';

const L = 'es' as const;

/** Round 49: the Spanish twin of /feedback (app/feedback/page.tsx). Same switch, same form, words from lib/i18n/es-showcase.ts. */
export function generateMetadata(): Metadata {
  if (!feedbackWidgetEnabled()) return { title: 'No encontrado', robots: { index: false, follow: false } };
  return {
    title: t(L, 'fb.page.title'),
    description: t(L, 'fb.page.desc'),
    alternates: { canonical: FEEDBACK_PATH_ES, languages: { en: FEEDBACK_PATH, es: FEEDBACK_PATH_ES, 'x-default': FEEDBACK_PATH } },
    robots: { index: false, follow: true },
  };
}

export default function FeedbackPageEs(props: PageProps<'/es/feedback'>) {
  if (!feedbackWidgetEnabled()) notFound();
  return (
    <>
      <TopNavEs englishHref={FEEDBACK_PATH} />
      <Suspense fallback={<main id="main" className="flex-1" />}>
        <Body sp={props.searchParams} />
      </Suspense>
      <FooterEs englishHref={FEEDBACK_PATH} />
    </>
  );
}

async function Body({ sp }: { sp: PageProps<'/es/feedback'>['searchParams'] }) {
  await connection();
  const q = await sp;
  const d = await feedbackPageData(FEEDBACK_PATH_ES);
  return <FeedbackPageBody words={feedbackWords(L)} member={d.member} page={d.page} token={d.token} sent={q.sent === '1'} error={typeof q.error === 'string' ? q.error : null} />;
}
