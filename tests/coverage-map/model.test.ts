// Round 43: the coverage map's data. Probation feeds never count, a feed must be storing records, the Carto coverage switch decides
// Philadelphia, "coming next" is only the 10 metros with no live feed, bids follow their own switch, and every place agrees with /check.
// The feed catalogue, the metros, the ZIP table and the cell table are real; the source states are assumed values.
import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
import { buildCoverage, storing, type CoverageInputs, type FeedInput } from '@/lib/coverage/model';
import { coverageInputs, coverageView } from '@/lib/coverage/view';
import { projectUs } from '@/lib/coverage/projection';
import { METROS } from '@/lib/geo/metros';
import { isServedZip } from '@/lib/check/coverage';
import { lookupZip } from '@/lib/geo';
import { ALL_ADAPTERS } from '@/lib/signals/registry';
import { CARTO_DATASETS } from '@/lib/signals/adapters/carto-datasets';

afterEach(() => {
  vi.unstubAllEnvs();
});

const NOW = Date.parse('2026-12-02T12:00:00.000Z');
const OK = { state: 'healthy', lastRecordAt: '2026-12-01T05:00:00.000Z' };
/** Every id storing records, except the ones given. */
function statesFor(inputs: CoverageInputs, over: Record<string, { state: string; lastRecordAt: string | null } | undefined> = {}) {
  const s: Record<string, { state: string; lastRecordAt: string | null } | undefined> = {};
  for (const f of [...inputs.feeds, ...inputs.bids]) s[f.id] = OK;
  return { ...s, ...over };
}
const feed = (id: string, city: string, state: string, lat: number, lon: number, kind: FeedInput['kind'] = 'permit'): FeedInput => ({ id, city, state, kind, lat, lon });

describe('projection (d3.geoAlbersUsa().scale(1300).translate([487.5, 305]))', () => {
  it('matches the points d3 gives (the design snapshot was drawn with d3)', () => {
    expect(projectUs(40.7143, -74.006)).toEqual([869.7, 215.7]);
    expect(projectUs(34.0522, -118.2437)).toEqual([86.8, 363.1]);
    expect(projectUs(25.7743, -80.1937)).toEqual([822.7, 572.3]);
    expect(projectUs(47.6062, -122.3321)).toEqual([97.6, 46.3]);
  });
  it('puts Alaska and Hawaii in their insets and refuses non-numbers', () => {
    const ak = projectUs(61.2, -149.9)!;
    const hi = projectUs(21.3, -157.86)!;
    expect(ak[0]).toBeLessThan(250);
    expect(ak[1]).toBeGreaterThan(450);
    expect(hi[0]).toBeGreaterThan(200);
    expect(hi[0]).toBeLessThan(350);
    expect(hi[1]).toBeGreaterThan(500);
    expect(projectUs(NaN, 1)).toBeNull();
  });
});

