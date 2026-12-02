import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { CoverageBody } from '@/components/coverage/coverage-page';
import { Footer } from '@/components/footer';
import { TopNav } from '@/components/top-nav';
import { loadCoverageView } from '@/lib/coverage/load';
import { COVERAGE_PATH, COVERAGE_PATH_ES, coverageMapEnabled } from '@/lib/coverage/switch';
import { t } from '@/lib/i18n';
import { socialMeta } from '@/lib/seo/social';

const L = 'en' as const;

/**
 * Round 43: the coverage map. Behind HOLLER_COVERAGE_MAP_ENABLED (lib/coverage/switch.ts): off, this page is a 404 and nothing links here.
 * The data is lib/coverage/load.ts (cached about an hour); the Spanish twin is app/es/coverage/page.tsx.
 */
export function generateMetadata(): Metadata {
  if (!coverageMapEnabled()) return { title: 'Not found', robots: { index: false, follow: false } };
  const title = t(L, 'covmap.meta.title');
  const description = t(L, 'covmap.meta.desc');
  return {
    title,
    description,
    alternates: { canonical: COVERAGE_PATH, languages: { en: COVERAGE_PATH, es: COVERAGE_PATH_ES, 'x-default': COVERAGE_PATH } },
    robots: { index: true, follow: true },
    ...socialMeta({ title: `${title} | Holler`, description, path: COVERAGE_PATH }),
  };
}

export default async function CoveragePage() {
  // Off, proxy.ts answers this path with the site's normal 404 before the page runs; this is the backstop.
  if (!coverageMapEnabled()) notFound();
  const view = await loadCoverageView(L);
  return (
    <>
      <TopNav />
      <CoverageBody view={view} lang={L} />
      <Footer spanishHref={COVERAGE_PATH_ES} />
    </>
  );
}
