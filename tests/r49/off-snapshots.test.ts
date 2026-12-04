// Round 49: with HOLLER_SOURCES_SHOWCASE and HOLLER_FEEDBACK_WIDGET both off, every surface the round touches is byte for byte what it
// was. The snapshot files under __snapshots__/off were written by this test against untouched main at e583f67 (before any round 49
// change) and are committed as they came out (re-recorded the same way, in a scratch checkout of that commit plus this test only, once the
// clock was fixed and the checkout folder neutralised). A change to any of them fails here.
// Covered: /coverage and /es/coverage (map switch on), four launch-market city pages, /check and /es/check answers in three launch
// markets, the root layout and the member app layout, /privacy, the daily health email, and the proxy's answer for /app/owner/feedback.
import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/server', async (orig) => ({ ...(await orig<typeof import('next/server')>()), connection: async () => {}, after: () => {} }));
vi.mock('next/headers', () => ({ headers: async () => new Headers({ 'x-forwarded-for': '203.0.113.5' }), cookies: async () => ({ get: () => undefined, getAll: () => [] }) }));
vi.mock('next/navigation', async (orig) => ({
  ...(await orig<typeof import('next/navigation')>()),
  usePathname: () => '/app',
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
}));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/analytics/request', () => ({ eventContext: async () => null, trackVisitorStep: async () => {} }));
vi.mock('@/lib/auth/ratelimit', () => ({ hit: async () => 'allowed', clientIp: () => '203.0.113.5' }));
vi.mock('@/lib/check/load', () => ({ loadCheck: async () => ({ ok: true, items: [], checkedAt: '2026-12-04T12:00:00.000Z' }) }));
vi.mock('@/lib/signals/source-state-snapshot', () => ({ loadSourceStateSnapshot: async () => null }));
vi.mock('@/lib/seo/data', async () => {
  const { emptyPlaceData } = await import('@/lib/seo/summarize');
  return {
    loadPlaceData: async (slug: string) => ({ ...emptyPlaceData(slug, '2026-11-23T12:00:00.000Z', true), total: 12, sources: ['nws'] }),
    loadPlaceCounts: async () => ({ ok: false, counts: {}, partial: false }),
  };
});
vi.mock('@/lib/supabase/proxy', async () => {
  const { NextResponse } = await import('next/server');
  return { updateSession: async () => NextResponse.next() };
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

import CoveragePage from '@/app/coverage/page';
import CoveragePageEs from '@/app/es/coverage/page';
import CityPage from '@/app/local/[state]/[city]/page';
import CheckPage from '@/app/check/page';
import CheckPageEs from '@/app/es/check/page';
import PrivacyPage from '@/app/privacy/page';
import RootLayout from '@/app/layout';
import AppLayout from '@/app/app/layout';

const OFF = { HOLLER_SOURCES_SHOWCASE: '', HOLLER_FEEDBACK_WIDGET: '' };

beforeEach(() => {
  // A fixed clock, so "checked N hours ago" and the like read the same on every run.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-04T13:00:00.000Z'));
  for (const [k, v] of Object.entries(OFF)) vi.stubEnv(k, v);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/** One tag per line, React's generated ids and the checkout's own folder (the font preload URL) made neutral, so a diff is readable and stable. */
const lines = (html: string) =>
  html
    .replace(/_R_[0-9A-Za-z]+_/g, '_R_')
    .replace(/file:\/\/[^"]*?\/node_modules\//g, 'file://<checkout>/node_modules/')
    .replace(/></g, '>\n<');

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
async function renderCheck(sp: Record<string, string>, lang: 'en' | 'es') {
  const page = lang === 'en' ? CheckPage : CheckPageEs;
  const check = findAsync(page({ searchParams: Promise.resolve(sp) } as never) as ReactElement);
  const out = await (check!.type as (p: Props) => Promise<ReactNode>)(check!.props);
  return renderToStaticMarkup(createElement('div', null, out));
}

describe('r49 off: /coverage', () => {
  it('English and Spanish, map switch on', async () => {
    vi.stubEnv('HOLLER_COVERAGE_MAP_ENABLED', '1');
    const en = renderToStaticMarkup((await CoveragePage()) as ReactElement);
    const es = renderToStaticMarkup((await CoveragePageEs()) as ReactElement);
    await expect(`${lines(en)}\n${lines(es)}\n`).toMatchFileSnapshot('./__snapshots__/off/coverage.txt');
  });
});

describe('r49 off: city pages of the launch markets', () => {
  for (const [state, city] of [
    ['illinois', 'chicago-il'],
    ['new-york', 'new-york-city-ny'],
    ['pennsylvania', 'philadelphia-pa'],
    ['district-of-columbia', 'washington-dc'],
    ['virginia', 'arlington-va'],
  ] as const) {
    it(city, async () => {
      const html = renderToStaticMarkup((await CityPage({ params: Promise.resolve({ state, city }) })) as ReactElement);
      await expect(`${lines(html)}\n`).toMatchFileSnapshot(`./__snapshots__/off/city-${city}.txt`);
    });
  }
});

describe('r49 off: /check answers in launch markets', () => {
  for (const [zip, trade, lang] of [
    ['60608', 'roofing', 'en'],
    ['10025', 'plumbing', 'en'],
    ['20002', 'hvac', 'en'],
    ['19146', 'roofing', 'es'],
    ['60608', 'plumbing', 'es'],
  ] as const) {
    it(`${lang} ${zip} ${trade}`, async () => {
      const html = await renderCheck({ zip, trade }, lang);
      await expect(`${lines(html)}\n`).toMatchFileSnapshot(`./__snapshots__/off/check-${lang}-${zip}-${trade}.txt`);
    });
  }
});

describe('r49 off: layouts and privacy', () => {
  it('root layout', async () => {
    const html = renderToStaticMarkup(createElement(RootLayout, null, createElement('p', null, 'child')));
    await expect(`${lines(html)}\n`).toMatchFileSnapshot('./__snapshots__/off/root-layout.txt');
  });
  it('member app layout', async () => {
    const html = renderToStaticMarkup(createElement(AppLayout, null, createElement('p', null, 'child')));
    await expect(`${lines(html)}\n`).toMatchFileSnapshot('./__snapshots__/off/app-layout.txt');
  });
  it('/privacy', async () => {
    const html = renderToStaticMarkup(createElement(PrivacyPage));
    await expect(`${lines(html)}\n`).toMatchFileSnapshot('./__snapshots__/off/privacy.txt');
  });
});

describe('r49 off: the daily health email', () => {
  it('render of a fixed report', async () => {
    const { planHealth, renderHealthEmail } = await import('@/lib/email/health');
    const now = new Date('2026-12-04T13:03:00.000Z');
    const report = planHealth({
      adapters: [
        { id: 'socrata-chicago-permits', label: 'Chicago open data: building permits', kind: 'permit', cadenceMinutes: 360 },
        { id: 'carto-phl-311', label: 'Philadelphia open data: 311 requests', kind: 'civic', cadenceMinutes: 180, missingEnv: ['HOLLER_PHL_311_ENABLED'] },
      ],
      runs: [{ source: 'socrata-chicago-permits', started_at: '2026-12-04T12:00:00.000Z', fetched: 40, inserted: 3, error: null }],
      counts: { newSignups24h: 2, activeSubscribers: 5, trialing: 1, usersEmailed24h: 4 },
      now,
    });
    const mail = renderHealthEmail(report);
    await expect(`${mail.subject}\n${mail.text}\n${mail.html}\n`).toMatchFileSnapshot('./__snapshots__/off/health-email.txt');
  });
});

describe('r49 off: the proxy', () => {
  // /feedback and /es/feedback do not exist on main (Next answers its own 404); round 49 answers them with the proxy's 404 while the
  // switch is off, like /coverage (tests/r49/feedback.test.ts). The owner path goes through the session refresh, as before.
  it('/app/owner/feedback', async () => {
    const { NextRequest } = await import('next/server');
    const { proxy } = await import('@/proxy');
    const out: string[] = [];
    for (const path of ['/app/owner/feedback']) {
      const res = await proxy(new NextRequest(`https://localholler.com${path}`));
      out.push(`${path} ${res.status} ${res.headers.get('x-middleware-rewrite') ?? ''} ${res.headers.get('x-robots-tag') ?? ''}`);
    }
    await expect(`${out.join('\n')}\n`).toMatchFileSnapshot('./__snapshots__/off/proxy.txt');
  });
});