describe('what counts as a live feed', () => {
  it('a probation feed never counts: no place lists one, with the states known or unknown', () => {
    const probation = new Set(ALL_ADAPTERS.filter((a) => a.probation).map((a) => a.id));
    expect(probation.size).toBeGreaterThan(5);
    const inputs = coverageInputs(null, NOW);
    for (const f of inputs.feeds) expect(probation.has(f.id), f.id).toBe(false);
    for (const states of [null, statesFor(inputs)]) {
      const m = buildCoverage({ ...inputs, bidsOn: true, states });
      for (const p of m.places) for (const f of p.feeds) expect(probation.has(f.id), f.id).toBe(false);
    }
    // Even a probation feed handed in by mistake is dropped on the bid side, where the flag travels with the row.
    const m = buildCoverage({ now: NOW, feeds: [], bids: [{ ...feed('bids-pw-x', 'Chicago', 'IL', 41.85, -87.65, 'bid'), probation: true }], bidsOn: true, states: { 'bids-pw-x': OK } });
    expect(m.totals.bids).toBe(0);
  });
  it('a switched-on feed that has never stored a record, is "not set up" or has no state at all is left out', () => {
    const feeds = [
      feed('a', 'Austin', 'TX', 30.27, -97.74),
      feed('b', 'Austin', 'TX', 30.27, -97.74, 'inspection'),
      feed('c', 'Austin', 'TX', 30.27, -97.74, '311'),
      feed('d', 'Austin', 'TX', 30.27, -97.74, 'violation'),
    ];
    const m = buildCoverage({
      now: NOW,
      feeds,
      bids: [],
      bidsOn: false,
      states: { a: OK, b: { state: 'delayed', lastRecordAt: null }, c: { state: 'not_set_up', lastRecordAt: '2026-11-01T00:00:00Z' } },
    });
    expect(m.places.filter((p) => p.type === 'live').flatMap((p) => p.feeds.map((f) => f.id))).toEqual(['a']);
    expect(storing('a', null, NOW)).toBe(true);
  });
  it('with the states unknown, every switched-on feed is listed and the model says so', () => {
    const inputs = coverageInputs(null, NOW);
    const m = buildCoverage(inputs);
    expect(m.statusKnown).toBe(false);
    expect(m.totals.feeds).toBe(inputs.feeds.length);
  });
  it('a feed that is behind stays listed, marked behind', () => {
    const m = buildCoverage({ now: NOW, feeds: [feed('a', 'Seattle', 'WA', 47.6, -122.33)], bids: [], bidsOn: false, states: { a: { state: 'degraded', lastRecordAt: '2026-11-20T00:00:00Z' } } });
    expect(m.places[0].feeds[0]).toMatchObject({ id: 'a', behind: true });
  });
  it('the real Austin food inspections (never stored a record on 2026-12-02) leave Austin with its other feeds', () => {
    const inputs = coverageInputs(null, NOW);
    const m = buildCoverage({ ...inputs, states: statesFor(inputs, { 'socrata-austin-inspections': { state: 'delayed', lastRecordAt: null } }) });
    const austin = m.places.find((p) => p.key === 'place-austin-tx')!;
    expect(austin.type).toBe('live');
    expect(austin.kinds).not.toContain('inspection');
    expect(austin.feeds.map((f) => f.id)).not.toContain('socrata-austin-inspections');
  });
});

describe('HOLLER_CARTO_COVERAGE_ENABLED (round 41) decides Philadelphia, as on /check', () => {
  async function fresh() {
    vi.resetModules();
    const view = await import('@/lib/coverage/view');
    const model = await import('@/lib/coverage/model');
    const inputs = view.coverageInputs(null, NOW);
    return { inputs, m: model.buildCoverage(inputs) };
  }
  it('off: no Carto feed is read, and Philadelphia is coming next', async () => {
    const { inputs, m } = await fresh();
    expect(inputs.feeds.some((f) => f.id.startsWith('carto-'))).toBe(false);
    expect(m.places.find((p) => p.key === 'metro-philadelphia')?.type).toBe('soon');
    expect(m.liveStates).not.toContain('PA');
  });
  it('on: the live Carto feeds count (never the probation ones) and Philadelphia is live', async () => {
    vi.stubEnv('HOLLER_CARTO_COVERAGE_ENABLED', '1');
    const { inputs, m } = await fresh();
    const carto = inputs.feeds.filter((f) => f.id.startsWith('carto-')).map((f) => f.id).sort();
    expect(carto).toEqual(CARTO_DATASETS.filter((d) => !d.probation).map((d) => d.id).sort());
    expect(carto).not.toContain('carto-phl-311');
    const phl = m.places.find((p) => p.key === 'metro-philadelphia')!;
    expect(phl.type).toBe('live');
    expect(phl.kinds).toEqual(['permit', 'violation']);
    expect(m.liveStates).toContain('PA');
    // The Philadelphia "Check ZIP" button then lands on a served ZIP, as the live pin says.
    const cov = await import('@/lib/check/coverage');
    expect(cov.isServedZip(lookupZip('19146')!)).toBe(true);
  });
});

