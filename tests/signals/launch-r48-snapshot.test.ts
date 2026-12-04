import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ALL_ADAPTERS } from '@/lib/signals/registry';
import { missingEnvFor } from '@/lib/signals/run';
import { LABEL_PENDING_INTEGRATION, PROBATION_SOURCE_IDS, monitoredSourceIds } from '@/lib/signals/probation';
import { enabledDatasets, CITY_FEEDS, COUNTY_FEEDS } from '@/lib/signals/capabilities';
import { localSourcesNear } from '@/lib/check/coverage';
import { METROS } from '@/lib/geo/metros';

/**
 * Round 48: with every new switch off (the test env sets none of them), what the scan runs, what it registers as live, what the owner
 * monitor alerts on and what Holler claims as coverage is the same as on base (main e583f67). The fixture (__data__/r48-switch-off.json) was
 * written by this file on base, before any round 48 change (R48_WRITE_SNAPSHOT=1).
 *
 *   registered  every adapter id that is NOT on probation (live sources), with its switch name
 *   runnable    every adapter the scan would fetch with no env key set beyond the switches, with its probation flag (live rows vs samples)
 *   probation   the probation source ids (a NEW switched-off source is a probation id that is never runnable: listed apart)
 *   pending     the ids allowed to go without a SOURCE_DEFAULTS label (new probation ids listed apart)
 *   monitored   the sources the owner monitor may alert on
 *   datasets    the datasets counted as live local coverage (check, city page, coverage notice)
 *   feeds       the record types each city and county is said to have
 *   near        the local sources within 25 miles of each launch centre
 */
const FIXTURE = join(__dirname, '__data__', 'r48-switch-off.json');
/** Ids added by round 48, registered on probation and never fetched while their switch is off. */
export const R48_NEW_SWITCHED_OFF = [
  'socrata-nyc-facade-filings',
  'socrata-nyc-boiler-inspections',
  'socrata-nyc-elevator-defects',
  'socrata-nys-sla-pending',
  'arcgis-pgcounty-momentum-permits',
  'odata-arlingtonva-stop-work',
  'odata-arlingtonva-sales',
  'arcgis-dc-sales',
  'arcgis-dc-housing-violations',
  'socrata-chicago-contracts-ending',
  'socrata-nyc-contracts-ending',
  'upload-fairfax-permits',
];
export const R48_SWITCHES = [
  'HOLLER_NYC_DOB_SAFETY_ENABLED',
  'HOLLER_NYS_SLA_PENDING_ENABLED',
  'HOLLER_PG_MOMENTUM_ENABLED',
  'HOLLER_ARLINGTONVA_MORE_ENABLED',
  'HOLLER_DC_MORE_ENABLED',
  'HOLLER_CONTRACTS_ENDING_ENABLED',
  'HOLLER_FAIRFAX_UPLOAD_ENABLED',
];

function snapshot() {
  const isNew = (id: string) => R48_NEW_SWITCHED_OFF.includes(id);
  const registered = ALL_ADAPTERS.filter((a) => !a.probation).map((a) => `${a.id}${a.flag ? ` [${a.flag}]` : ''}`).sort();
  const runnable = ALL_ADAPTERS.filter((a) => (!a.enabled || a.enabled()) && (a.extraFlags ?? []).every((f) => f.on()))
    .map((a) => `${a.id}${a.probation ? ' (probation)' : ''}`)
    .sort();
  const probation = [...PROBATION_SOURCE_IDS].filter((id) => !isNew(id)).sort();
  const pending = [...new Set(LABEL_PENDING_INTEGRATION)].filter((id) => !isNew(id)).sort();
  const monitored = [...monitoredSourceIds(ALL_ADAPTERS, (a) => missingEnvFor(a as (typeof ALL_ADAPTERS)[number], {}))].sort();
  const datasets = enabledDatasets().map((d) => d.id).sort();
  const near = Object.fromEntries(
    METROS.filter((m) => ['new-york', 'chicago', 'philadelphia', 'washington-dc'].includes(m.id)).map((m) => [m.id, localSourcesNear(m.center.lat, m.center.lon).map((s) => s.id).sort()]),
  );
  return { registered, runnable, probation, pending, monitored, datasets, feeds: { city: CITY_FEEDS, county: COUNTY_FEEDS }, near };
}

describe('round 48: switches off is the same as base', () => {
  it('runs the same sources, keeps the same probation set and claims the same coverage', () => {
    for (const k of R48_SWITCHES) expect(process.env[k] ?? '').toBe('');
    const now = snapshot();
    if (process.env.R48_WRITE_SNAPSHOT === '1' || !existsSync(FIXTURE)) {
      writeFileSync(FIXTURE, `${JSON.stringify(now, null, 2)}\n`);
    }
    const base = JSON.parse(readFileSync(FIXTURE, 'utf8'));
    expect(now).toEqual(base);
  });
});
