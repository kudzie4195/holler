import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ALL_ADAPTERS } from '@/lib/signals/registry';
import { missingEnvFor } from '@/lib/signals/run';
import { PROBATION_SOURCE_IDS } from '@/lib/signals/probation';
import { enabledDatasets, CITY_FEEDS, COUNTY_FEEDS } from '@/lib/signals/capabilities';
import { localSourcesNear } from '@/lib/check/coverage';
import { METROS } from '@/lib/geo/metros';
import { R48_NEW_SWITCHED_OFF } from './r48-ids';

/**
 * Round 45: with every new switch off (HOLLER_NYC_HEAT_LIVE, HOLLER_DC_311_LIVE, HOLLER_ARLINGTONVA_PERMITS_ENABLED; the test env sets
 * none of them), what the scan runs and what Holler claims as coverage is the same as on base (main 59beb35). The fixture
 * (__data__/r45-switch-off.json) was written by this file on base, before any round 45 change (R45_WRITE_SNAPSHOT=1).
 *
 *   runnable   every adapter the scan would fetch with no env key set beyond the switches, with its probation flag (live rows vs samples)
 *   probation  the probation source ids among them (a NEW switched-off source is a probation id that is never runnable: listed apart)
 *   datasets   the datasets counted as live local coverage (check, city page, coverage notice)
 *   feeds      the record types each city and county is said to have
 *   near       the local sources within 25 miles of each launch centre
 */
const FIXTURE = join(__dirname, '__data__', 'r45-switch-off.json');
/** Ids added by round 45, registered but never fetched while their switch is off. */
const NEW_SWITCHED_OFF = ['socrata-nyc-hpd-heat', 'odata-arlingtonva-permits'];
/** Round 48 adds more switched-off probation ids (tests/signals/launch-r48-snapshot.test.ts pins them against its own base). */
const LATER_SWITCHED_OFF: readonly string[] = R48_NEW_SWITCHED_OFF;

function snapshot() {
  const runnable = ALL_ADAPTERS.filter((a) => (!a.enabled || a.enabled()) && (a.extraFlags ?? []).every((f) => f.on()))
    .map((a) => `${a.id}${a.probation ? ' (probation)' : ''}`)
    .sort();
  const probation = [...PROBATION_SOURCE_IDS].filter((id) => !NEW_SWITCHED_OFF.includes(id) && !LATER_SWITCHED_OFF.includes(id)).sort();
  const datasets = enabledDatasets().map((d) => d.id).sort();
  const near = Object.fromEntries(
    METROS.filter((m) => ['new-york', 'chicago', 'philadelphia', 'washington-dc'].includes(m.id)).map((m) => [m.id, localSourcesNear(m.center.lat, m.center.lon).map((s) => s.id).sort()]),
  );
  return { runnable, probation, datasets, feeds: { city: CITY_FEEDS, county: COUNTY_FEEDS }, near };
}

describe('round 45: switches off is the same as base', () => {
  it('runs the same sources, keeps the same probation set and claims the same coverage', () => {
    for (const k of ['HOLLER_NYC_HEAT_LIVE', 'HOLLER_DC_311_LIVE', 'HOLLER_ARLINGTONVA_PERMITS_ENABLED']) expect(process.env[k] ?? '').toBe('');
    const now = snapshot();
    if (process.env.R45_WRITE_SNAPSHOT === '1' || !existsSync(FIXTURE)) {
      writeFileSync(FIXTURE, `${JSON.stringify(now, null, 2)}\n`);
    }
    const base = JSON.parse(readFileSync(FIXTURE, 'utf8'));
    expect(now).toEqual(base);
  });

  it('the new sources are registered, on probation and never fetched while their switch is off', () => {
    for (const id of NEW_SWITCHED_OFF) {
      const a = ALL_ADAPTERS.find((x) => x.id === id);
      expect(a, id).toBeDefined();
      expect(a!.probation, id).toBe(true);
      expect(a!.enabled?.(), id).toBe(false);
      expect(missingEnvFor(a!, {}).length, id).toBeGreaterThan(0);
    }
  });
});
