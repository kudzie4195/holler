// Round 35: the cell table after the 2026-11-28 re-measure (scripts/fixtures/cells-r35/verdict-r35.json, built from 28,646 live rows of the last
// 14 days with the production switches on and NO row limit, plus a hand read of every record in each cell whose verdict changed or was held). The
// table is generated, never edited: this test rebuilds it from the measurement and compares, then pins every move, the one promotion and every move
// held back, and checks that every number printed in a note is the number in the measurement beside it.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CELL_OVERRIDES, CELL_TABLE, COMPOSITE_CELL_TABLE } from '@/lib/check/cells-data';
import { signupClosedTrades, tradeSignupClosed } from '@/lib/check/cells';

const FIXTURE = 'scripts/fixtures/cells-r35/verdict-r35.json';

/** Every cell the round 35 re-measure moved from live to limited (centre, trade; "pressure-washing" is the composite chip). */
const MOVED: Array<[string, string]> = [
  ['chicago', 'landscaping'],
  ['atlanta', 'landscaping'],
  ['atlanta', 'pressure-washing'],
  ['new-york', 'landscaping'],
  ['washington-dc', 'landscaping'],
  ['los-angeles', 'landscaping'],
  ['los-angeles', 'lawn-care'],
  ['seattle', 'landscaping'],
  ['raleigh', 'landscaping'],
  ['raleigh', 'lawn-care'],
  ['cincinnati', 'pressure-washing'],
  ['san-francisco', 'siding-gutters'],
  ['san-francisco', 'pressure-washing'],
  ['charlotte', 'landscaping'],
  ['new-orleans', 'landscaping'],
];
/** Hand read supports limited, but the move is held: cleaning must stay live somewhere or sign-up closes for cleaning and the Pressure washing chip. */
/** Fails the rule on a full read once the $250k line is applied to its two big pools (9 actionable at 9 places): stays limited. */
const NOT_PROMOTED: Array<[string, string]> = [['washington-dc', 'fencing'], ['san-francisco', 'signs-printing'], ['san-francisco', 'painting']];
const HELD: Array<[string, string]> = [
  ['los-angeles', 'cleaning'],
  ['seattle', 'cleaning'],
  ['raleigh', 'cleaning'],
  ['seattle', 'pressure-washing'],
  ['raleigh', 'pressure-washing'],
];
type Fixture = { r35: { rowLimit: string; atLeast?: unknown; emailed7?: unknown; emailed14: number; places14: number; handRead: { allRead: boolean; read: number; actionable: number; actionableWeekly: number; actionablePlaces: number; passesRule: boolean } }; [k: string]: unknown };
const plural = (n: number) => `${n} ${n === 1 ? 'place' : 'places'}`;
const cell = (c: string, t: string) => (t === 'pressure-washing' ? COMPOSITE_CELL_TABLE[c][t] : CELL_TABLE[c][t]);

