/**
 * Round 46: feeds whose upstream is gone or cannot carry a dated record, and feeds that are quiet for a reason already recorded. Pure data
 * plus one server-only switch reader; no other imports, so the scan (run.ts), the health route and the health email can all read it.
 *
 * HOLLER_RETIRED_FEEDS_ENABLED (OFF unless "1", "true", "on" or "yes", any case; server only, read at call time):
 *   on   a RETIRED source is skipped by the scan like an unconfigured one (missingEnvFor names RETIRED_ENV_KEY), so it makes no request and
 *        no error line; the daily health email lists it under "Not configured (skipped on purpose)" with its reason. A KNOWN_QUIET source
 *        keeps running, but its "no new rows for 3 days" line moves from "Needs attention" to "Watch" with the recorded reason, and the
 *        "running but never returned a row" line names it apart, with the reason.
 *   off  everything is exactly what it was: every source here is fetched and reported as before.
 *
 * Every source here is ON PROBATION (samples only): retiring one changes nothing a member, a page, an email or a count can see. Its config
 * and probation flag stay, so PROBATION_SOURCE_IDS still keeps its rows away from members, and un-retiring is one line here. Each entry says
 * what was seen, when, and what would bring it back. No source is retired on a guess: every reason below is a repeated run result.
 */

export const RETIRED_FEEDS_FLAG = 'HOLLER_RETIRED_FEEDS_ENABLED';

/** The missingEnvFor entry of a retired source (shown wherever a skipped source's missing keys are shown). */
export const RETIRED_ENV_KEY = 'retired upstream (lib/signals/retired-sources.ts)';

export interface SourceReason {
  /** One plain sentence: what the runs showed. Printed in the owner email. */
  reason: string;
  /** The day the reason was read from the runs (YYYY-MM-DD). */
  checkedOn: string;
  /** What would bring it back (owner step). Not printed in the email; for LAUNCH.md and the report. */
  revive: string;
}

export const RETIRED_SOURCES: Readonly<Record<string, SourceReason>> = {
  'arcgis-houston-311': {
    // Review P2-3: the reason text of a failed field read only exists since round 37 (2026-11-30), so the earlier failures carry none.
    reason: 'failed on all 93 runs (2026-11-23 to 2026-12-04); the 32 since Nov 30 returned ArcGIS 404',
    checkedOn: '2026-12-04',
    revive: 'probe .../311/D365_SR311_PROD/MapServer?f=json; if layer 1 (SR311_OPEN) or 2 (SR311_CLOSED) answers, point HOUSTON_311 at it in coverage-datasets.ts and remove this entry',
  },
  'arcgis-phoenix-permits': {
    reason: 'every run since the 2026-11-30 19:00 UTC deploy that read the layer found its newest record is 2022-06-29 (2 runs got HTTP 503): the permit points stopped in 2022',
    checkedOn: '2026-12-04',
    revive: 'find a current City of Phoenix permit layer on mapportal.phoenix.gov or phoenixopendata.com and replace PHOENIX_PERMITS',
  },
  'arcgis-phoenix-violations': {
    reason: 'the new NSD layer has no date column at all (CSM_CASENO, CSM_ADDRESS, CSM_STATUS, ESRI_OID, NOTES, PRC_COUN_DIST, TOTAL_INSP), so no run can tell a new case from an old one',
    checkedOn: '2026-12-04',
    revive: 'a dated copy of the cases (the phoenixopendata.com "Property Maintenance Data" CSV is not an API); or an ESRI_OID high-water mark stored between runs (not built)',
  },
  'arcgis-phoenix-liquor-business': {
    reason: 'the layer has no date column (LICENSE_SERIES, LICENSE_STATUS, LICENSE_TYPE, STATE_LICENSE, ACCOUNT_ID, BUSINESS_ADDRESS, BUSINESS_NAME, OBJECTID ...), so no run can tell a new licence from an old one',
    checkedOn: '2026-12-04',
    revive: 'a dated licence list (Arizona DLLC publishes one statewide); or an OBJECTID high-water mark stored between runs (not built; a layer reload would renumber every row)',
  },
  'carto-phl-sales': {
    reason: 'rtt_summary has no deed recorded after 2026-08-11 (every run since 2026-11-23); no other transfer table on phl.carto.com is named in the repo notes',
    checkedOn: '2026-12-04',
    revive: "run select max(display_date), max(recording_date) from rtt_summary on phl.carto.com; if display_date is current, set cartoDateExpr and recording_date to r.display_date in sales-datasets.ts and remove this entry",
  },
};

/** Sources that keep running and are quiet for a recorded reason. The reason replaces the generic "check the source" line. */
export const KNOWN_QUIET_SOURCES: Readonly<Record<string, SourceReason>> = {
  'socrata-montgomery-violations': {
    reason: 'every violation in the 30 day window already has a corrected date (76 of 76 on 2026-12-04); only uncorrected ones are kept',
    checkedOn: '2026-12-04',
    revive: 'nothing: a run that stores a sample means the county now publishes uncorrected violations',
  },
  'arcgis-miamidade-business': {
    reason: 'the layer answers and its newest record is 2026-10-01: the county has not added a business since',
    checkedOn: '2026-12-04',
    revive: 'nothing: the next record the county adds is read',
  },
  'html-houston-permits': {
    reason: 'no request is sent until the owner records the report terms (houston-permits-config.ts HOUSTON_ACCESS)',
    checkedOn: '2026-12-04',
    revive: 'record robotsUrl, termsUrl and checkedOn and set termsChecked',
  },
};

export function retiredFeedsEnabled(value: string | undefined = process.env.HOLLER_RETIRED_FEEDS_ENABLED): boolean {
  return typeof value === 'string' && /^(?:1|true|on|yes)$/i.test(value.trim());
}

/** The retired reason of a source while the switch is on, else null. */
export function retiredReason(id: string, on: boolean): string | null {
  return on ? (RETIRED_SOURCES[id]?.reason ?? null) : null;
}

/** The known-quiet reason of a source while the switch is on, else null. */
export function knownQuietReason(id: string, on: boolean): string | null {
  return on ? (KNOWN_QUIET_SOURCES[id]?.reason ?? null) : null;
}
