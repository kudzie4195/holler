import { describe, expect, it, vi } from 'vitest';
import { evaluateDraft } from '@/lib/signals/bid-inbox/draft';
import type { ParseContext } from '@/lib/signals/bid-inbox/extract';
import { findDates, findDue } from '@/lib/signals/bid-inbox/extract';
import { bodyText } from '@/lib/signals/bid-inbox/ingest';
import { matchSource } from '@/lib/signals/bid-inbox/match';
import { parseAlert } from '@/lib/signals/bid-inbox/parsers';
import { parseGeneric } from '@/lib/signals/bid-inbox/parsers/generic';
import { findLinks, senderDomain } from '@/lib/signals/bid-inbox/text';
import { buildManualBid } from '@/lib/signals/manual-bids/record';
import { FIXTURES, type Fixture } from './fixtures';

vi.mock('server-only', () => ({}));

const NOW = new Date('2026-11-29T15:00:00Z');

function run(f: Fixture, auth: 'pass' | 'fail' | 'unknown' = 'pass') {
  const text = bodyText({ text: f.text ?? '', html: f.html ?? null });
  const match = matchSource({ fromDomain: senderDomain(f.from), subject: f.subject, text, links: findLinks(text) });
  const source = match.status === 'unmatched' ? null : match.source;
  const own = source ? [source.bidHost, source.signupHost].filter((h): h is string => !!h) : [];
  const ctx: ParseContext = { subject: f.subject, text, agency: source?.agency ?? '', ownHosts: own };
  const parsed = parseAlert(ctx, source);
  const hint = match.status === 'unmatched' ? match.hint : null;
  const drafts = parsed.items.map((i) => evaluateDraft(i, source, { ambiguous: match.status === 'ambiguous', ambiguousNames: match.status === 'ambiguous' ? match.candidates.map((c) => c.government) : [], now: NOW, auth, hint }));
  return { text, match, source, parsed, drafts };
}

describe('dates', () => {
  it('reads the written forms with and without a time, and refuses impossible days', () => {
    expect(findDates('Closes 12/10/2026 2:00 PM')[0].value).toBe('2026-12-10 14:00');
    expect(findDates('Due December 15, 2026 at 11:00 AM')[0].value).toBe('2026-12-15 11:00');
    expect(findDates('on 2027-01-08')[0].value).toBe('2027-01-08');
    expect(findDates('15 Dec 2026 at noon')[0].value).toBe('2026-12-15 12:00');
    expect(findDates('12/10/26')[0].value).toBe('2026-12-10');
    expect(findDates('2/31/2026')).toEqual([]);
    expect(findDates('13/40/2026')).toEqual([]);
  });
  it('takes the date after a closing or due word, never a posted date', () => {
    expect(findDue('Posted: 11/20/2026\nClosing Date: 12/10/2026 2:00 PM')).toBe('2026-12-10 14:00');
    expect(findDue('Posted: 11/20/2026')).toBe('');
    expect(findDue('Proposal Due Date: December 18, 2026 at 3:00 PM')).toBe('2026-12-18 15:00');
    expect(findDue('Bids due 12/15/2026 at 2:00 PM')).toBe('2026-12-15 14:00');
  });
});

