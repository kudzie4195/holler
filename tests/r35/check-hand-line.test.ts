// Round 35 (review R35 P1-3): a limited cell kept limited by a hand reading can have many records (Charlotte landscaping counts 134), so /check must
// not say "Few ... records" beside the count. Its own line says the records are often new-build permits or very large jobs. EN and ES.
import { describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('server-only', () => ({}));

import { CheckResults } from '@/components/check-results';
import { coverageFor, handLimited } from '@/lib/check/cells';
import { profileCoverage } from '@/lib/check/profile-coverage';
import { isServedZip } from '@/lib/check/coverage';
import { tradeInSentence, tradeLabel } from '@/lib/check/trades';
import { checkVerdict, handLimitedKey } from '@/lib/check/verdict';
import { lookupZip } from '@/lib/geo';
import { t } from '@/lib/i18n';

const render = (lang: 'en' | 'es', handRead: boolean) =>
  renderToStaticMarkup(
    createElement(CheckResults, {
      items: [], mode: 'results', checkedAt: '2026-11-28T12:00:00Z', placeLabel: 'Charlotte, NC', trade: 'landscaping', tradeLabel: tradeLabel('landscaping', lang), citySlug: null, watches: [],
      now: Date.parse('2026-11-28T13:00:00Z'), lang, coverageState: 'limited', handRead,
      verdict: checkVerdict('limited', { count: 134, places: 119, oldest: null, atLeast: false }, { tradeLabel: tradeLabel('landscaping', lang), zip: '28202', lang }),
    }),
  );

describe('limited by a hand reading', () => {
  it('coverageFor flags exactly the hand-override limited cells', () => {
    const charlotte = lookupZip('28202')!;
    expect(coverageFor(charlotte, 'landscaping', isServedZip(charlotte))).toMatchObject({ state: 'limited', measured: true, handRead: true });
    const sf = lookupZip('94110')!;
    expect(coverageFor(sf, 'pressure-washing', isServedZip(sf))).toMatchObject({ state: 'limited', handRead: true });
    // a limited cell with a low count is not a hand reading, a live cell is not limited, an unmeasured place has no cell
    const chicago = lookupZip('60601')!;
    expect(coverageFor(chicago, 'lawn-care', isServedZip(chicago))).toMatchObject({ state: 'limited', handRead: false });
    expect(coverageFor(charlotte, 'siding-gutters', isServedZip(charlotte))).toMatchObject({ state: 'live', handRead: false });
    const boston = lookupZip('02108')!;
    expect(coverageFor(boston, 'landscaping', isServedZip(boston))).toMatchObject({ state: 'limited', measured: false, handRead: false });
    expect(handLimited('charlotte', 'landscaping')).toBe(true);
    expect(handLimited('washington-dc', 'fencing')).toBe(false);
  });

  it('English: the count line and the limited line no longer contradict each other', () => {
    const html = render('en', true);
    expect(html).toContain('134 records');
    expect(html).toContain('Records near here are often new-build permits or very large jobs, so fewer are work a landscaping business could act on now.');
    expect(html).not.toContain('Few landscaping records');
    // a limited answer keeps the free-trial button on /check (only the city pages drop the price and the sign-up link)
    expect(html).toContain('Get alerts by email');
    // the plain limited cell keeps its wording
    expect(render('en', false)).toContain('Few landscaping records near here so far');
  });

  it('Spanish: same, with its own words', () => {
    const html = render('es', true);
    expect(html).toContain('los registros suelen ser permisos de obra nueva o trabajos muy grandes');
    expect(html).not.toContain('pocos registros de');
    expect(render('es', false)).toContain('pocos registros de');
  });

  it('the sign-up coverage line uses the same wording for a hand-read cell', () => {
    const line = profileCoverage('28202', ['landscaping'])!.lines[0];
    expect(line.answer).toBe('limited');
    expect(line.text).toBe(t('en', 'chk.limited.hand', { trade: tradeInSentence(tradeLabel('landscaping')) }));
    expect(profileCoverage('60601', ['lawn-care'])!.lines[0].text).toBe(t('en', 'chk.limited', { trade: 'lawn care' }));
  });

  it('English picks "an" before a vowel (handLimitedKey)', () => {
    expect(handLimitedKey('en', 'insurance')).toBe('chk.limited.hand_an');
    expect(handLimitedKey('en', 'landscaping')).toBe('chk.limited.hand');
    expect(handLimitedKey('es', 'insurance')).toBe('chk.limited.hand');
    expect(t('en', 'chk.limited.hand_an', { trade: 'insurance' })).toContain('work an insurance business');
  });

  it('copy rules: no em-dash, no banned words, in both languages', () => {
    for (const [lang, key] of [['en', 'chk.limited.hand'], ['en', 'chk.limited.hand_an'], ['es', 'chk.limited.hand'], ['es', 'chk.limited.hand_an']] as const) {
      const s = t(lang, key, { trade: 'x' });
      expect(s).not.toContain('—');
      expect(s).not.toMatch(/\blead(s)?\b|guarantee|canvass|knock/i);
    }
  });
});
