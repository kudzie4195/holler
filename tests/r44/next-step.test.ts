// Round 44: one next step per card kind, built only from what the card holds (lib/act/next-step.ts).
import { describe, expect, it } from 'vitest';
import { actCardFor, actKindOf, blockOf, dueCountdown, type ActInput } from '@/lib/act/next-step';
import { actOnCardEnabled } from '@/lib/act/switch';
import { onItFirst } from '@/lib/act/order';
import { EN_ACT } from '@/lib/i18n/en-act';
import { ES_ACT } from '@/lib/i18n/es-act';
import { spanishProblems } from '@/lib/i18n/rules';

const NOW = new Date('2026-11-30T15:00:00Z');

const bid: ActInput = {
  id: 1,
  source: 'bids-gwinnett',
  kind: 'contract',
  subtype: 'bid',
  title: 'Open bid in Gwinnett County: Fire Station #18 Roof Replacement',
  url: 'https://www.gwinnettcounty.com/bids/RP018-26',
  bidBuyer: 'Gwinnett County Purchasing',
  dueDate: '2026-12-03',
  expiresAt: '2026-12-03T20:00:00+00:00',
};
const permitNamed: ActInput = {
  id: 2,
  source: 'socrata-austin-permits',
  kind: 'permit',
  subtype: 'permit',
  title: 'New construction permit in Austin',
  summary: '1601 W 10TH ST | $15,000 job value',
  url: 'https://data.austintexas.gov/permit/1',
  city: 'Austin',
  state: 'TX',
  contacts: [{ role: 'contractor', name: 'Ontivity LLC', city: 'Austin', state: 'TX' }],
};
const violation: ActInput = {
  id: 4,
  source: 'socrata-austin-violations',
  kind: 'civic',
  subtype: 'violation',
  title: 'Code violation in Austin: overgrown yard',
  summary: '3500 block of MCNEIL DR | Overgrown yard',
  city: 'Austin',
  state: 'TX',
  place: 'Austin, TX',
};

describe('switch', () => {
  it('is off unless 1, true, on or yes', () => {
    for (const v of [undefined, '', '0', 'off', 'false', 'no', 'enabled']) expect(actOnCardEnabled({ HOLLER_ACT_ON_CARD: v })).toBe(false);
    for (const v of ['1', 'true', 'ON', ' yes ']) expect(actOnCardEnabled({ HOLLER_ACT_ON_CARD: v })).toBe(true);
  });
});

