/**
 * Round 49: HOLLER_SOURCES_SHOWCASE, the "What Holler reads here" lists. Off unless "1", "true", "on" or "yes" (any case). Off: /coverage,
 * the city pages and /check are byte for byte what they were (tests/r49/off-snapshots.test.ts) and nothing reads the source states for it.
 *
 * Server only: every reader is a server component (the coverage pages, the city page, the /check pages), none imported by a client
 * component, so it is NOT in lib/build-switches.ts INLINED_SWITCHES. The city and coverage pages are prerendered, so a change takes effect
 * with the next deployment.
 */
export const SOURCES_SHOWCASE_FLAG = 'HOLLER_SOURCES_SHOWCASE';

export function sourcesShowcaseEnabled(value: string | undefined = process.env.HOLLER_SOURCES_SHOWCASE): boolean {
  return typeof value === 'string' && /^(?:1|true|on|yes)$/i.test(value.trim());
}