describe('places, coming next and bids', () => {
  const inputs = coverageInputs(null, NOW);
  const m = buildCoverage({ ...inputs, states: statesFor(inputs) });
  it('a feed inside a metro belongs to the metro: Cobb and DeKalb join Atlanta, Montgomery County joins Washington', () => {
    const atl = m.places.find((p) => p.key === 'metro-atlanta')!;
    expect(new Set(atl.feeds.map((f) => f.area))).toEqual(new Set(['Atlanta', 'Cobb County', 'DeKalb County']));
    const dc = m.places.find((p) => p.key === 'metro-washington-dc')!;
    expect(dc.feeds.map((f) => f.area)).toContain('Montgomery County');
    expect(dc.states).toEqual(['DC', 'MD']);
  });
  it('"coming next" is exactly the metros with no live local feed, and a live place is never coming next', () => {
    const soon = m.places.filter((p) => p.type === 'soon').map((p) => p.metro).sort();
    const liveMetros = new Set(m.places.filter((p) => p.type === 'live').map((p) => p.metro));
    expect(soon).toEqual(METROS.map((x) => x.id).filter((id) => !liveMetros.has(id)).sort());
    expect(soon.length).toBeGreaterThan(0);
    for (const p of m.places.filter((x) => x.type === 'soon')) expect(p.localFeeds).toBe(0);
  });
  it('counts are sums of the places, no typed numbers', () => {
    const live = m.places.filter((p) => p.type === 'live');
    expect(m.totals.live).toBe(live.length);
    expect(m.totals.feeds).toBe(live.reduce((s, p) => s + p.localFeeds, 0));
    expect(m.totals.feeds).toBe(inputs.feeds.length);
  });
  it('bids: none while the bid switch is off or the states are unknown; on, they join their place and are never local coverage', () => {
    expect(m.totals.bids).toBe(0);
    expect(buildCoverage({ ...inputs, bidsOn: true, states: null }).totals.bids).toBe(0);
    const on = buildCoverage({ ...inputs, bidsOn: true, states: statesFor(inputs, { 'bids-tucker': { state: 'delayed', lastRecordAt: null } }) });
    expect(on.totals.bids).toBeGreaterThan(0);
    expect(on.totals.feeds).toBe(m.totals.feeds);
    expect(on.places.flatMap((p) => p.feeds.map((f) => f.id))).not.toContain('bids-tucker');
    const la = on.places.find((p) => p.key === 'metro-los-angeles')!;
    expect(la.kinds).toContain('bid');
    // A bid feed far from any live feed is its own place, "bids only", never live.
    const alone = buildCoverage({ now: NOW, feeds: [], bids: [feed('bids-z', 'Boise', 'ID', 43.6, -116.2, 'bid')], bidsOn: true, states: { 'bids-z': OK } });
    expect(alone.places.find((p) => p.key === 'place-boise-id')?.type).toBe('bids');
    expect(alone.totals.live).toBe(0);
  });
  it('every place agrees with /check: a live place links a ZIP /check serves, a coming-next place one it does not', () => {
    const v = coverageView(m, 'en', '2026-12-02T12:00:00.000Z');
    let linked = 0;
    for (const p of v.places) {
      const zip = /[?&]zip=(\d{5})/.exec(p.checkHref)?.[1];
      if (!zip) continue;
      linked++;
      expect(isServedZip(lookupZip(zip)!), p.title).toBe(p.type === 'live');
    }
    expect(linked).toBeGreaterThan(15);
  });
  it('every pin is on the map', () => {
    for (const p of m.places) {
      expect(p.x, p.key).toBeGreaterThan(0);
      expect(p.x, p.key).toBeLessThan(975);
      expect(p.y, p.key).toBeGreaterThan(0);
      expect(p.y, p.key).toBeLessThan(610);
    }
  });
});