describe('CivicPlus Bid Postings (invented fixtures)', () => {
  it('reads one bid from a plain text alert, and ignores the subscription links', () => {
    const r = run(FIXTURES.civicplusMarietta);
    expect(r.source?.id).toBe('marietta-ga');
    expect(r.parsed.parser).toBe('civicplus');
    expect(r.parsed.items).toHaveLength(1);
    expect(r.parsed.items[0]).toMatchObject({ title: 'Roof Replacement at Fire Station 3', url: 'https://www.mariettaga.gov/Bids.aspx?bidID=412', dueDate: '2026-12-10 14:00', solicitationId: '26-014' });
    expect(r.drafts[0].status).toBe('parsed');
    expect(r.drafts[0].fields).toMatchObject({ agency: 'City of Marietta', place: '30060' });
  });

  it('reads three bids from an HTML digest, each with its own link, number and closing date', () => {
    const r = run(FIXTURES.civicplusDouglasHtml);
    expect(r.source?.id).toBe('douglas-county-ga');
    expect(r.parsed.items.map((i) => [i.title, i.url, i.dueDate, i.solicitationId])).toEqual([
      ['Roof Replacement at Douglas County Library', 'https://douglascountyga.gov/Bids.aspx?bidID=88', '2026-12-15 11:00', 'ITB 26-31'],
      ['Parking Lot Paving and Striping at Library', 'https://douglascountyga.gov/Bids.aspx?bidID=89', '2026-12-17 15:00', 'ITB 26-32'],
      ['Janitorial Services for County Buildings', 'https://douglascountyga.gov/Bids.aspx?bidID=90', '2027-01-08', ''],
    ]);
  });

  it('refuses a Bonfire bid (terms), keeps the e-mail as a rejected row', () => {
    const r = run(FIXTURES.civicplusBonfire);
    const bonfire = r.drafts.find((d) => d.fields.url.includes('bonfirehub'));
    expect(bonfire).toBeUndefined(); // the Bonfire link is not the bid page; the agency's own Bids.aspx link is
    expect(r.drafts[0].fields.url).toBe('https://paulding.gov/Bids.aspx?bidID=301');
    // And when the ONLY bid link is on a terms-banned host the draft is rejected with the quick-add reason.
    const only = evaluateDraft({ title: 'Courthouse Annex HVAC Replacement', url: 'https://paulding.bonfirehub.com/opportunities/55012', dueDate: '2026-12-12 14:00', solicitationId: '', agency: '' }, r.source, { now: NOW });
    expect(only.status).toBe('rejected');
    expect(only.error).toMatch(/terms ban commercial use/);
  });

  it('refuses a link shortener', () => {
    const r = run(FIXTURES.civicplusShortener);
    const d = evaluateDraft({ title: 'Sidewalk Repair Program 2027', url: 'https://bit.ly/3xYzAbC', dueDate: '2026-12-20 14:00', solicitationId: '', agency: '' }, r.source, { now: NOW });
    expect(d.status).toBe('rejected');
    expect(d.error).toMatch(/shorteners are not accepted/);
  });

  it('leaves a title with a phone number empty and says so (partial), never storing the contact details', () => {
    const r = run(FIXTURES.civicplusContactInTitle);
    expect(r.drafts).toHaveLength(1);
    expect(r.drafts[0].status).toBe('partial');
    expect(r.drafts[0].fields.title).toBe('');
    expect(r.drafts[0].error).toMatch(/phone number/);
    expect(JSON.stringify(r.drafts[0].fields)).not.toMatch(/555|Mary Jones/);
  });
});

describe('OpenGov follow (invented fixtures)', () => {
  it('reads a new project: title, project link, number, due date, agency from the matched government', () => {
    const r = run(FIXTURES.opengovApopka);
    expect(r.source?.id).toBe('apopka-fl');
    expect(r.parsed.parser).toBe('opengov');
    expect(r.parsed.items[0]).toMatchObject({ title: 'Fence Replacement at Community Park', url: 'https://procurement.opengov.com/portal/apopka/projects/123456', dueDate: '2026-12-18 15:00', solicitationId: 'ITB-2026-044' });
    expect(r.drafts[0].status).toBe('parsed');
    expect(r.drafts[0].fields.agency).toBe('City of Apopka');
  });

  it('reads an award notice as an "info" item (kept and shown, never a draft)', () => {
    const r = run(FIXTURES.opengovAward);
    expect(r.parsed.skip).toBeNull();
    expect(r.parsed.items).toHaveLength(1);
    expect(r.parsed.items[0].notOpen).toMatch(/intent to award/);
    expect(r.drafts[0]).toMatchObject({ status: 'info', dedupeKey: null });
    expect(r.drafts[0].error).toMatch(/award, cancellation or result notice/);
  });
});

describe('own-site lists (invented fixtures)', () => {
  it.each([
    ['chicago', 'chicago-il', 'https://www.chicago.gov/city/en/depts/dps/supp_info/bids/boiler-replacement-library.html', 'Boiler Replacement at Public Library Branch', '2026-12-14 11:00'],
    ['dupage', 'dupage-county-il', 'https://www.dupagecounty.gov/government/departments/finance/procurement/current_bids/roofing_services_rfp.php', 'Roofing Services Request for Proposals', '2027-01-06 14:00'],
    ['bostonCity', 'boston-ma', 'https://www.boston.gov/bid-listings/street-lighting-replacement-package-4', 'Street Lighting Replacement Package 4', '2026-12-16 14:00'],
    ['bostonSchools', 'boston-public-schools-ma', 'https://www.boston.gov/bid-listings/window-replacement-elementary-school', 'Window Replacement at Elementary School', '2026-12-18 14:00'],
    ['opengovOrlando', 'orlando-fl', 'https://procurement.opengov.com/portal/orlando/projects/778899', 'Fire Alarm Panel Replacement at Fire Station 7', '2026-12-22 14:00'],
    ['watertown', 'watertown-ma', 'https://www.watertown-ma.gov/Bids.aspx?bidID=140', 'Athletic Field Fence Replacement', '2026-12-17 14:00'],
  ] as const)('%s is read for %s: one bid, the right link, title and closing date, and never the sign-up page', (key, id, url, title, due) => {
    const r = run(FIXTURES[key]);
    expect(r.source?.id).toBe(id);
    expect(r.parsed.items).toHaveLength(1);
    expect(r.parsed.items[0]).toMatchObject({ url, title, dueDate: due });
    expect(r.parsed.items.every((i) => !/register_for_notifications|dpsalert|\/lists$/.test(i.url))).toBe(true);
  });

  it('a boston.gov alert that names neither Boston nor the schools is held as partial with the question', () => {
    const r = run(FIXTURES.bostonAmbiguous);
    expect(r.match.status).toBe('ambiguous');
    expect(r.drafts[0].status).toBe('partial');
    expect(r.drafts[0].error).toMatch(/Boston or Boston Public Schools/);
  });
});

