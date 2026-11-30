import { describe, expect, it } from 'vitest';
import { matchSource } from '@/lib/signals/bid-inbox/match';
import { findLinks } from '@/lib/signals/bid-inbox/text';

const m = (o: { fromDomain?: string | null; subject?: string; text?: string }) => {
  const text = o.text ?? '';
  return matchSource({ fromDomain: o.fromDomain ?? null, subject: o.subject ?? '', text, links: findLinks(text) });
};
const id = (r: ReturnType<typeof m>) => (r.status === 'unmatched' ? null : r.source.id);
const hint = (r: ReturnType<typeof m>) => (r.status === 'unmatched' ? (r.hint?.id ?? null) : null);

describe('matching an alert to a government', () => {
  it('by a link on the government\'s own host', () => {
    const r = m({ text: 'Bid https://www.mariettaga.gov/Bids.aspx?bidID=412' });
    expect(id(r)).toBe('marietta-ga');
    expect(r.status).toBe('matched');
  });

  it('by the sender domain (a subdomain counts)', () => {
    expect(id(m({ fromDomain: 'mail.cityofbowie.org', text: 'hello' }))).toBe('bowie-md');
  });

  it('a name in the subject alone NEVER matches: it is only a hint on an unmatched e-mail (anyone can write a name)', () => {
    const r = m({ subject: 'Bid Postings - Town of Braintree' });
    expect(r.status).toBe('unmatched');
    expect(hint(r)).toBe('braintree-ma');
    // The forged-alert case of the review: a random sender with only "Marietta" in the subject.
    const forged = m({ fromDomain: 'random.example', subject: 'Bid Postings Marietta', text: 'Bid Title: Roof\nhttps://marietta-bids.example-evil.com/x' });
    expect(forged.status).toBe('unmatched');
    expect(hint(forged)).toBe('marietta-ga');
  });

  it('a name still ranks governments that already have a link or sender signal', () => {
    expect(id(m({ subject: 'Marietta bids', fromDomain: 'mariettaga.gov' }))).toBe('marietta-ga');
  });

  it('a name only in the body is a mention, not a match', () => {
    expect(m({ subject: 'Bid Postings', text: 'Forwarded by a friend in Marietta' }).status).toBe('unmatched');
  });

  it('a shared host names a government only with its own path: OpenGov portals and the Watertown list', () => {
    expect(id(m({ text: 'https://procurement.opengov.com/portal/apopka/projects/1' }))).toBe('apopka-fl');
    expect(id(m({ text: 'https://procurement.opengov.com/portal/orlando/projects/9' }))).toBe('orlando-fl');
    expect(id(m({ text: 'https://procurement.opengov.com/portal/nobody-we-know/projects/9' }))).toBeNull();
    expect(id(m({ text: 'https://notifications.civicplus.com/ma-watertown/lists' }))).toBe('watertown-ma');
    expect(id(m({ text: 'https://notifications.civicplus.com/tx-somewhere/lists' }))).toBeNull();
  });

  it('a sender on civicplus.com alone is no match', () => {
    expect(id(m({ fromDomain: 'civicplus.com', text: 'Bid Postings' }))).toBeNull();
  });

  it('the longer name wins: Newport News is not Newport, Boston Public Schools is not Boston', () => {
    expect(hint(m({ subject: 'Newport News bid postings' }))).toBe('newport-news-va');
    expect(hint(m({ subject: 'Newport bid postings' }))).toBe('newport-ky');
    expect(id(m({ subject: 'Boston Public Schools bid', text: 'https://www.boston.gov/bid-listings/x' }))).toBe('boston-public-schools-ma');
  });

  it('boston.gov with no name is ambiguous between the city and the schools', () => {
    const r = m({ fromDomain: 'boston.gov', text: 'https://www.boston.gov/bid-listings/roof' });
    expect(r.status).toBe('ambiguous');
    if (r.status === 'ambiguous') expect(r.candidates.map((c) => c.id).sort()).toEqual(['boston-ma', 'boston-public-schools-ma']);
  });

  it('a link beats a sender beats a name: a link to one government in mail that names another', () => {
    const r = m({ subject: 'Bid Postings - City of Marietta', text: 'https://www.norcrossga.net/Bids.aspx?bidID=3' });
    expect(id(r)).toBe('norcross-ga');
  });

  it('no signal, no match', () => {
    expect(m({ fromDomain: 'example.org', subject: 'Hello', text: 'https://example.org/x' }).status).toBe('unmatched');
  });
});
