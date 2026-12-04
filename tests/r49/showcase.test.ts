// Round 49 unit A: "What Holler reads here" (HOLLER_SOURCES_SHOWCASE). The model is fed the real registry and source places; the pages
// render with assumed source states (no database).
import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/server', async (orig) => ({ ...(await orig<typeof import('next/server')>()), connection: async () => {}, after: () => {} }));
vi.mock('next/headers', () => ({ headers: async () => new Headers({ 'x-forwarded-for': '203.0.113.5' }) }));
vi.mock('next/navigation', async (orig) => ({
  ...(await orig<typeof import('next/navigation')>()),
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
}));
vi.mock('server-only', () => ({}));
const h = vi.hoisted(() => ({ known: true, states: {} as Record<string, { state: string }>, loads: 0, snapshots: 0, snapshot: null as null | { generatedAt: string; states: Record<string, { state: string; reason: string; lastRecordAt: string | null }> } }));
vi.mock('@/lib/analytics/request', () => ({ eventContext: async () => null, trackVisitorStep: async () => {} }));
vi.mock('@/lib/auth/ratelimit', () => ({ hit: async () => 'allowed', clientIp: () => '203.0.113.5' }));
vi.mock('@/lib/check/load', () => ({ loadCheck: async () => ({ ok: true, items: [], checkedAt: '2026-12-04T12:00:00.000Z' }) }));
vi.mock('@/lib/signals/source-state-snapshot', () => ({
  loadSourceStateSnapshot: async () => {
    h.snapshots++;
    return h.snapshot;
  },
}));
vi.mock('@/lib/seo/data', async () => {
  const { emptyPlaceData } = await import('@/lib/seo/summarize');
  return {
    loadPlaceData: async (slug: string) => ({ ...emptyPlaceData(slug, '2026-11-23T12:00:00.000Z', true), total: 12, sources: ['nws'] }),
    loadPlaceCounts: async () => ({ ok: false, counts: {}, partial: false }),
  };
});
vi.mock('@/lib/coverage/load', async () => {
  const { buildCoverage } = await import('@/lib/coverage/model');
  const { coverageInputs, coverageView } = await import('@/lib/coverage/view');
  return {
    loadCoverageView: async (lang: 'en' | 'es') => {
      const inputs = coverageInputs(null, Date.parse('2026-12-02T15:30:00.000Z'));
      const states = Object.fromEntries(inputs.feeds.map((f) => [f.id, { state: 'healthy', lastRecordAt: '2026-12-01T05:00:00.000Z' }]));
      return coverageView(buildCoverage({ ...inputs, states }), lang, '2026-12-02T15:30:00.000Z');
    },
  };
});

vi.mock('@/lib/showcase/load', async (orig) => {
  const real = await orig<typeof import('@/lib/showcase/load')>();
  return {
    ...real,
    loadShowcaseData: async () => {
      h.loads++;
      if (!h.known) return { states: null, records14d: null, retired: [], asOf: '2026-12-04T12:00:00.000Z' };
      const states = Object.fromEntries(real.showcaseAdapters().map((a) => [a.id, h.states[a.id] ?? { state: 'healthy' }]));
      return { states, records14d: { 'socrata-chicago-permits': 412, 'socrata-cook-sales': 300 }, retired: [], asOf: '2026-12-04T12:00:00.000Z' };
    },
  };
});

import CoveragePage, { generateMetadata as metaEn } from '@/app/coverage/page';
import CoveragePageEs from '@/app/es/coverage/page';
import CityPage from '@/app/local/[state]/[city]/page';
import CheckPage from '@/app/check/page';
import CheckPageEs from '@/app/es/check/page';
import { sourcePlaces } from '@/lib/admin/metros';
import { EN_SHOWCASE } from '@/lib/i18n/en-showcase';
import { ES_SHOWCASE } from '@/lib/i18n/es-showcase';
import { spanishProblems } from '@/lib/i18n/rules';
import { showcaseAdapters, showcaseFrom, readShowcaseData, marketSourceIds } from '@/lib/showcase/load';
import { buildShowcase, groupOf, statusOf, type ShowcaseAdapter } from '@/lib/showcase/model';
import { marketAt, marketView, plainName } from '@/lib/showcase/view';
import { sourcesShowcaseEnabled } from '@/lib/showcase/switch';
import { ALL_ADAPTERS } from '@/lib/signals/registry';

