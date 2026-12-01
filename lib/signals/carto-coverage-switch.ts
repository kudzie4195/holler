/**
 * Round 41: the switch that counts the live Philadelphia Carto feeds (carto-phl-permits, carto-phl-violations) as local coverage, the way
 * every live Socrata and ArcGIS feed already counts: lib/signals/capabilities.ts enabledDatasets, so CITY_FEEDS (city pages), the area
 * check's "does Holler serve this ZIP" (lib/check/coverage.ts), the coverage notice and the empty-feed preview. Off unless "1", "true", "on"
 * or "yes" (any case); off, Philadelphia counts for nothing there, exactly as before.
 *
 * No imports. capabilities.ts is a shared module (CITY_FEEDS is built when it loads), so the default reads
 * `process.env.HOLLER_CARTO_COVERAGE_ENABLED` as a plain member expression and next.config.ts inlines it (lib/build-switches.ts
 * INLINED_SWITCHES): any bundle that reaches it, server or browser, holds the same build value (the round 34 rule). Outside Next it is the
 * real variable. A change takes effect with the next deployment.
 */
export const CARTO_COVERAGE_FLAG = 'HOLLER_CARTO_COVERAGE_ENABLED';

export function cartoCoverageEnabled(value: string | undefined = typeof process !== 'undefined' ? process.env.HOLLER_CARTO_COVERAGE_ENABLED : undefined): boolean {
  return typeof value === 'string' && /^(?:1|true|on|yes)$/i.test(value.trim());
}
