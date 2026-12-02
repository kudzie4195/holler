// Round 43: /coverage and /es/coverage behind HOLLER_COVERAGE_MAP_ENABLED, and the links to them. Off: both pages are a 404, the sitemap,
// the footers, /check and the city page are exactly what they were. On: the pages render the list and the counts in the server HTML
// (no JavaScript needed), the links appear where the round asked, and the Spanish twin is Spanish.
// The page data is built from the real feed catalogue with assumed source states (no database); record loaders are mocked.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('next/server', async (orig) => ({ ...(await orig<typeof import('next/server')>()), connection: async () => {}, after: () => {} }));
vi.mock('next/headers', () => ({ headers: async () => new Headers({ 'x-forwarded-for': '203.0.113.5' }) }));
vi.mock('next/navigation', async (orig) => ({
  ...(await orig<typeof import('next/navigation')>()),
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
}));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/analytics/request', () => ({ eventContext: async () => null, trackVisitorStep: async () => {} }));
vi.mock('@/lib/auth/ratelimit', () => ({ hit: async () => 'allowed', clientIp: () => '203.0.113.5' }));
vi.mock('@/lib/check/load', () => ({ loadCheck: async () => ({ ok: true, items: [], checkedAt: new Date().toISOString() }) }));
vi.mock('@/lib/signals/source-state-snapshot', () => ({ loadSourceStateSnapshot: async () => null }));
vi.mock('@/lib/seo/data', async () => {
  const { emptyPlaceData } = await import('@/lib/seo/summarize');
  return {
    loadPlaceData: async (slug: string) => ({ ...emptyPlaceData(slug, '2026-11-23T12:00:00.000Z', true), total: 12, sources: ['nws'] }),
    loadPlaceCounts: async () => ({ ok: false, counts: {}, partial: false }),
  };
});
const h = vi.hoisted(() => ({ statesKnown: true, sessionPaths: [] as string[] }));
// The session refresh is a spy: the coverage paths must never reach it (no cookies, no Supabase), a normal route must.
vi.mock('@/lib/supabase/proxy', async () => {
  const { NextResponse } = await import('next/server');
  return {
    updateSession: async (req: { nextUrl: { pathname: string } }) => {
      h.sessionPaths.push(req.nextUrl.pathname);
      return NextResponse.next();
    },
  };
});
vi.mock('@/lib/coverage/load', async () => {
  const { buildCoverage } = await import('@/lib/coverage/model');
  const { coverageInputs, coverageView } = await import('@/lib/coverage/view');
  return {
    loadCoverageView: async (lang: 'en' | 'es') => {
      const inputs = coverageInputs(null, Date.parse('2026-12-02T15:30:00.000Z'));
      const states = h.statesKnown ? Object.fromEntries(inputs.feeds.map((f) => [f.id, { state: 'healthy', lastRecordAt: '2026-12-01T05:00:00.000Z' }])) : null;
      return coverageView(buildCoverage({ ...inputs, states }), lang, '2026-12-02T15:30:00.000Z');
    },
  };
});

import CoveragePage, { generateMetadata as metaEn } from '@/app/coverage/page';
import CoveragePageEs, { generateMetadata as metaEs } from '@/app/es/coverage/page';
import CityPage from '@/app/local/[state]/[city]/page';
import CheckPage from '@/app/check/page';
import CheckPageEs from '@/app/es/check/page';
import { Footer } from '@/components/footer';
import { FooterEs } from '@/components/es/footer';
import { buildEntries } from '@/lib/seo/sitemap-entries';
import { coverageMapEnabled } from '@/lib/coverage/switch';
import { EN_COVERAGE } from '@/lib/i18n/en-coverage';
import { ES_COVERAGE } from '@/lib/i18n/es-coverage';
import { spanishProblems } from '@/lib/i18n/rules';

