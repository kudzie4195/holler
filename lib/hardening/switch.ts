/**
 * Round 50: HOLLER_HARDENING_ENABLED, the anti-copy and anti-scrape switch. Off unless "1", "true", "on" or "yes" (any case).
 * Off, every surface is byte for byte what it was (tests/r50/off-snapshots.test.ts). On:
 * - public weekly city pages show the same small sample as the city page (PUBLIC_SAMPLE_CAP records per section; counts unchanged);
 * - a light per-IP limit on the public data pages (/local, /for, /storms) in proxy.ts, and an hourly limit beside the per-minute one on
 *   the free check (/check, /es/check, /api/m/check), both keyed with IPv6 by /64; verified Googlebot and Bingbot are never limited;
 * - a hidden provenance marker (data attributes only) on the public summary pages and their records;
 * - the no-copying clause on /terms, in English and Spanish.
 *
 * Server only: read by proxy.ts, server components and route handlers, none imported by a client component, so it is NOT in
 * lib/build-switches.ts INLINED_SWITCHES. Prerendered pages follow a change at the next deployment.
 */
export const HARDENING_FLAG = 'HOLLER_HARDENING_ENABLED';

export function hardeningEnabled(value: string | undefined = process.env.HOLLER_HARDENING_ENABLED): boolean {
  return typeof value === 'string' && /^(?:1|true|on|yes)$/i.test(value.trim());
}

/** Records per section on a public weekly page with the switch on: the same sample the city page already shows (lib/seo/summarize.ts DEFAULT_ITEM_LIMIT). */
export const PUBLIC_SAMPLE_CAP = 8;

/** The records a public page lists: all of them with the switch off (as before), the first PUBLIC_SAMPLE_CAP with it on. */
export function publicSample<T>(items: T[], on: boolean = hardeningEnabled()): T[] {
  return on ? items.slice(0, PUBLIC_SAMPLE_CAP) : items;
}