describe('pins on the map', async () => {
  const { pinSize, spreadPins } = await import('@/components/coverage/coverage-explorer');
  it('a live pin grows with its feeds, within limits', () => {
    expect(pinSize({ type: 'live', localFeeds: 1 })).toBeLessThan(pinSize({ type: 'live', localFeeds: 6 }));
    expect(pinSize({ type: 'live', localFeeds: 99 })).toBe(30);
    expect(pinSize({ type: 'soon', localFeeds: 0 })).toBe(18);
  });
  it('two places on top of each other (San Francisco and Oakland) are drawn apart; far places do not move', () => {
    const out = spreadPins([
      { key: 'sf', x: 34.8, y: 261.4 },
      { key: 'oak', x: 37.6, y: 261.5 },
      { key: 'chi', x: 637.9, y: 226.8 },
    ]);
    expect(out.sf).toEqual({ x: 34.8, y: 261.4 });
    expect(Math.hypot(out.oak.x - out.sf.x, out.oak.y - out.sf.y)).toBeGreaterThanOrEqual(14.9);
    expect(out.chi).toEqual({ x: 637.9, y: 226.8 });
  });
});

describe('round 43 review fixes', () => {
  it('a feed whose newest record is older than 30 days is not live; 29 days is', () => {
    const at = (days: number) => new Date(NOW - days * 86_400_000).toISOString();
    const m = buildCoverage({
      now: NOW,
      feeds: [feed('old', 'Seattle', 'WA', 47.6, -122.33), feed('recent', 'Buffalo', 'NY', 42.89, -78.88)],
      bids: [],
      bidsOn: false,
      states: { old: { state: 'healthy', lastRecordAt: at(31) }, recent: { state: 'delayed', lastRecordAt: at(29) } },
    });
    expect(m.places.filter((p) => p.type === 'live').flatMap((p) => p.feeds.map((f) => f.id))).toEqual(['recent']);
    expect(storing('x', { x: { state: 'healthy', lastRecordAt: 'not a date' } }, NOW)).toBe(false);
  });
  it('the Atlanta-area agency bid pages need HOLLER_LOCAL_BIDS_ENABLED as well as the bid switch', async () => {
    const local = ['bids-gwinnett', 'bids-rockdale', 'bids-tucker', 'bids-dunwoody'];
    vi.resetModules();
    let view = await import('@/lib/coverage/view');
    expect(view.coverageInputs(null, NOW).bids.map((b) => b.id).filter((id) => local.includes(id))).toEqual([]);
    vi.stubEnv('HOLLER_LOCAL_BIDS_ENABLED', '1');
    vi.resetModules();
    view = await import('@/lib/coverage/view');
    expect(view.coverageInputs(null, NOW).bids.map((b) => b.id).filter((id) => local.includes(id)).sort()).toEqual([...local].sort());
  });
});

describe('the "Check ZIP" buttons', async () => {
  const { CHECK_ZIP } = await import('@/lib/coverage/view');
  const { coverageFor, MEASURED_TRADES } = await import('@/lib/check/cells');
  const { cityBySlug, haversineMi } = await import('@/lib/geo');
  it('never a PO box or single-building ZIP the ZIP table lists first', () => {
    for (const bad of ['30301', '60290', '73301', '77001', '33101', '85001', '45201', '28201', '94101', '10001']) expect(Object.values(CHECK_ZIP)).not.toContain(bad);
  });
  for (const [slug, zip] of Object.entries(CHECK_ZIP)) {
    it(`${slug} ${zip}: a ZIP of that city, within 10 miles, with the same /check answer as the city for every trade`, () => {
      const city = cityBySlug(slug)!;
      const z = lookupZip(zip)!;
      expect(city, slug).toBeTruthy();
      expect(z, zip).toBeTruthy();
      expect(z.state).toBe(city.state);
      expect(z.city.toLowerCase()).toBe(city.name === 'New York City' ? 'new york' : city.name.toLowerCase());
      expect(haversineMi(city.lat, city.lon, z.lat, z.lon)).toBeLessThan(10);
      const cityServed = isServedZip({ lat: city.lat, lon: city.lon, state: city.state });
      expect(isServedZip(z)).toBe(cityServed);
      for (const tr of MEASURED_TRADES) expect(coverageFor(z, tr, isServedZip(z)).state, `${slug} ${tr}`).toBe(coverageFor(city, tr, cityServed).state);
    });
  }
});
