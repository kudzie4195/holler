import Link from 'next/link';
import { COVERAGE_PATH, COVERAGE_PATH_ES } from '@/lib/coverage/switch';
import { t, type Lang } from '@/lib/i18n';

/**
 * Round 43: "See where Holler is live", the link to the coverage map. The caller renders it only while HOLLER_COVERAGE_MAP_ENABLED is
 * on (lib/coverage/switch.ts): under the /check answer for a ZIP Holler does not serve yet, and in a city page's "By trade" note.
 */
export function CoverageMapLink({ lang, inline = false }: { lang: Lang; inline?: boolean }) {
  const link = (
    <Link href={lang === 'es' ? COVERAGE_PATH_ES : COVERAGE_PATH} data-coverage-link="" className="inline-flex min-h-11 items-center font-medium text-ink underline underline-offset-4">
      {t(lang, 'covmap.link')}
    </Link>
  );
  return inline ? link : <p className="mt-4">{link}</p>;
}
