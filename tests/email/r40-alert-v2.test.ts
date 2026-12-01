// Round 40: the redesigned alert email (HOLLER_ALERT_CARDS_V2), run through the REAL notify route over real records (tests/email/r40-harness.ts),
// for every stage x plan x switch combination, plus the design rules one by one.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadFixtures, PROFILES, runNotify, type FixtureMatch, type ScenarioProfile } from './r40-harness';
import { alertCardsV2Enabled, alertProTimingEnabled, weeklyRecapEnabled } from '@/lib/email/alert-switches';
import { alertLayout, alertSubject, bidTitle, cardActions, distanceText, renderAlertV2, sinceWords, tidyCaps, trialDayOf, type AlertV2Item } from '@/lib/email/alert-v2';
import { itemExtras, memberAreaPoints } from '@/lib/email/alert-v2-data';
import { EN_ALERTS } from '@/lib/i18n/en-alerts';
import { ES_ALERTS } from '@/lib/i18n/es-alerts';
import { spanishProblems } from '@/lib/i18n/rules';

const fx = loadFixtures();
const ON = { HOLLER_ALERT_CARDS_V2: '1' };
const NOW = fx.now; // 2026-12-01T12:20Z: 7:20am in Marietta (New York time), 6:20am in Austin and Chicago

