// Round 44: the feed with HOLLER_ACT_ON_CARD on (the page passes actOn and each item's act). Server render only.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/app/app/actions', () => ({ setMatchStatus: async () => ({ ok: true }), getRequestReplyStates: async () => ({}), submitFeedback: async () => ({ ok: true }), submitOutcome: async () => ({ ok: true }) }));

import { ActMatchCard, Feed, type FeedItem } from '@/components/feed';
import { actCardFor } from '@/lib/act/next-step';
import { FEED_ITEMS } from './feed-items';

const NOW = new Date('2026-11-30T15:00:00Z');
const withAct = (items: FeedItem[], lang: 'en' | 'es' = 'en'): FeedItem[] =>
  items.map((i) => ({
    ...i,
    summary: i.summary?.replace(/\. /g, ' | ') ?? null,
    act: { card: actCardFor({ ...i, summary: i.summary?.replace(/\. /g, ' | ') ?? null, bidBuyer: i.id === 1 ? 'Gwinnett County Purchasing' : null, dueDate: i.deadline ?? null }, NOW, lang), outcome: i.id === 5 ? { outcome: 'job', valueUsd: 1800 } : null },
  }));
const render = (items: FeedItem[], lang: 'en' | 'es' = 'en') => renderToStaticMarkup(createElement(Feed, { items, cityPage: null, lang, actOn: true }));

describe('feed with the switch on', () => {
  const html = render(withAct(FEED_ITEMS));
  const card = (id: number) => {
    const start = html.indexOf(`id="card-${id}"`);
    const end = html.indexOf('</li>', start);
    return html.slice(start, end);
  };

  it('new cards: I\'m on it and Not for me; On it cards: Done and Not for me', () => {
    expect(card(1)).toContain(">I&#x27;m on it</button>");
    expect(card(1)).toContain('>Not for me</button>');
    expect(card(1)).not.toContain('>Save</button>');
    expect(card(3)).toContain('>On it</span>');
    expect(card(3)).toContain('>Done</button>');
    expect(card(3)).toContain('>Not for me</button>');
  });

  it('"Was this helpful?" is gone; a Done card asks "How did it go?" with the saved answer and amount', () => {
    expect(html).not.toContain('>Useful</button>');
    expect(html).not.toContain('Was this helpful');
    expect(html).not.toContain('Did you get work from this?');
    // Card 5 (311) is done: closed cards are hidden until "show closed", so it is drawn on its own here. Card 9 is On it: no question.
    const done = renderToStaticMarkup(createElement(ActMatchCard, { item: withAct(FEED_ITEMS)[4], onStatus: () => {}, onDraft: () => {}, lang: 'en' }));
    expect(done).toContain('How did it go?');
    expect(done).toMatch(/aria-pressed="true"[^>]*>Got the job</);
    expect(done).toContain('value="1800"');
    expect(done).toContain('About how much? (optional)');
    expect(done).toContain('Only you see this. It shapes what Holler sends you.');
    expect(done).toContain('>Move back to inbox</button>');
    expect(done).not.toContain('data-testid="act-row"');
    expect(card(9)).not.toContain('How did it go?');
    // A done card with no answer: three plain buttons, no amount field until "Got the job".
    const fresh = renderToStaticMarkup(createElement(ActMatchCard, { item: { ...withAct(FEED_ITEMS)[4], act: { card: null, outcome: null } }, onStatus: () => {}, onDraft: () => {}, lang: 'en' }));
    expect(fresh).not.toContain('aria-pressed="true"');
    expect(fresh).not.toContain('About how much?');
  });

  it('one next step per card, with the brief\'s generic next step left out on those cards', () => {
    expect(card(1)).toContain('data-kind="bid"');
    expect(card(1)).toContain('Register as a vendor with Gwinnett County Purchasing (free)');
    expect(card(1)).toContain('>Open the bid notice');
    expect(card(1)).toContain('>Add to calendar');
    expect(card(1)).not.toContain('data-testid="brief-next"');
    expect(card(2)).toContain('The builder is named. Offer your service this week, before they hire.');
    expect(card(2)).toContain('href="https://www.google.com/search?q=Ontivity%20LLC%20Austin%20TX"');
    expect(card(2)).toContain('>Copy a short message</button>');
    expect(card(4)).toContain('Owner cited on the 3500 block of Mcneil Dr.');
    expect(card(4)).toContain('href="/app/lists/door-hanger?match=4"');
    expect(card(6)).toContain('>Storm address list');
    // The list line is not printed twice when the main button is the list.
    expect(card(6)).not.toContain('data-testid="list-link"');
    // People asking: the Draft reply flow, unchanged; no next-step row.
    expect(card(7)).toContain('Redraft reply');
    expect(card(7)).not.toContain('data-testid="act-row"');
    expect(card(7)).toContain('data-testid="brief-next"');
  });

  it('links are real links, open outside pages in a new tab, and are at least 44 px tall on phones', () => {
    const anchors = [...html.matchAll(/<a [^>]*data-testid="act-(?:primary|secondary)"[^>]*>/g)].map((m) => m[0]);
    expect(anchors.length).toBeGreaterThan(4);
    for (const a of anchors) {
      expect(a).toContain('min-h-11');
      if (/href="https:/.test(a)) expect(a).toContain('rel="noopener noreferrer"');
    }
  });

  it('Spanish', () => {
    const es = render(withAct(FEED_ITEMS, 'es'), 'es');
    expect(es).toContain('>Me encargo</button>');
    expect(es).toContain('>No es para mí</button>');
    expect(es).toContain('>En curso</span>');
    const done = renderToStaticMarkup(createElement(ActMatchCard, { item: withAct(FEED_ITEMS, 'es')[4], onStatus: () => {}, onDraft: () => {}, lang: 'es' }));
    expect(done).toContain('¿Cómo le fue?');
    expect(done).toContain('Conseguí el trabajo');
  });
});