describe('next step per card kind', () => {
  it('bid: register with the buyer (free), due countdown, notice link and calendar', () => {
    const c = actCardFor(bid, NOW, 'en')!;
    expect(c.kind).toBe('bid');
    expect(c.line).toBe('Register as a vendor with Gwinnett County Purchasing (free), then submit the way the notice says.');
    expect(c.countdown).toBe('Due in 3 days.');
    expect(c.primary).toEqual({ href: 'https://www.gwinnettcounty.com/bids/RP018-26', label: 'Open the bid notice', external: true });
    expect(c.secondary?.label).toBe('Add to calendar');
    expect(c.secondary?.href).toMatch(/^https:\/\/calendar\.google\.com\/calendar\/render\?action=TEMPLATE&text=.*&dates=20261203%2F20261204/);
    expect(c.message).toBeNull();
  });
  it('bid: SAM.gov, a buyer from the contacts, and no buyer at all', () => {
    expect(actCardFor({ ...bid, source: 'sam-gov', bidBuyer: null }, NOW, 'en')!.line).toBe('Register on SAM.gov (free), then submit the way the notice says.');
    expect(actCardFor({ ...bid, bidBuyer: null, contacts: [{ role: 'buyer', name: 'City of Marietta' }] }, NOW, 'en')!.line).toContain('with City of Marietta (free)');
    expect(actCardFor({ ...bid, bidBuyer: null }, NOW, 'en')!.line).toBe("Register on the buyer's vendor portal (free), then submit the way the notice says.");
  });
  it('bid: countdown words and no calendar without a due date or after it', () => {
    expect(dueCountdown('2026-11-30', NOW, 'en')).toBe('Due today.');
    expect(dueCountdown('2026-12-01', NOW, 'en')).toBe('Due tomorrow.');
    expect(dueCountdown('2026-11-29', NOW, 'en')).toBeNull();
    expect(dueCountdown(null, NOW, 'en')).toBeNull();
    const none = actCardFor({ ...bid, dueDate: null, expiresAt: null }, NOW, 'en')!;
    expect(none.countdown).toBeNull();
    expect(none.secondary).toBeNull();
    // No trustworthy notice link: no main button, never a made-up one.
    expect(actCardFor({ ...bid, url: 'javascript:alert(1)' }, NOW, 'en')!.primary).toBeNull();
  });
  it('permit naming a business: the builder line, a web search of name and town, copy a short message', () => {
    const c = actCardFor(permitNamed, NOW, 'en')!;
    expect(c.kind).toBe('permit_named');
    expect(c.line).toBe('The builder is named. Offer your service this week, before they hire.');
    expect(c.primary).toEqual({ href: 'https://www.google.com/search?q=Ontivity%20LLC%20Austin%20TX', label: 'Search the builder', external: true });
    expect(c.message).toEqual({ name: 'Ontivity LLC', label: 'Copy a short message' });
  });
  it('permit without a business: neutral line, the public permit', () => {
    const c = actCardFor({ ...permitNamed, contacts: [{ role: 'site', name: '', address: '1601 W 10TH ST' }] }, NOW, 'en')!;
    expect(c.kind).toBe('permit');
    expect(c.line).toBe('Open the public permit to see the work and where it is.');
    expect(c.primary).toEqual({ href: 'https://data.austintexas.gov/permit/1', label: 'Open the public permit', external: true });
    expect(c.message).toBeNull();
  });
  it('code violation: owner cited on the block, hanger for this card; block only, never a house number', () => {
    const c = actCardFor(violation, NOW, 'en')!;
    expect(c.line).toBe('Owner cited on the 3500 block of Mcneil Dr. Leave a door hanger this week.');
    expect(c.primary).toEqual({ href: '/app/lists/door-hanger?match=4', label: 'Print hanger for this block', external: false });
    // A record without a hundred-block (only a town): no place is made up.
    expect(actCardFor({ ...violation, summary: 'Overgrown yard' }, NOW, 'en')!.line).toBe('Owner cited on this block. Leave a door hanger this week.');
  });
  it('a 311 request is "reported to the city", never "owner cited"', () => {
    const c = actCardFor({ ...violation, source: 'socrata-chicago-311', subtype: '311', title: '311 request in Chicago: tree trim', summary: '2100 block of N HALSTED ST | Tree trim' }, NOW, 'en')!;
    expect(c.kind).toBe('311');
    expect(c.line).toBe('Reported to the city on the 2100 block of N Halsted St. Leave a door hanger this week.');
    expect(c.line).not.toMatch(/cited/);
  });
  it('storm: damage only when the report names it, and then as not confirmed; list or storm hanger', () => {
    const hail: ActInput = { id: 6, source: 'spc', kind: 'report', title: 'Hail report near Marietta', summary: '1.25 inch hail. 2 ESE Marietta.' };
    expect(actCardFor(hail, NOW, 'en')!.line).toBe('A storm was reported here. Homes nearby may need checks.');
    expect(actCardFor(hail, NOW, 'en')!.primary).toEqual({ href: '/app/lists/door-hanger?storm=1&match=6', label: 'Print a storm door hanger', external: false });
    expect(actCardFor({ ...hail, listLink: { href: '/app/lists/storm?id=106' } }, NOW, 'en')!.primary).toEqual({ href: '/app/lists/storm?id=106', label: 'Storm address list', external: false });
    const wind = actCardFor({ ...hail, title: 'Wind damage report near Marietta', summary: 'Trees down on homes.' }, NOW, 'en')!;
    expect(wind.line).toBe('The storm report mentions damage here (not confirmed). Homes nearby may need checks.');
    expect(actCardFor({ id: 7, source: 'nws', kind: 'alert', title: 'Severe Thunderstorm Warning for Cobb County' }, NOW, 'en')!.line).toBe('A storm alert covers this area. Homes may need checks once it passes.');
  });
  it('people asking, resident requests and other records keep only the three states', () => {
    expect(actCardFor({ id: 8, source: 'bluesky', kind: 'ask', title: 'Anyone know a roofer?' }, NOW, 'en')).toBeNull();
    expect(actCardFor({ id: 9, source: 'holler-request', kind: 'ask', title: 'Need a plumber' }, NOW, 'en')).toBeNull();
    expect(actKindOf({ source: 'socrata-nyc-sales', kind: 'civic', subtype: 'sale', title: 'Home sold in Brooklyn' })).toBeNull();
    expect(actKindOf({ source: 'socrata-sf-business', kind: 'civic', subtype: 'business', title: 'New business licence' })).toBeNull();
  });
  it('Spanish twins on every kind', () => {
    expect(actCardFor(bid, NOW, 'es')!.line).toBe('Regístrese como proveedor con Gwinnett County Purchasing (es gratis) y luego presente su oferta como indica el aviso.');
    expect(actCardFor(bid, NOW, 'es')!.countdown).toBe('Vence en 3 días.');
    expect(actCardFor(permitNamed, NOW, 'es')!.primary?.label).toBe('Buscar al constructor');
    expect(actCardFor(violation, NOW, 'es')!.line).toMatch(/^Hay una infracción del dueño en la cuadra 3500 de Mcneil Dr\./);
  });
  it('a permit never gets a block from blockOf (its exact address is not a block)', () => {
    expect(blockOf({ ...permitNamed, place: 'Austin, TX' }, 'en')).toBeNull();
  });
});

describe('"I\'m on it" cards first', () => {
  it('moves saved cards up and keeps the order inside each part', () => {
    const rows = [{ id: 1, status: 'new' }, { id: 2, status: 'saved' }, { id: 3, status: 'done' }, { id: 4, status: 'saved' }, { id: 5, status: 'new' }];
    expect(onItFirst(rows).map((r) => r.id)).toEqual([2, 4, 1, 3, 5]);
  });
});

describe('copy rules', () => {
  const BANNED = [/\bleads?\b/i, /guarantee/i, /you(?:'ll| will) win/i, /they need you/i, /knock doors/i, /canvass/i, /—/];
  it('English: no banned word or em dash; damage only with "not confirmed"', () => {
    for (const [k, v] of Object.entries(EN_ACT)) {
      for (const re of BANNED) expect(re.test(v), `${k}: ${re}`).toBe(false);
      if (/\bdamage/i.test(v)) expect(v, k).toMatch(/not confirmed/);
    }
  });
  it('Spanish: same keys, same placeholders, no wording problem', () => {
    expect(Object.keys(ES_ACT).sort()).toEqual(Object.keys(EN_ACT).sort());
    const ph = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    for (const k of Object.keys(EN_ACT) as Array<keyof typeof EN_ACT>) {
      expect(ph(ES_ACT[k]), k).toEqual(ph(EN_ACT[k]));
      expect(spanishProblems(ES_ACT[k]), k).toEqual([]);
      expect(ES_ACT[k], k).not.toContain('—');
    }
  });
});