const BANNED: [string, RegExp][] = [
  ['lead', /\bleads?\b/i],
  ['they need you', /they need you/i],
  ['you will win', /you(?:'ll| will) win/i],
  ['guaranteed', /guarantee[ds]?\b/i],
  ['knock doors', /knock(?:ing)? (?:on )?doors?/i],
  ['canvass', /canvass/i],
];

afterEach(() => {
  vi.unstubAllEnvs();
  h.known = true;
  h.states = {};
  h.loads = 0;
  h.snapshots = 0;
  h.snapshot = null;
});
const on = () => vi.stubEnv('HOLLER_SOURCES_SHOWCASE', '1');
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&apos;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const allHealthy = () => Object.fromEntries(showcaseAdapters().map((a) => [a.id, { state: 'healthy' }]));

describe('the switch', () => {
  it('is off unless 1, true, on or yes', () => {
    expect(sourcesShowcaseEnabled(undefined)).toBe(false);
    expect(sourcesShowcaseEnabled('')).toBe(false);
    expect(sourcesShowcaseEnabled('0')).toBe(false);
    for (const v of ['1', 'true', 'ON', ' yes ']) expect(sourcesShowcaseEnabled(v)).toBe(true);
  });
});

describe('status, from the source states (never from counts)', () => {
  const live = { id: 'x', probation: false, claimed: true };
  const empty = new Set<string>();
  it('reading only when live, claimed and healthy; delayed is "Behind schedule", never reading', () => {
    expect(statusOf(live, { state: 'healthy' }, empty)).toBe('reading');
    expect(statusOf(live, { state: 'delayed' }, empty)).toBe('behind');
  });
  it('a probation or unclaimed source is never reading', () => {
    for (const st of ['healthy', 'delayed']) expect(statusOf({ ...live, probation: true }, { state: st }, empty)).toBe('testing');
    expect(statusOf({ ...live, claimed: false }, { state: 'healthy' }, empty)).toBe('testing');
  });
  it('degraded, unavailable or retired is paused; not set up is coming next; no state is left out', () => {
    expect(statusOf(live, { state: 'degraded' }, empty)).toBe('paused');
    expect(statusOf(live, { state: 'unavailable' }, empty)).toBe('paused');
    expect(statusOf({ ...live, probation: true }, { state: 'degraded' }, empty)).toBe('paused');
    expect(statusOf(live, { state: 'not_set_up' }, new Set(['x']))).toBe('paused');
    expect(statusOf(live, { state: 'not_set_up' }, empty)).toBe('next');
    expect(statusOf(live, undefined, empty)).toBeNull();
  });
  it('a state this code does not know is never "Reading now" (review P1-1 mutant)', () => {
    for (const st of ['weird', '', 'HEALTHY', 'ok', 'live', 'reading']) expect(statusOf(live, { state: st }, empty), st).toBeNull();
    const s = buildShowcase({ adapters: showcaseAdapters(), places: sourcePlaces(), states: Object.fromEntries(showcaseAdapters().map((a) => [a.id, { state: 'weird' }])), retired: new Set(), records14d: null });
    expect(Object.values(s).flat()).toEqual([]);
  });
  it('"claimed" is the site\'s own rule (enabledDatasets): DC 311 and, with the Carto coverage switch off, Philadelphia are not claimed', () => {
    const by = new Map(showcaseAdapters().map((a) => [a.id, a]));
    expect(by.get('socrata-chicago-permits')?.claimed).toBe(true);
    expect(by.get('arcgis-dc-311')?.claimed).toBe(false);
    expect(by.get('carto-phl-permits')?.claimed).toBe(false); // HOLLER_CARTO_COVERAGE_ENABLED is off in tests
    expect(by.get('socrata-cook-sales')?.claimed).toBe(true); // not a city record feed: its probation flag decides (Testing)
  });
});

describe('the list comes from the registry and the source places', () => {
  it('every launch market lists only registered sources placed in it; national feeds never', () => {
    const s = showcaseFrom({ states: allHealthy(), records14d: null, retired: [] });
    const places = sourcePlaces();
    const registered = new Set(ALL_ADAPTERS.map((a) => a.id));
    for (const [m, list] of Object.entries(s)) {
      expect(list.length, m).toBeGreaterThan(0);
      for (const x of list) {
        expect(registered.has(x.id)).toBe(true);
        expect(places.get(x.id)).toBe(m);
      }
    }
    const ids = Object.values(s).flat().map((x) => x.id);
    for (const n of ['nws', 'spc', 'sam-gov', 'usaspending']) expect(ids).not.toContain(n);
    expect(new Set(ids).size).toBe(ids.length);
    expect(marketSourceIds().sort()).toEqual([...ids].sort());
  });
  it('a new adapter with a place in a market appears with no other change (the r48 sources will)', () => {
    const adapters: ShowcaseAdapter[] = [...showcaseAdapters(), { id: 'socrata-nyc-new-thing', label: 'New York City open data: building permits', kind: 'permit', probation: true, sourceUrl: 'https://data.cityofnewyork.us/d/xxxx-xxxx', claimed: true }];
    const places = new Map(sourcePlaces());
    places.set('socrata-nyc-new-thing', 'new-york');
    const s = buildShowcase({ adapters, places, states: { ...allHealthy(), 'socrata-nyc-new-thing': { state: 'healthy' } }, retired: new Set(), records14d: null });
    const row = s['new-york'].find((x) => x.id === 'socrata-nyc-new-thing');
    expect(row).toMatchObject({ status: 'testing', group: 'permit' });
  });
  it('states unknown: nothing is listed', () => {
    const s = showcaseFrom({ states: null, records14d: null, retired: [] });
    expect(Object.values(s).flat()).toEqual([]);
  });
  it('known sources land in the expected markets and kinds', () => {
    const s = showcaseFrom({ states: allHealthy(), records14d: null, retired: [] });
    const where = (id: string) => Object.entries(s).find(([, l]) => l.some((x) => x.id === id))?.[0];
    expect(where('socrata-chicago-permits')).toBe('chicago');
    expect(where('socrata-cook-sales')).toBe('chicago');
    expect(where('carto-phl-violations')).toBe('philadelphia');
    expect(where('odata-arlingtonva-permits')).toBe('washington-dc');
    expect(where('socrata-montgomery-permits')).toBe('washington-dc');
    expect(where('arcgis-arlington-permits')).toBeUndefined(); // Arlington, Texas
    expect(groupOf({ id: 'bids-pw-septa', kind: 'contract' }, null)).toBe('bid');
  });
});

describe('plain names and counts', () => {
  const s = showcaseFrom({ states: allHealthy(), records14d: { 'socrata-chicago-permits': 412, 'socrata-cook-sales': 300 }, retired: [] });
  const find = (id: string) => Object.values(s).flat().find((x) => x.id === id)!;
  it('"Building permits (City of Chicago)", "Property sales (Cook County)", "311 requests (City of Philadelphia)", Spanish too', () => {
    expect(plainName(find('socrata-chicago-permits'), 'en')).toBe('Building permits (City of Chicago)');
    expect(plainName(find('socrata-cook-sales'), 'en')).toBe('Property sales (Cook County)');
    expect(plainName(find('carto-phl-311'), 'en')).toBe('311 requests (City of Philadelphia)');
    expect(plainName(find('arcgis-dc-permits'), 'en')).toBe('Building permits (District of Columbia)');
    expect(plainName(find('socrata-chicago-permits'), 'es')).toBe('Permisos de construcción (Ciudad de Chicago)');
    expect(plainName(find('socrata-cook-sales'), 'es')).toBe('Ventas de propiedades (condado de Cook)');
    expect(plainName(find('bids-pw-septa'), 'en')).toBe('SEPTA procurement: open bids and RFPs');
  });
  it('records in the last 14 days only for a source reading now, and never called jobs', () => {
    expect(find('socrata-chicago-permits').records14d).toBe(412);
    expect(find('socrata-cook-sales').records14d).toBeNull(); // on probation
    const v = marketView('chicago', s.chicago, 'en');
    const permit = v.groups.find((g) => g.group === 'permit')!;
    expect(permit.rows[0].records).toBe('412 new records in the last 14 days');
    expect(JSON.stringify(v)).not.toMatch(/\bjobs?\b/i);
  });
  it('each kind lists the trades its rule table can tag; Arlington sources carry the county sentence', () => {
    const v = marketView('washington-dc', s['washington-dc'], 'en');
    expect(v.groups.find((g) => g.group === 'permit')!.trades).toMatch(/^Useful for: /);
    expect(v.attributions).toEqual(['Arlington County Data API was used for this purpose, but it is not endorsed or certified by Arlington County.']);
    expect(marketView('chicago', s.chicago, 'en').attributions).toEqual([]);
  });
  it('marketAt: launch-market points only', () => {
    expect(marketAt(41.85, -87.65, 'IL')).toBe('chicago');
    expect(marketAt(38.88, -77.1, 'VA')).toBe('washington-dc');
    expect(marketAt(33.749, -84.388, 'GA')).toBeNull();
    expect(marketAt(32.7, -97.1, 'TX')).toBeNull();
  });
});

describe('the reads are selects only, the same state rules as the health email', () => {
  it('reads holler_source_health and 14 days of holler_scan_runs; writes nothing', async () => {
    const calls: string[] = [];
    const now = new Date('2026-12-04T12:00:00.000Z');
    const chain = (table: string) => {
      const q: Record<string, unknown> = {};
      for (const m of ['select', 'in', 'gte', 'order', 'limit', 'eq']) q[m] = (...a: unknown[]) => (calls.push(`${table}.${m}(${JSON.stringify(a)})`), q);
      for (const m of ['insert', 'update', 'delete', 'upsert']) q[m] = () => {
        throw new Error(`write ${table}.${m}`);
      };
      q.range = (from: number) => Promise.resolve({ data: table === 'holler_scan_runs' && from === 0 ? [{ source: 'socrata-chicago-permits', started_at: '2026-12-04T10:00:00.000Z', fetched: 50, inserted: 7, error: null }] : [], error: null });
      q.then = (res: (v: unknown) => unknown) => Promise.resolve({ data: [{ source: 'socrata-chicago-permits', last_success_at: '2026-12-04T10:00:00.000Z', last_run_at: '2026-12-04T10:00:00.000Z', consecutive_failures: 0, last_record_at: '2026-12-04T09:00:00.000Z' }], error: null }).then(res);
      return q;
    };
    const db = { from: (t: string) => chain(t), rpc: () => Promise.resolve({ data: null, error: null }) };
    const out = await readShowcaseData(db as never, now);
    expect(out.states?.['socrata-chicago-permits'].state).toBe('healthy');
    expect(out.records14d?.['socrata-chicago-permits']).toBe(7);
    expect(calls.some((c) => c === 'holler_scan_runs.gte(["started_at","2026-11-20T12:00:00.000Z"])')).toBe(true);
    expect(calls.every((c) => c.startsWith('holler_source_health.') || c.startsWith('holler_scan_runs.') || c.startsWith('holler_source_samples.'))).toBe(true);
  });
});

// ---- pages --------------------------------------------------------------------------------------------------------------------------

type Props = { searchParams: Promise<Record<string, string>> };
function findAsync(node: ReactNode): ReactElement<Props> | null {
  if (Array.isArray(node)) {
    for (const n of node) {
      const f = findAsync(n);
      if (f) return f;
    }
    return null;
  }
  if (!isValidElement(node)) return null;
  const props = node.props as { searchParams?: unknown; children?: ReactNode };
  if (props.searchParams && typeof node.type === 'function') return node as ReactElement<Props>;
  if (typeof node.type === 'function' && !props.children) return findAsync((node.type as (p: unknown) => ReactNode)(node.props));
  return findAsync(props.children);
}
async function renderCheck(sp: Record<string, string>, lang: 'en' | 'es' = 'en') {
  const page = lang === 'en' ? CheckPage : CheckPageEs;
  const check = findAsync(page({ searchParams: Promise.resolve(sp) } as never) as ReactElement);
  const out = await (check!.type as (p: Props) => Promise<ReactNode>)(check!.props);
  return renderToStaticMarkup(createElement('div', null, out));
}
const renderCity = async (state: string, city: string) => renderToStaticMarkup((await CityPage({ params: Promise.resolve({ state, city }) })) as ReactElement);

describe('pages with the switch on', () => {
  it('/coverage: a section under each launch market, server HTML, statuses in words, source links', async () => {
    on();
    vi.stubEnv('HOLLER_COVERAGE_MAP_ENABLED', '1');
    h.states = { 'socrata-chicago-311': { state: 'degraded' }, 'socrata-chicago-events': { state: 'delayed' } };
    const html = renderToStaticMarkup((await CoveragePage()) as ReactElement);
    const t = text(html);
    for (const m of ['new-york', 'chicago', 'philadelphia', 'washington-dc']) expect(html).toContain(`id="reads-${m}"`);
    expect(t).toContain('What Holler reads in Chicago');
    expect(t).toContain('What Holler reads in the DC area');
    expect(t).toContain('Building permits (City of Chicago)');
    expect(t).toContain('Property sales (Cook County)');
    expect(t).toMatch(/311 requests \(City of Chicago\) public source Paused/);
    expect(t).toMatch(/Special event permits \(City of Chicago\) public source Behind schedule/);
    expect(t).not.toMatch(/Special event permits \(City of Chicago\) public source Reading now/);
    expect(t).toContain('Holler has not read it on schedule lately.');
    expect(t).toMatch(/Property sales \(Cook County\) public source Testing/);
    expect(t).toContain('412 new records in the last 14 days');
    expect(t).toContain('Arlington County Data API was used for this purpose, but it is not endorsed or certified by Arlington County.');
    expect(html).toContain('href="https://data.cityofchicago.org/d/ydr8-5enu"');
    // Canonical and hreflang are the page's own, unchanged by the switch.
    expect(metaEn()).toMatchObject({ alternates: { canonical: '/coverage', languages: { en: '/coverage', es: '/es/coverage', 'x-default': '/coverage' } } });
  });
  it('/es/coverage is Spanish', async () => {
    on();
    vi.stubEnv('HOLLER_COVERAGE_MAP_ENABLED', '1');
    const t = text(renderToStaticMarkup((await CoveragePageEs()) as ReactElement));
    expect(t).toContain('Lo que Holler lee en la zona de Chicago');
    expect(t).toContain('Permisos de construcción (Ciudad de Chicago)');
    expect(t).toContain('Se lee ahora');
    expect(t).toContain('fuente pública');
    expect(t).not.toMatch(/Reading now|public source|What Holler reads/);
  });
  it('/coverage with the states unknown says so and lists nothing', async () => {
    on();
    vi.stubEnv('HOLLER_COVERAGE_MAP_ENABLED', '1');
    h.known = false;
    const t = text(renderToStaticMarkup((await CoveragePage()) as ReactElement));
    expect(t).toContain('Source status could not be read just now');
    expect(t).not.toContain('Building permits (City of Chicago)');
  });
  it('city pages: a compact block in launch markets only, linked to /coverage when the map is on', async () => {
    on();
    const chicago = await renderCity('illinois', 'chicago-il');
    expect(text(chicago)).toContain('What we read in Chicago');
    expect(chicago).toContain('data-showcase="chicago"');
    expect(chicago).not.toContain('href="/coverage#reads-chicago"');
    vi.stubEnv('HOLLER_COVERAGE_MAP_ENABLED', '1');
    expect(await renderCity('illinois', 'chicago-il')).toContain('href="/coverage#reads-chicago"');
    expect(text(await renderCity('virginia', 'arlington-va'))).toContain('What we read in the DC area');
    const atlanta = await renderCity('georgia', 'atlanta-ga');
    expect(atlanta).not.toContain('data-showcase');
    h.known = false;
    expect(await renderCity('illinois', 'chicago-il')).not.toContain('data-showcase');
  });
  it('/check: "What we read in Chicago" from the snapshot /check already reads (no added query), Spanish on /es/check, nothing elsewhere', async () => {
    on();
    h.snapshot = { generatedAt: '2026-12-04T12:00:00.000Z', states: Object.fromEntries(showcaseAdapters().map((a) => [a.id, { state: 'healthy', reason: 'ok', lastRecordAt: null }])) };
    const en = text(await renderCheck({ zip: '60608', trade: 'roofing' }));
    expect(en).toContain('What we read in Chicago');
    expect(en).toContain('Building permits (City of Chicago)');
    expect(en).not.toContain('new records in the last 14 days');
    // Review P1-2: one /check render reads the shared remote-cached snapshot once (as before this round) and never the showcase loader.
    expect(h.snapshots).toBe(1);
    expect(h.loads).toBe(0);
    const es = text(await renderCheck({ zip: '60608', trade: 'roofing' }, 'es'));
    expect(es).toContain('Lo que leemos en la zona de Chicago');
    expect(es).not.toContain('Reading now');
    expect(text(await renderCheck({ zip: '30312', trade: 'roofing' }))).not.toContain('What we read');
    expect(h.loads).toBe(0);
    h.snapshot = null; // the snapshot could not be read: no claim
    expect(text(await renderCheck({ zip: '60608', trade: 'roofing' }))).not.toContain('What we read');
  });
  it('off: nothing is read for it', async () => {
    vi.stubEnv('HOLLER_COVERAGE_MAP_ENABLED', '1');
    await CoveragePage();
    await renderCity('illinois', 'chicago-il');
    await renderCheck({ zip: '60608', trade: 'roofing' });
    expect(h.loads).toBe(0);
  });
});

describe('words', () => {
  it('Spanish passes the Spanish rules, English the banned words, none has an em dash, none says jobs or live for a test', () => {
    for (const [k, v] of Object.entries(ES_SHOWCASE)) expect(spanishProblems(v), k).toEqual([]);
    for (const [k, v] of Object.entries(EN_SHOWCASE)) {
      for (const [name, re] of BANNED) expect(re.test(v), `${k}: ${name}`).toBe(false);
      expect(v.includes('—'), k).toBe(false);
      expect(/\bjobs?\b/i.test(v), k).toBe(false);
    }
    expect(Object.keys(ES_SHOWCASE).sort()).toEqual(Object.keys(EN_SHOWCASE).sort());
  });
});
