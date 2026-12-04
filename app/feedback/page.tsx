import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { connection } from 'next/server';
import { Suspense } from 'react';
import { FeedbackPageBody } from '@/components/feedback/feedback-page';
import { Footer } from '@/components/footer';
import { TopNav } from '@/components/top-nav';
import { t } from '@/lib/i18n';
import { feedbackPageData } from '@/lib/site-feedback/page-data';
import { FEEDBACK_PATH, FEEDBACK_PATH_ES, feedbackWidgetEnabled } from '@/lib/site-feedback/switch';
import { feedbackWords } from '@/lib/site-feedback/words';

const L = 'en' as const;

/**
 * Round 49: the feedback form without JavaScript (HOLLER_FEEDBACK_WIDGET; off, proxy.ts answers 404 before this runs and this is the
 * backstop). Not indexed: a form, not content. The Spanish twin is app/es/feedback/page.tsx.
 */
export function generateMetadata(): Metadata {
  if (!feedbackWidgetEnabled()) return { title: 'Not found', robots: { index: false, follow: false } };
  return {
    title: t(L, 'fb.page.title'),
    description: t(L, 'fb.page.desc'),
    alternates: { canonical: FEEDBACK_PATH, languages: { en: FEEDBACK_PATH, es: FEEDBACK_PATH_ES, 'x-default': FEEDBACK_PATH } },
    robots: { index: false, follow: true },
  };
}

export default function FeedbackPage(props: PageProps<'/feedback'>) {
  if (!feedbackWidgetEnabled()) notFound();
  return (
    <>
      <TopNav />
      <Suspense fallback={<main id="main" className="flex-1" />}>
        <Body sp={props.searchParams} />
      </Suspense>
      <Footer spanishHref={FEEDBACK_PATH_ES} />
    </>
  );
}

async function Body({ sp }: { sp: PageProps<'/feedback'>['searchParams'] }) {
  await connection();
  const q = await sp;
  const d = await feedbackPageData(FEEDBACK_PATH);
  return <FeedbackPageBody words={feedbackWords(L)} member={d.member} page={d.page} token={d.token} sent={q.sent === '1'} error={typeof q.error === 'string' ? q.error : null} />;
}
