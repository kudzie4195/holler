/**
 * Round 45 launch-data switches that decide a source's probation flag. Each is OFF unless "1", "true", "on" or "yes" (any case).
 *
 *   HOLLER_NYC_HEAT_LIVE   NYC HPD heat and hot water orders as a LIVE source (socrata-nyc-hpd-heat): HVAC and plumbing only, one heads-up per
 *                          building per heating season (lead-rules.ts nyc-hpd-per-building). Off: registered on probation, never fetched.
 *   HOLLER_DC_311_LIVE     DC 311 (arcgis-dc-311) leaves probation: its rows are stored in holler_signals and labelled by the 311 rules (city
 *                          work stays background, lead-rules.ts dc-311-city-work). Off: probation, as before.
 *
 * Both decide a dataset's `probation` flag and a SOURCE_DEFAULTS entry, which every reader takes from the configs when they load. Those
 * modules also load in the browser (lib/signals/capabilities.ts CITY_FEEDS, lib/signals/lead-rules.ts from the feed card), so both names are
 * INLINED at build (lib/build-switches.ts INLINED_SWITCHES and OTHER_SWITCHES) and read here as plain `process.env.NAME`, the only form Next
 * replaces: the server and the browser hold the same value, and a change takes effect with the next deployment. No imports (lead-rules.ts
 * stays pure). HOLLER_ARLINGTONVA_PERMITS_ENABLED is a server-only call-time switch and lives with its adapter (odata-arlingtonva.ts).
 */

export const NYC_HEAT_LIVE_FLAG = 'HOLLER_NYC_HEAT_LIVE';
export const DC_311_LIVE_FLAG = 'HOLLER_DC_311_LIVE';

const on = (v: string | undefined) => typeof v === 'string' && /^(?:1|true|on|yes)$/i.test(v.trim());

export function nycHeatLive(value: string | undefined = process.env.HOLLER_NYC_HEAT_LIVE): boolean {
  return on(value);
}

export function dc311Live(value: string | undefined = process.env.HOLLER_DC_311_LIVE): boolean {
  return on(value);
}