describe('generic fallback and unreadable mail', () => {
  it('pulls the best link and the closing date from an unknown sender; no government means no place, so partial', () => {
    const r = run(FIXTURES.unknownSender);
    expect(r.match.status).toBe('unmatched');
    expect(r.parsed.parser).toBe('generic');
    expect(r.parsed.items[0]).toMatchObject({ url: 'https://www.example-county.gov/bids/gutter-replacement-county-garage', dueDate: '2026-12-15 14:00' });
    expect(r.drafts[0].status).toBe('partial');
    expect(r.drafts[0].error).toMatch(/No agency/);
    expect(r.drafts[0].fields.place).toBe('');
  });

  it('a newsletter with no link and no date yields no item (the e-mail is kept as unparsed by ingest)', () => {
    const r = run(FIXTURES.unreadable);
    expect(r.parsed.items).toEqual([]);
    expect(r.parsed.skip).toBeNull();
  });

  it('"no new bids" is set aside, not stored as unreadable', () => {
    const r = run(FIXTURES.nothingNew);
    expect(r.parsed.skip).toBe('nothing_new');
  });

  it('parseGeneric alone: no link and no date gives nothing; a date alone gives a link-less item', () => {
    const base = { subject: 'x', agency: '', ownHosts: [] };
    expect(parseGeneric({ ...base, text: 'nothing here' })).toEqual([]);
    expect(parseGeneric({ ...base, subject: 'Mowing contract', text: 'Closing date: 12/30/2026' })[0]).toMatchObject({ url: '', dueDate: '2026-12-30', title: 'Mowing contract' });
  });
});

describe('the same checks quick add uses', () => {
  it('a parsed draft is accepted by buildManualBid with the fields exactly as stored', () => {
    for (const key of ['civicplusMarietta', 'opengovApopka', 'chicago', 'bostonCity', 'opengovOrlando', 'dupage'] as const) {
      const r = run(FIXTURES[key]);
      const d = r.drafts[0];
      if (d.status !== 'parsed') {
        // Allowed only for a title no trade is found in: then the owner picks the trade.
        expect(d.problem, `${key}: ${d.error}`).toBe('no_trade');
        continue;
      }
      const built = buildManualBid({ ...d.fields }, { now: NOW });
      expect(built.ok, `${key}`).toBe(true);
    }
  });

  it('no phone, personal e-mail, street address or person name reaches the title or agency of any fixture draft', () => {
    for (const f of Object.values(FIXTURES)) {
      const r = run(f);
      for (const d of r.drafts) {
        const text = `${d.fields.title} | ${d.fields.agency}`;
        expect(text, f.id).not.toMatch(/@|\b\d{3}[-. )]+\d{3}[-. ]\d{4}\b|\b\d{1,5}\s+\w+\s+(?:street|st|road|rd|avenue|ave|drive|dr)\b|Mary Jones|Jane Smith/i);
      }
    }
  });

  it('a draft whose closing date has passed or is a year away is rejected like quick add refuses it', () => {
    const src = run(FIXTURES.civicplusMarietta).source;
    const base = { title: 'Roof Replacement at Fire Station 3', url: 'https://www.mariettaga.gov/Bids.aspx?bidID=1', solicitationId: '', agency: '' };
    expect(evaluateDraft({ ...base, dueDate: '2026-11-01' }, src, { now: NOW }).status).toBe('rejected');
    expect(evaluateDraft({ ...base, dueDate: '2028-01-01' }, src, { now: NOW }).status).toBe('rejected');
    expect(evaluateDraft({ ...base, dueDate: '' }, src, { now: NOW }).status).toBe('partial');
  });

  it('an http link on the government\'s own host is upgraded to https; any other http link stays refused', () => {
    const src = run(FIXTURES.civicplusMarietta).source;
    const base = { title: 'Roof Replacement at Fire Station 3', dueDate: '2026-12-10 14:00', solicitationId: '', agency: '' };
    expect(evaluateDraft({ ...base, url: 'http://www.mariettaga.gov/Bids.aspx?bidID=2' }, src, { now: NOW }).fields.url).toBe('https://www.mariettaga.gov/Bids.aspx?bidID=2');
    const other = evaluateDraft({ ...base, url: 'http://elsewhere.example/bid' }, src, { now: NOW });
    expect(other.fields.url).toBe('');
    expect(other.status).toBe('partial');
  });
});