// The English banned words (tests/signals/ship-banned-words.test.ts BANNED), copied so importing that file does not run its suite here.
const BANNED: [string, RegExp][] = [
  ['lead', /\bleads?\b/i],
  ['they need you', /they need you/i],
  ['you will win', /you(?:'ll| will) win/i],
  ['guaranteed', /guarantee[ds]?\b/i],
  ['official record', /official records?\b/i],
  ['knock doors', /knock(?:ing)? (?:on )?doors?/i],
  ['canvass', /canvass/i],
];

afterEach(() => {
  vi.unstubAllEnvs();
  h.statesKnown = true;
});
const on = () => vi.stubEnv('HOLLER_COVERAGE_MAP_ENABLED', '1');
/** The /check and city page markup with the coverage links taken out and React's generated ids made neutral. */
const withoutLinks = (html: string) =>
  html
    .replace(/<p class="mt-4"><a [^>]*href="\/(?:es\/)?coverage"[^>]*>[^<]*<\/a><\/p>/g, '')
    .replace(/<li><a[^>]*href="\/(?:es\/)?coverage"[^>]*>[^<]*<\/a><\/li>/g, '')
    .replace(/_R_[0-9A-Za-z]+_/g, '_R_');
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&apos;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ');

async function renderPage(lang: 'en' | 'es') {
  const el = await (lang === 'en' ? CoveragePage() : CoveragePageEs());
  return renderToStaticMarkup(el as ReactElement);
}
async function renderCity(state: string, city: string) {
  return renderToStaticMarkup((await CityPage({ params: Promise.resolve({ state, city }) })) as ReactElement);
}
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

describe('the switch', () => {
  it('is off unless 1, true, on or yes', () => {
    expect(coverageMapEnabled(undefined)).toBe(false);
    expect(coverageMapEnabled('')).toBe(false);
    expect(coverageMapEnabled('0')).toBe(false);
    for (const v of ['1', 'true', 'ON', ' yes ']) expect(coverageMapEnabled(v)).toBe(true);
  });
});

describe('route off', () => {
  it('both pages are a 404 and say noindex', async () => {
    await expect(renderPage('en')).rejects.toThrow('NEXT_NOT_FOUND');
    await expect(renderPage('es')).rejects.toThrow('NEXT_NOT_FOUND');
    expect(metaEn().robots).toEqual({ index: false, follow: false });
    expect(metaEs().robots).toEqual({ index: false, follow: false });
  });
  it('the sitemap is what it was (the switch defaults to off)', () => {
    const input = { places: { ok: true, counts: {}, latest: {}, partial: false }, trades: [] } as unknown as Parameters<typeof buildEntries>[0];
    const plain = buildEntries(input);
    expect(buildEntries({ ...input, coverage: false })).toEqual(plain);
    expect(plain.some((e) => e.url.includes('/coverage'))).toBe(false);
  });
});

describe('proxy (the real 404 before the page)', () => {
  async function viaProxy(path: string) {
    const { NextRequest } = await import('next/server');
    const { proxy, config } = await import('@/proxy');
    expect(config.matcher).toEqual(expect.arrayContaining(['/coverage', '/es/coverage']));
    const res = await proxy(new NextRequest(`https://localholler.com${path}`));
    return { status: res.status, rewrite: res.headers.get('x-middleware-rewrite'), robots: res.headers.get('x-robots-tag'), cookies: res.headers.get('set-cookie') };
  }
  it('off: both paths are rewritten to the site 404 with status 404 and noindex, like an unknown slug', async () => {
    for (const path of ['/coverage', '/es/coverage']) {
      const r = await viaProxy(path);
      expect(r.status, path).toBe(404);
      expect(r.rewrite, path).toContain('/_holler-not-found');
      expect(r.robots, path).toBe('noindex');
    }
  });
  it('on: the page is served without the session refresh; a normal route still gets it (control)', async () => {
    on();
    h.sessionPaths = [];
    for (const path of ['/coverage', '/es/coverage']) {
      const r = await viaProxy(path);
      expect(r.status, path).toBe(200);
      expect(r.rewrite, path).toBeNull();
      expect(r.cookies, path).toBeNull();
    }
    expect(h.sessionPaths).toEqual([]);
    await viaProxy('/app');
    expect(h.sessionPaths).toEqual(['/app']);
  });
  it('off: the 404 is answered before the session refresh', async () => {
    h.sessionPaths = [];
    await viaProxy('/coverage');
    await viaProxy('/es/coverage');
    expect(h.sessionPaths).toEqual([]);
  });
});

describe('route on', () => {
  it('English: the counts, every place in the list and the pins are in the server HTML; pins are links to their rows without JavaScript', async () => {
    on();
    const html = await renderPage('en');
    const t = text(html);
    expect(html).toContain('<h1');
    expect(t).toContain('Where Holler works');
    expect(t).toMatch(/places with live records \d+/);
    expect(t).not.toContain('same as on the free check');
    expect(t).not.toMatch(/within \d+ miles get local alerts/);
    expect(t).toMatch(/local record feeds \d+/);
    expect(t).toContain('Every state');
    for (const title of ['Chicago area, IL', 'Atlanta area, GA', 'Austin, TX', 'Houston area, TX']) expect(t).toContain(title);
    expect(html).toMatch(/<tr id="metro-chicago"/);
    expect(html).toMatch(/<a href="#metro-chicago"[^>]*aria-label="Chicago area, IL: live records, \d+ local feeds"/);
    // No control that needs JavaScript is in the server HTML.
    expect(html).not.toContain('type="search"');
    expect(html).not.toContain('aria-pressed');
    // The check link of a live place carries its ZIP and the city records page is linked; the list says where each feed is from.
    expect(html).toMatch(/href="\/check\?zip=\d{5}"/);
    expect(html).toContain('href="/local/georgia/atlanta-ga"');
    expect(t).toContain('Building permits (Atlanta, Cobb County, DeKalb County); Code violations (DeKalb County)');
    expect(t).toContain('Checked Dec 2, 15:30 UTC');
    expect(html).toContain('href="/es/coverage"');
  });
  it('with the source states unknown, the page still lists every place and says why', async () => {
    on();
    h.statesKnown = false;
    const t = text(await renderPage('en'));
    expect(t).toContain('Feed status could not be read just now');
    expect(t).toContain('Chicago area, IL');
  });
  it('metadata: indexable, canonical and the en, es, x-default hreflang set on both', () => {
    on();
    expect(metaEn()).toMatchObject({ robots: { index: true, follow: true }, alternates: { canonical: '/coverage', languages: { en: '/coverage', es: '/es/coverage', 'x-default': '/coverage' } } });
    expect(metaEs()).toMatchObject({ robots: { index: true, follow: true }, alternates: { canonical: '/es/coverage', languages: { en: '/coverage', es: '/es/coverage', 'x-default': '/coverage' } } });
  });
  it('the sitemap lists both pages with the pair', () => {
    const input = { places: { ok: true, counts: {}, latest: {}, partial: false }, trades: [], coverage: true } as unknown as Parameters<typeof buildEntries>[0];
    const e = buildEntries(input).filter((x) => x.url.endsWith('/coverage'));
    expect(e.map((x) => new URL(x.url).pathname)).toEqual(['/coverage', '/es/coverage']);
    for (const x of e) expect(Object.keys(x.alternates!.languages)).toEqual(['en', 'es', 'x-default']);
  });
});

describe('Spanish twin', () => {
  it('renders in Spanish with Spanish check links and the English page link', async () => {
    on();
    const html = await renderPage('es');
    const t = text(html);
    expect(t).toContain('Dónde funciona Holler');
    expect(t).toContain('Zona de Chicago, IL');
    expect(t).toMatch(/lugares con registros activos \d+/);
    expect(t).toContain('Permisos de construcción (Atlanta, Cobb County, DeKalb County)');
    expect(t).toContain('Registros públicos de Atlanta (en inglés)');
    expect(html).toMatch(/hrefLang="en"[^>]*href="\/local\/georgia\/atlanta-ga"|href="\/local\/georgia\/atlanta-ga"[^>]*hrefLang="en"/);
    expect(t).toContain('Revisado 2 dic, 15:30 UTC');
    expect(html).toMatch(/href="\/es\/check\?zip=\d{5}"/);
    expect(html).not.toMatch(/href="\/check\?/);
    expect(t).not.toMatch(/Every place|Building permits|public source|Coming next/);
  });
  it('every Spanish string passes the Spanish wording rules, every English one the banned words, and none has an em dash', () => {
    for (const [k, v] of Object.entries(ES_COVERAGE)) expect(spanishProblems(v), k).toEqual([]);
    for (const [k, v] of Object.entries(EN_COVERAGE)) {
      for (const [name, re] of BANNED) expect(re.test(v), `${k}: ${name}`).toBe(false);
      expect(v.includes('\u2014'), k).toBe(false);
    }
  });
});

describe('links', () => {
  it('footers: the coverage link only while the switch is on; otherwise the footer is byte for byte the same', () => {
    const offEn = renderToStaticMarkup(createElement(Footer));
    const offEs = renderToStaticMarkup(createElement(FooterEs));
    expect(offEn).not.toContain('/coverage');
    expect(offEs).not.toContain('/coverage');
    on();
    const onEn = renderToStaticMarkup(createElement(Footer));
    const onEs = renderToStaticMarkup(createElement(FooterEs));
    expect(onEn).toContain('href="/coverage"');
    expect(onEn).toContain('Where Holler works');
    expect(onEs).toContain('href="/es/coverage"');
    expect(onEs).toContain('Dónde funciona Holler');
    expect(onEn.replace(/<li><a[^>]*href="\/coverage"[^>]*>Where Holler works<\/a><\/li>/, '')).toBe(offEn);
    expect(onEs.replace(/<li><a[^>]*href="\/es\/coverage"[^>]*>Dónde funciona Holler<\/a><\/li>/, '')).toBe(offEs);
  });
  it('/check: "See where Holler is live" under the answer for a ZIP Holler does not serve, only with the switch on', async () => {
    const off = await renderCheck({ zip: '59101', trade: 'landscaping' });
    expect(off).not.toContain('/coverage');
    on();
    const html = await renderCheck({ zip: '59101', trade: 'landscaping' });
    expect(html).toContain('href="/coverage"');
    expect(text(html)).toContain('See where Holler is live');
    expect(withoutLinks(html)).toBe(withoutLinks(off));
    const es = await renderCheck({ zip: '59101', trade: 'landscaping' }, 'es');
    expect(es).toContain('href="/es/coverage"');
  });
  it('/check: a served ZIP gets no coverage link, even on', async () => {
    on();
    const html = await renderCheck({ zip: '78701', trade: 'landscaping' });
    expect(html).not.toContain('/coverage');
  });
  it('city page: the link sits in the "By trade" note only while the switch is on', async () => {
    const off = await renderCity('texas', 'austin-tx');
    expect(off).not.toContain('/coverage');
    on();
    const html = await renderCity('texas', 'austin-tx');
    expect(html).toContain('href="/coverage"');
    expect(html).toContain('See where Holler is live');
    expect(withoutLinks(html)).toBe(withoutLinks(off));
  });
});
