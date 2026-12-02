/**
 * Round 43: HOLLER_COVERAGE_MAP_ENABLED, the coverage map's switch. Off unless "1", "true", "on" or "yes" (any case). Off: /coverage and
 * /es/coverage answer 404, the sitemap does not list them, and no page links to them (the footers, the /check answer for a ZIP Holler does
 * not serve yet, the city page's trade note), so every other page is what it was.
 *
 * Server only: every reader is a server component or a server module (the footers, the /check pages, the city page, the sitemap), and
 * none of them is imported by a client component, so it is NOT in lib/build-switches.ts INLINED_SWITCHES. The pages that read it are
 * prerendered, so a change takes effect with the next deployment, like every variable on Vercel.
 */
export const COVERAGE_MAP_FLAG = 'HOLLER_COVERAGE_MAP_ENABLED';

export function coverageMapEnabled(value: string | undefined = process.env.HOLLER_COVERAGE_MAP_ENABLED): boolean {
  return typeof value === 'string' && /^(?:1|true|on|yes)$/i.test(value.trim());
}

/** The two pages. */
export const COVERAGE_PATH = '/coverage';
export const COVERAGE_PATH_ES = '/es/coverage';