describe('round 35 cell table', () => {
  it('is exactly what scripts/build-cells.mjs makes from the measurement (no hand edits)', () => {
    const out = join(mkdtempSync(join(tmpdir(), 'cells-r35-')), 'cells-data.ts');
    execFileSync('node', ['scripts/build-cells.mjs', FIXTURE, out], { stdio: 'pipe' });
    expect(readFileSync(out, 'utf8')).toBe(readFileSync('lib/check/cells-data.ts', 'utf8'));
  });

  it('moved 15 cells from live to limited, each with its numbers in the override record', () => {
    expect(MOVED).toHaveLength(15);
    for (const [c, t] of MOVED) {
      expect(cell(c, t), `${c} ${t}`).toBe('limited');
      const o = CELL_OVERRIDES.find((x) => x.cell === `${c}|${t}`);
      expect(o, `${c}|${t} override`).toBeDefined();
      expect(o).toMatchObject({ engine: 'live', state: 'limited' });
      expect(o!.note).toMatch(/^r35 re-measure 2026-11-28, no row limit: \d+ records counted in 14 days at \d+ places?\. Read all \d+: \d+ actionable/);
    }
    expect(CELL_OVERRIDES.filter((o) => o.note.startsWith('r35 '))).toHaveLength(15);
  });

  it('every number in an r35 note is the number in the measurement beside it (counts, places, actionable, weekly), and no read was limited', () => {
    const fixture = JSON.parse(readFileSync(FIXTURE, 'utf8')) as Record<string, Fixture>;
    expect((JSON.parse(readFileSync(FIXTURE, 'utf8')) as { _meta: { round: string } })._meta.round).toBe('35');
    for (const [key, v] of Object.entries(fixture)) {
      if (key.startsWith('_')) continue;
      expect(v.r35.rowLimit, key).toBe('none');
      expect(v.r35.atLeast, key).toBeUndefined();
      expect(v.r35.emailed7, key).toBeUndefined();
    }
    for (const o of CELL_OVERRIDES.filter((x) => x.note.startsWith('r35 '))) {
      const [centre, trade] = o.cell.split('|');
      const v = fixture[`${centre}|${trade === 'pressure-washing' ? 'pw' : trade}`];
      const h = v.r35.handRead;
      expect(h.allRead, o.cell).toBe(true);
      expect(o.note, o.cell).toContain(`${v.r35.emailed14} records counted in 14 days at ${plural(v.r35.places14)}. Read all ${h.read}: ${h.actionable} actionable`);
      expect(h.read, o.cell).toBe(v.r35.emailed14);
      expect(o.note, o.cell).toContain(`about ${h.actionableWeekly.toFixed(1)} a week`);
      expect(o.note, o.cell).not.toMatch(/last 7 days/);
    }
  });

  it('the rule holds both ways on the measurement: a moved cell fails it, a held cell fails it, and no limited cell that was read passes it', () => {
    const fixture = JSON.parse(readFileSync(FIXTURE, 'utf8')) as Record<string, Fixture>;
    const hand = (c: string, t: string) => fixture[`${c}|${t === 'pressure-washing' ? 'pw' : t}`].r35.handRead;
    for (const [c, t] of [...MOVED, ...HELD, ...NOT_PROMOTED]) expect(hand(c, t).passesRule, `${c} ${t}`).toBe(false);
    for (const [c, t] of NOT_PROMOTED) expect(cell(c, t), `${c} ${t}`).toBe('limited');
    // every cell with a hand read: live exactly when it passes, except the 5 held ones
    const held = new Set(HELD.map(([c, t]) => `${c}|${t}`));
    for (const [key, v] of Object.entries(fixture)) {
      if (key.startsWith('_') || !v.r35.handRead) continue;
      const [c, t] = key.split('|');
      const trade = t === 'pw' ? 'pressure-washing' : t;
      if (held.has(`${c}|${trade}`)) continue;
      expect(cell(c, trade) === 'live', key).toBe(v.r35.handRead.passesRule);
    }
  });

  it('holds back the 5 moves that would close sign-up for cleaning and the Pressure washing chip, or break the composite rule', () => {
    for (const [c, t] of HELD) expect(cell(c, t), `${c} ${t}`).toBe('live');
    // cleaning is live in exactly these three centres: if the held cells are ever moved, tradeSignupClosed('cleaning') flips to true.
    const liveCleaning = Object.keys(CELL_TABLE).filter((c) => CELL_TABLE[c].cleaning === 'live');
    expect(liveCleaning.sort()).toEqual(['los-angeles', 'raleigh', 'seattle']);
    expect(tradeSignupClosed('cleaning')).toBe(false);
    expect(tradeSignupClosed('pressure-washing')).toBe(false);
    expect(signupClosedTrades()).toHaveLength(22);
  });

  it('keeps live where the counts and the hand read both support it (spot checks across the launch cities)', () => {
    for (const [c, t] of [['austin', 'landscaping'], ['austin', 'lawn-care'], ['austin', 'junk-removal'], ['charlotte', 'siding-gutters'], ['charlotte', 'fencing'], ['raleigh', 'painting'], ['chicago', 'handyman'], ['new-orleans', 'siding-gutters'], ['los-angeles', 'siding-gutters'], ['new-york', 'siding-gutters'], ['washington-dc', 'siding-gutters']] as const) {
      expect(cell(c, t), `${c} ${t}`).toBe('live');
    }
  });

  it('does not use "lead" as a noun or an em-dash in any note', () => {
    for (const o of CELL_OVERRIDES) {
      expect(o.note).not.toMatch(/\blead(s)?\b/i);
      expect(o.note).not.toContain('—');
    }
  });
});