// The wording rules (tests/signals/ship-banned-words.test.ts BANNED, plus the round 40 brief's own list).
const BANNED: RegExp[] = [/\bleads?\b/i, /they need you/i, /you(?:'ll| will) win/i, /guarantee[ds]?\b/i, /official records?\b/i, /\bwill need\b/i, /knock doors/i, /canvass/i, /—/];

/** The member's own words in an email: record titles and summaries removed (a city's text can say anything). */
function ownWords(text: string, matches: FixtureMatch[]): string {
  let out = text;
  for (const m of matches) for (const v of [m.signal.title, m.signal.summary]) if (typeof v === 'string' && v) out = out.split(v).join(' ');
  return out;
}

const pro = (p: ScenarioProfile, extra: Partial<ScenarioProfile> = {}): ScenarioProfile => ({ ...p, plan: 'pro', subscription_status: 'active', trial_ends_at: null, ...extra });
const later = (p: ScenarioProfile): ScenarioProfile => ({ ...p, last_notified_at: '2026-11-30T21:00:00Z' });
const first = (p: ScenarioProfile): ScenarioProfile => ({ ...p, last_notified_at: null });

afterEach(() => vi.restoreAllMocks());

describe('switches', () => {
  it('are off unless 1, true, on or yes', () => {
    for (const v of [undefined, '', '0', 'off', 'no', 'false', 'enabled']) {
      expect(alertCardsV2Enabled({ HOLLER_ALERT_CARDS_V2: v })).toBe(false);
      expect(alertProTimingEnabled({ HOLLER_ALERT_PRO_TIMING: v })).toBe(false);
      expect(weeklyRecapEnabled({ HOLLER_WEEKLY_RECAP: v })).toBe(false);
    }
    for (const v of ['1', 'true', 'ON', ' yes ']) {
      expect(alertCardsV2Enabled({ HOLLER_ALERT_CARDS_V2: v })).toBe(true);
      expect(alertProTimingEnabled({ HOLLER_ALERT_PRO_TIMING: v })).toBe(true);
      expect(weeklyRecapEnabled({ HOLLER_WEEKLY_RECAP: v })).toBe(true);
    }
  });
});

// ---- every stage x plan x switch combination, through the route -------------------------------------------------------------------

const STAGES = ['first', 'later'] as const;
const PLANS = ['solo', 'pro'] as const;
const SWITCHES: Array<[string, Record<string, string>]> = [
  ['cards off', {}],
  ['cards on', ON],
  ['cards off, timing on', { HOLLER_ALERT_PRO_TIMING: '1' }],
  ['cards on, timing on', { ...ON, HOLLER_ALERT_PRO_TIMING: '1' }],
  ['cards on, timing on, recap on', { ...ON, HOLLER_ALERT_PRO_TIMING: '1', HOLLER_WEEKLY_RECAP: '1' }],
];

describe('stage x plan x switch: Marietta roofer (bids, 7:20am local, so a Solo batch window is open)', () => {
  for (const stage of STAGES) {
    for (const plan of PLANS) {
      for (const [name, env] of SWITCHES) {
        it(`${stage} alert, ${plan}, ${name}`, async () => {
          const base = stage === 'first' ? first(PROFILES.a) : later(PROFILES.a);
          const p = plan === 'pro' ? pro(base, { extra_areas: [{ zip: '30043', city: 'Lawrenceville', state: 'GA', lat: 34.0018, lon: -84.0068 }] }) : base;
          const log = await runNotify({ matches: fx.a, profiles: [p], now: NOW, env, notifiedMatches: [] });
          expect(log.emails).toHaveLength(1);
          const e = log.emails[0];
          if (!env.HOLLER_ALERT_CARDS_V2) {
            expect(e.subject).toBe('Open bid in Gwinnett County: Gwinnett… (+1 more)');
            expect(e.text).not.toContain('YOUR FIRST HOLLER ALERT');
            return;
          }
          expect(e.subject).toBe('Roofing bid due Thu: Fire Station #18 Roof Replacement');
          expect(e.subject).not.toMatch(/\(\+\d+ more\)|…/);
          if (stage === 'first') {
            expect(e.text).toContain('YOUR FIRST HOLLER ALERT');
            expect(e.text).toContain('How to use this:');
            expect(e.html).toContain('How to use this:');
          } else {
            expect(e.text).toContain('NEW SINCE YESTERDAY · 2 ALERTS');
            expect(e.text).not.toContain('How to use this:');
            expect(e.text).toContain('Nothing else new near 30060 since yesterday.');
          }
          // Trial day in the footer only while trialing (Solo here is a trial; Pro is paid).
          if (plan === 'solo') expect(e.text).toContain('Trial day 3 of 30.');
          else expect(e.text).not.toContain('Trial day');
          // Pro with two areas: the area tag. Solo: never, and never an "Also in" line (not computable from stored data).
          if (plan === 'pro') expect(e.text).toContain('OPEN BID · DUE DEC 3 [AREA: LAWRENCEVILLE]');
          else expect(e.text).not.toContain('AREA:');
          expect(e.text).not.toMatch(/Also in /);
          // Batching says so in the how-to box for Solo only.
          if (stage === 'first' && plan === 'solo' && env.HOLLER_ALERT_PRO_TIMING) expect(e.text).toContain('at 7am and 4pm your time');
          if (stage === 'first' && plan === 'pro') expect(e.text).toContain('at most one an hour');
          if (stage === 'first' && env.HOLLER_WEEKLY_RECAP) expect(e.text).toContain('Mondays bring a short recap.');
          // County-wide bid, with the reason, measured from the nearest area: Marietta is 32 mi from the county's stand-in point (past the
          // 25 mi radius); Pro's second area, Lawrenceville, is inside the county.
          if (plan === 'solo') {
            expect(e.text).toContain('about 32 mi · county-wide');
            expect(e.text).toContain('Why you got it:');
          } else {
            expect(e.text).toMatch(/· about \d mi\n/);
            expect(e.text).not.toContain('county-wide');
          }
          expect(e.text).toContain('A bid listing does not say who will win.');
          for (const re of BANNED) expect(ownWords(e.text, fx.a)).not.toMatch(re);
        });
      }
    }
  }
});

describe('stage x plan x switch: Austin landscaper (6:20am local: outside a Solo batch window)', () => {
  for (const plan of PLANS) {
    for (const [name, env] of SWITCHES) {
      it(`first alert, ${plan}, ${name}`, async () => {
        const p = plan === 'pro' ? pro(PROFILES.d) : PROFILES.d;
        const log = await runNotify({ matches: fx.d, profiles: [p], now: NOW, env, contacts: fx.contacts });
        const held = !!env.HOLLER_ALERT_PRO_TIMING && plan === 'solo';
        expect(log.emails).toHaveLength(held ? 0 : 1);
        if (held) {
          // Nothing marked notified: the matches wait for the 7am batch.
          expect(log.writes.filter((w) => w.startsWith('holler_matches update'))).toEqual([]);
          expect((log.json.batch as { deferred: number }).deferred).toBe(1);
          return;
        }
        if (env.HOLLER_ALERT_PRO_TIMING) expect(log.json.batch).toEqual({ deferred: 0, sent_in_window: 0 });
        else expect(log.json.batch).toBeUndefined();
        if (!env.HOLLER_ALERT_CARDS_V2) return;
        const e = log.emails[0];
        expect(e.subject).toBe('New construction permit: 1601 W 10th St, Austin');
        expect(e.text).toContain('25 new builds near you that may need a yard');
        expect(e.text).toContain('Search the builder online: https://www.google.com/search?q=Ontivity%20LLC%20Austin%20TX');
        expect(e.text).toContain('A permit says work is planned; it does not say who will be hired.');
      });
    }
  }
});

// ---- design rules -----------------------------------------------------------------------------------------------------------------------

describe('design rules (cards on)', () => {
  it('at most 2 full cards per kind; the rest is one line of places and "See all N" to the matches page (no invented route)', async () => {
    const log = await runNotify({ matches: fx.d, profiles: [PROFILES.d], now: NOW, env: ON, contacts: fx.contacts });
    const e = log.emails[0];
    expect((e.text.match(/^NEW (CONSTRUCTION|HOME) PERMIT$/gm) ?? []).length).toBe(2);
    expect(e.text).toContain('23 more building permits');
    expect(e.text).toContain('See all 25 on your matches page: https://localholler.com/app');
    // Every link is https and either our own app route, a record's source, or a web search / map / calendar link.
    for (const href of [...e.html.matchAll(/href="([^"]+)"/g)].map((m) => m[1].replace(/&amp;/g, '&'))) {
      expect(href).toMatch(/^(https:\/\/localholler\.com\/(app(\/settings|\/lists\/door-hanger(\?storm=1)?|#card-\d+)?|api\/cron\/notify\/unsubscribe\?t=)|https:\/\/www\.google\.com\/(search|maps\/search\/)|https:\/\/calendar\.google\.com\/|https:\/\/data\.austintexas\.gov\/|mailto:)/);
    }
  });

  it('one primary button and at most one secondary on every card', async () => {
    const log = await runNotify({ matches: [...fx.d, ...fx.b.map((m) => ({ ...m, id: m.id + 500, user_id: 'd' }))], profiles: [PROFILES.d], now: NOW, env: ON, contacts: fx.contacts });
    const html = log.emails[0].html;
    const cards = html.split('role="listitem"').slice(1);
    expect(cards.length).toBeGreaterThan(0);
    for (const c of cards) expect((c.match(/class="h-btn"/g) ?? []).length).toBeLessThanOrEqual(2);
  });

  it('violations fold into one footer line when permits are in the email', async () => {
    const log = await runNotify({ matches: [...fx.d, ...fx.b.map((m) => ({ ...m, id: m.id + 500, user_id: 'd' }))], profiles: [PROFILES.d], now: NOW, env: ON, contacts: fx.contacts });
    const e = log.emails[0];
    expect(e.text).toContain('Also near you: 14 code violations.');
    expect(e.text).not.toMatch(/^CODE VIOLATION$/m);
    // The honesty line names both kinds once.
    expect(e.text.match(/A permit says work is planned/g)).toHaveLength(1);
    expect(e.text.match(/A violation or a failed inspection is on the record/g)).toHaveLength(1);
  });

  it('violations alone: cards with the block (never an exact address), the card first and the door hanger second', async () => {
    const log = await runNotify({ matches: fx.b, profiles: [PROFILES.b], now: NOW, env: ON });
    const e = log.emails[0];
    expect(e.subject).toBe('Code violation: 8900 block of Schick Road');
    expect(e.text).toContain('14 new code violations near 78701');
    expect(e.text).toContain('8900 block of Schick Road\nTrash or debris and overgrown yard\nOpen this card: https://localholler.com/app#card-1000\nPrint a door hanger: https://localholler.com/app/lists/door-hanger');
    expect(e.text).toContain('12.3 mi');
    // No house number anywhere: every violation place is a hundred-block.
    expect(e.text).not.toMatch(/\b\d{2,5} (?!block\b)[A-Za-z]{3,} (ROAD|DRIVE|STREET|Road|Drive|Street)\b/);
  });

  it('later alert: a still-open bid from an earlier alert shrinks to one line; a closed one is not shown', async () => {
    const open = fx.a[1];
    const closed = { ...fx.a[0], id: 9, signal: { ...fx.a[0].signal, id: 1, dueDate: '2026-11-20', expires_at: '2026-11-20T23:00:00Z' } };
    const log = await runNotify({ matches: [fx.a[0]], profiles: [later(PROFILES.a)], now: NOW, env: ON, notifiedMatches: [open, closed], emailedSignals: [open.signal.id as number, 1] });
    const e = log.emails[0];
    expect(e.text).toContain('NEW SINCE YESTERDAY · 1 ALERT');
    expect(e.text).toContain('An open bid near you, 3 days left');
    expect(e.text).toContain('Still open from an earlier alert: Lime Building Roof Replacement at Yellow River Water Reclamation Facility (Due Dec 17)');
    expect(e.text.match(/Still open from an earlier alert/g)).toHaveLength(1);
    expect(e.text).toContain('Nothing else new near 30060 since yesterday.');
  });

  it('review P2-2: a still-open bid that was never emailed (no emailed_at in holler_alert_log) is not "from an earlier alert"', async () => {
    const log = await runNotify({ matches: [fx.a[0]], profiles: [later(PROFILES.a)], now: NOW, env: ON, notifiedMatches: [fx.a[1]], emailedSignals: [] });
    expect(log.emails[0].text).not.toContain('Still open');
    expect(log.reads.some((r) => r.startsWith('holler_alert_log | signal_id |') && r.includes('not:emailed_at=is=null'))).toBe(true);
  });

  it('review P2-2 probe: a held (alert_hold background) bid never comes back as "from an earlier alert"', async () => {
    const held = { ...fx.a[1], alert_hold: 'background' };
    const log = await runNotify({ matches: [fx.a[0]], profiles: [later(PROFILES.a)], now: NOW, env: ON, notifiedMatches: [held], emailedSignals: [fx.a[1].signal.id as number] });
    expect(log.emails[0].text).not.toContain('Still open');
  });

  it('first alert reads no earlier matches at all', async () => {
    const log = await runNotify({ matches: fx.a, profiles: [first(PROFILES.a)], now: NOW, env: ON, notifiedMatches: [fx.a[1]] });
    expect(log.reads.some((r) => r.includes('eq:notified=true'))).toBe(false);
    expect(log.emails[0].text).not.toContain('Still open');
  });

  it('Pro: keyword-watch matches get their own block', async () => {
    // The Lime bid with its trade tags cleared stands in for a record only a keyword watch matched.
    const kw = { ...fx.a[1], signal: { ...fx.a[1].signal, categories: [] } };
    const p = pro(later(PROFILES.a), { keywords: ['roof replacement'] });
    const log = await runNotify({ matches: [fx.a[0], kw], profiles: [p], now: NOW, env: ON });
    const e = log.emails[0];
    expect(e.text).toContain('Your keyword watch: "roof replacement"');
    expect(e.text).toContain('An open bid near you, 3 days left');
    expect(e.text.match(/^OPEN BID · DUE/gm)).toHaveLength(1);
  });

  it('Spanish twin: every new string, no wording problem, no em dash', async () => {
    const log = await runNotify({ matches: [...fx.d, ...fx.b.map((m) => ({ ...m, id: m.id + 500, user_id: 'd' }))], profiles: [{ ...PROFILES.d, language: 'es' }], now: NOW, env: ON, contacts: fx.contacts });
    const e = log.emails[0];
    expect(e.text).toContain('SU PRIMERA ALERTA DE HOLLER');
    expect(e.text).toContain('obras nuevas cerca de usted que podrían necesitar jardín');
    expect(e.text).toContain('También cerca de usted: 14 infracciones de código.');
    expect(e.text).not.toMatch(/How to use|Trial day|See all|Search the builder/);
    expect(spanishProblems(ownWords(e.text, [...fx.d, ...fx.b]))).toEqual([]);
  });

  it('makes no network call while rendering (no fetch from the route with the switch on)', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    await runNotify({ matches: fx.d, profiles: [PROFILES.d], now: NOW, env: ON, contacts: fx.contacts });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('a failed area read only leaves the distance-free parts out; the email still goes', async () => {
    const log = await runNotify({ matches: fx.a, profiles: [PROFILES.a], now: NOW, env: ON, failColumns: /radius_mi/ });
    expect(log.emails).toHaveLength(1);
    expect(log.emails[0].text).not.toContain('county-wide');
    expect(log.emails[0].text).toContain('Fire Station #18 Roof Replacement');
  });
});

// ---- pure helpers -----------------------------------------------------------------------------------------------------------------------

describe('pure helpers', () => {
  const now = new Date(NOW);
  const bid = (over: Partial<AlertV2Item> = {}): AlertV2Item => ({ kind: 'civic', source: 'bids-gwinnett', subtype: 'bid', title: 'Open bid in Gwinnett County: Gwinnett County Fire Station #18 Roof Replacement Project', occurredAt: '2026-11-25T00:00:00Z', sourceUrl: 'https://example.gov/bid.pdf', label: 'act_now', dueDate: '2026-12-03', matchId: 5, ...over });

  it('bid title drops "Open bid in <place>:", the place repeated in front and "Project"', () => {
    expect(bidTitle(bid(), 'en')).toBe('Fire Station #18 Roof Replacement');
  });

  it('distance: one decimal; "about N mi" for a stand-in; county-wide past the radius', () => {
    expect(distanceText({ ...bid(), distanceMi: 1.25 }, 'en')).toBe('1.3 mi');
    expect(distanceText({ ...bid(), approxMi: 35, countyWide: true }, 'en')).toBe('about 35 mi · county-wide');
    expect(distanceText({ ...bid(), distanceMi: 4.06 }, 'es')).toBe('4,1 millas');
    const areas = memberAreaPoints({ user_id: 'x', zip: '30060', city: 'Marietta', state: 'GA', lat: 33.9526, lon: -84.5499, radius_mi: 25, extra_areas: null, keywords: null }, 'starter');
    expect(itemExtras({ lat: 33.96, lon: -84.02, source: 'bids-gwinnett' }, null, { areas, radiusMi: 25, tier: 'starter', keywords: [], trade: 'roofing' })).toMatchObject({ distanceMi: null, approxMi: 30, countyWide: true, areaTag: null });
    // A city-centre row (approxLocation only, not the reach rule) prints no distance.
    expect(itemExtras({ lat: 33.96, lon: -84.02, source: 'socrata-nyc-events' }, null, { areas, radiusMi: 25, tier: 'starter', keywords: [], trade: null })).toMatchObject({ distanceMi: null, approxMi: null, countyWide: false });
    expect(itemExtras({ lat: 33.96, lon: -84.5, source: 'x' }, 2.04, { areas, radiusMi: 25, tier: 'starter', keywords: [], trade: null }).distanceMi).toBe(2);
  });

  it('subject: the top item, short, never "(+N more)"', () => {
    const layout = alertLayout([bid(), bid({ matchId: 6, title: 'Open bid in Gwinnett County: Another Roof', dueDate: '2026-12-17' })]);
    expect(alertSubject(layout, { now, timeZone: 'America/New_York' }, 'en')).toBe('Bid due Thu: Fire Station #18 Roof Replacement');
    const far = alertLayout([bid({ dueDate: '2026-12-17', trade: 'roofing' })]);
    expect(alertSubject(far, { now, timeZone: 'America/New_York' }, 'en')).toBe('Roofing bid due Dec 17: Fire Station #18 Roof Replacement');
    const long = alertLayout([bid({ title: `Open bid in Gwinnett County: ${'Very long project name '.repeat(6)}`, dueDate: null, deadline: null })]);
    const s = alertSubject(long, { now, timeZone: 'America/New_York' }, 'en');
    expect(s.length).toBeLessThanOrEqual(70);
    expect(s).toMatch(/^Open bid: Very long/);
  });

  it('actions per kind', () => {
    const b = cardActions(bid(), 'https://h.test/app', 'en');
    expect(b.primary).toEqual({ href: 'https://example.gov/bid.pdf', label: 'Open the bid notice' });
    expect(b.secondary?.label).toBe('Add the due date to a calendar');
    const permitNoContact = cardActions({ kind: 'permit', source: 'socrata-austin-permits', subtype: 'permit', title: 'New construction permit in Austin', summary: 'Building Permit | New | 1601 W 10TH ST', place: 'Austin, TX', occurredAt: NOW, sourceUrl: 'https://data.austintexas.gov/d/x', matchId: 7 }, 'https://h.test/app', 'en');
    expect(permitNoContact.primary).toEqual({ href: 'https://data.austintexas.gov/d/x', label: 'Open the public permit' });
    expect(permitNoContact.secondary?.label).toBe('Map');
    const storm = cardActions({ kind: 'report', source: 'spc', title: 'Hail report near Round Rock, TX', occurredAt: NOW, matchId: 8 }, 'https://h.test/app', 'en');
    expect(storm).toEqual({ primary: { href: 'https://h.test/app#card-8', label: 'Open this card' }, secondary: { href: 'https://h.test/app/lists/door-hanger?storm=1', label: 'Print a storm door hanger' } });
  });

  it('headline sentence: "may need" only where the trade supports it; otherwise neutral', () => {
    const permit = (over: Partial<AlertV2Item> = {}): AlertV2Item => ({ kind: 'permit', source: 'socrata-austin-permits', subtype: 'permit', title: 'New construction permit in Austin', summary: 'Building Permit | New | 1601 W 10TH ST', place: 'Austin, TX', occurredAt: NOW, matchId: 9, label: 'coming_soon', ...over });
    const r = (trades: string[], items: AlertV2Item[]) => renderAlertV2({ businessName: 'X', items, appUrl: 'https://h.test/app', unsubscribeUrl: 'https://h.test/u', now, stage: 'first', timeZone: 'America/Chicago', homePlace: '78701', trades });
    expect(r(['landscaping'], [permit()]).text).toContain('A new build near you that may need a yard');
    expect(r(['fencing'], [permit(), permit({ matchId: 10 })]).text).toContain('2 new builds near you that may need a fence');
    expect(r(['roofing'], [permit()]).text).toContain('A new building permit near 78701');
    expect(r(['landscaping'], [permit({ title: 'Electrical permit in Austin' })]).text).toContain('A new building permit near 78701');
  });

  it('"new since" words on the member clock', () => {
    expect(sinceWords('2026-11-30T21:00:00Z', now, 'America/New_York', 'en')).toBe('yesterday');
    expect(sinceWords('2026-12-01T11:30:00Z', now, 'America/New_York', 'en')).toBe('this morning');
    expect(sinceWords('2026-11-27T21:00:00Z', now, 'America/New_York', 'en')).toBe('Nov 27');
    expect(sinceWords('2026-11-27T21:00:00Z', now, 'America/New_York', 'es')).toBe('27 nov');
  });

  it('trial day N of 30', () => {
    expect(trialDayOf({ subscription_status: 'trialing', trial_ends_at: '2026-12-31T00:00:00Z' }, now, 30)).toBe(1);
    expect(trialDayOf({ subscription_status: 'trialing', trial_ends_at: '2026-12-02T00:00:00Z' }, now, 30)).toBe(30);
    expect(trialDayOf({ subscription_status: 'active', trial_ends_at: '2026-12-31T00:00:00Z' }, now, 30)).toBeNull();
    expect(trialDayOf({ subscription_status: 'trialing', trial_ends_at: '2026-11-01T00:00:00Z' }, now, 30)).toBeNull();
  });

  it('all-caps addresses read in normal case; a city text in mixed case is kept', () => {
    expect(tidyCaps('1601 W 10TH ST')).toBe('1601 W 10th St');
    expect(tidyCaps('8900 block of SCHICK ROAD')).toBe('8900 block of Schick Road');
    expect(tidyCaps('cuadra 8900 de SCHICK ROAD')).toBe('cuadra 8900 de Schick Road');
    expect(tidyCaps('114 Kimble Lane')).toBe('114 Kimble Lane');
  });
});

describe('dictionary: the round 40 strings', () => {
  it('English: no banned word, no em dash', () => {
    for (const [k, v] of Object.entries(EN_ALERTS)) for (const re of BANNED) expect(`${k}: ${v}`).not.toMatch(re);
  });
  it('Spanish: every key, same placeholders, no wording problem', () => {
    expect(Object.keys(ES_ALERTS).sort()).toEqual(Object.keys(EN_ALERTS).sort());
    for (const [k, v] of Object.entries(EN_ALERTS)) {
      const es = (ES_ALERTS as Record<string, string>)[k];
      expect(es, k).toBeTruthy();
      expect([...es.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort(), k).toEqual([...v.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort());
      expect(spanishProblems(es), `${k}: ${es}`).toEqual([]);
    }
  });
});
