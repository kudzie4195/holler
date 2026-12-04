import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { CoverageBody } from '@/components/coverage/coverage-page';
import { FooterEs } from '@/components/es/footer';
import { TopNavEs } from '@/components/es/top-nav';
import { loadCoverageView } from '@/lib/coverage/load';
import { CoverageShowcase } from '@/components/showcase/showcase-blocks';
import { loadShowcaseData } from '@/lib/showcase/load';
import { sourcesShowcaseEnabled } from '@/lib/showcase/switch';
import { COVERAGE_PATH, COVERAGE_PATH_ES, coverageMapEnabled } from '@/lib/coverage/switch';
import { t } from '@/lib/i18n';

const L = 'es' as const;

/** Round 43: the Spanish twin of /coverage (app/coverage/page.tsx). Same switch, same data, words from lib/i18n/es-coverage.ts. */
export function generateMetadata(): Metadata {
  if (!coverageMapEnabled()) return { title: 'No encontrado', robots: { index: false, follow: false } };
  const title = t(L, 'covmap.meta.title');
  const description = t(L, 'covmap.meta.desc');
  return {
    title,
    description,
    alternates: { canonical: COVERAGE_PATH_ES, languages: { en: COVERAGE_PATH, es: COVERAGE_PATH_ES, 'x-default': COVERAGE_PATH } },
    robots: { index: true, follow: true },
    openGraph: {
      type: 'website',
      siteName: 'Holler',
      locale: 'es_US',
      title,
      description,
      url: COVERAGE_PATH_ES,
      images: [{ url: '/og.png', width: 1200, height: 630, alt: title }],
    },
    twitter: { card: 'summary_large_image', title, description, images: ['/og.png'] },
  };
}

export default async function CoveragePageEs() {
  // Off, proxy.ts answers this path with the site's normal 404 before the page runs; this is the backstop.
  if (!coverageMapEnabled()) notFound();
  const view = await loadCoverageView(L);
  const showcase = sourcesShowcaseEnabled() ? await loadShowcaseData() : null;
  return (
    <>
      <TopNavEs englishHref={COVERAGE_PATH} />
      {/* Round 49: "What Holler reads here" per launch market, only with HOLLER_SOURCES_SHOWCASE on (off: no prop, the page as it was). */}
      <CoverageBody view={view} lang={L} {...(showcase ? { after: <CoverageShowcase lang={L} data={showcase} /> } : {})} />
      <FooterEs englishHref={COVERAGE_PATH} />
    </>
  );
}
