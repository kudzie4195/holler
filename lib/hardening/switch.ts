/**
 * Round 50: HOLLER_HARDENING_ENABLED, the anti-copy and anti-scrape switch. Three modes:
 * - off (empty or anything else): every surface is byte for byte what it was (tests/r50/off-snapshots.test.ts).
 * - "log": observe only. The page and check limits count as they would when on, but nobody is ever limited; a request that WOULD have
 *   been limited is added to a daily counter that the health email reports (lib/hardening/log-mode.ts). Nothing visible changes: no
 *   sample cap, no markers, no Terms clause.
 * - on ("1", "true", "on" or "yes", any case): everything is enforced:
 *   - public weekly city pages show the same small sample as the city page (PUBLIC_SAMPLE_CAP records per section; counts unchanged);
 *   - a per-address limit on the public record pages (/local, /for, /storms) in proxy.ts, and an hourly limit beside the per-minute one
 *     on the free check (/check, /es/check, /api/m/check), IPv6 by /64; signed-in members and verified search and AI-search crawlers
 *     (published IP lists, lib/hardening/crawlers.ts) are never limited;
 *   - the hidden provenance markers (only when HOLLER_PROVENANCE_SECRET is set) and the no-copying clause on /terms.
 *
 * Server only: read by proxy.ts, server components, server actions and route handlers, none imported by a client component, so it is
 * NOT in lib/build-switches.ts INLINED_SWITCHES. Prerendered pages follow a change at the next deployment.
 */
export const HARDENING_FLAG = 'HOLLER_HARDENING_ENABLED';

export type HardeningMode = 'off' | 'log' | 'on';

export function hardeningMode(value: string | undefined = process.env.HOLLER_HARDENING_ENABLED): HardeningMode {
  if (typeof value !== 'string') return 'off';
  const v = value.trim();
  if (/^(?:1|true|on|yes)$/i.test(v)) return 'on';
  if (/^log$/i.test(v)) return 'log';
  return 'off';
}

/** True only when the switch enforces ("1", "true", "on", "yes"). The log mode is not "enabled": it changes nothing anyone sees. */
export function hardeningEnabled(value: string | undefined = process.env.HOLLER_HARDENING_ENABLED): boolean {
  return hardeningMode(value) === 'on';
}

/** Records per section on a public weekly page with the switch on: the same sample the city page already shows (lib/seo/summarize.ts DEFAULT_ITEM_LIMIT). */
export const PUBLIC_SAMPLE_CAP = 8;

/** The records a public page lists: all of them with the switch off or on log (as before), the first PUBLIC_SAMPLE_CAP with it on. */
export function publicSample<T>(items: T[], on: boolean = hardeningEnabled()): T[] {
  return on ? items.slice(0, PUBLIC_SAMPLE_CAP) : items;
}
