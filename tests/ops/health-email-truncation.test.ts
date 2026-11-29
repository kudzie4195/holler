// Replays the shape of the owner health email of 2026-11-28 13:03 UTC: 34 problem lines, 20 of them errors, 14 "no new rows for 3 days".
// Before the fix the email showed 25 lines and cut Atlanta and the three Cobb layers behind "...and 9 more". Inputs are hand-written
// (assumed) in the shape of holler_scan_runs rows; the source ids and error wording are copied from the live log read for that review.
import { describe, expect, it } from 'vitest';
import { condenseProblems, planHealth, renderHealthEmail, type HealthAdapter, type HealthCounts, type HealthRun } from '../../lib/email/health';

const NOW = new Date('2026-11-28T13:03:00Z');
const MIN = 60_000;
const HOUR = 60 * MIN;
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
const counts: HealthCounts = { newSignups24h: 1, activeSubscribers: 2, trialing: 3, usersEmailed24h: 4 };

const portal = 'schema mismatch: the portal refused the column list';
const ERRORS: [string, string][] = [
  ['socrata-nyc-rodent-violations', portal],
  ['socrata-montgomery-violations', portal],
  ['socrata-txsales-dallas-business', portal],
  ['socrata-txsales-houston-business', portal],
  ['socrata-tabc-dallas-business', portal],
  ['socrata-tabc-houston-business', portal],
  ['socrata-la-occupancy-permits', portal],
  ['socrata-nyc-occupancy-permits', portal],
  ['socrata-cook-sales', 'socrata-cook-sales: no rows in the last 6 d'],
  ['carto-phl-sales', 'carto-phl-sales: no rows in the last 21 d'],
  ['arcgis-miamidade-permits', 'schema mismatch: expected ID, ISSUDATE (a'],
  ['arcgis-tempe-permits', 'schema mismatch: IssuedDate is text, not date'],
  ['arcgis-houston-311', 'arcgis-houston-311: could not read the layer'],
  ['arcgis-phoenix-violations', 'schema mismatch: expected CASE_NUMBER, OPEN_DATE'],
  ['arcgis-dc-311', 'arcgis-dc-311: The operation was aborted'],
  ['arcgis-miamidade-business', 'arcgis-miamidade-business: The operation was aborted'],
  ['arcgis-phoenix-liquor-business', 'schema mismatch: expected LICENSE_NUMBER, ISSUE_DATE'],
  ['bids-gwinnett', 'bids-gwinnett: extract_failed (timeout)'],
  ['bluesky', 'bluesky login failed: createSession HTTP 401'],
  ['websearch-serper', 'websearch-serper HTTP 400: Not enough credits'],
];
const QUIET = [
  'socrata-austin-inspections', 'socrata-la-permits', 'socrata-norfolk-permits', 'socrata-kansascity-311', 'socrata-oakland-311',
  'socrata-nyc-acris-sales', 'arcgis-atlanta-permits', 'arcgis-dekalb-violations', 'arcgis-miamidade-building-violations',
  'arcgis-phoenix-permits', 'arcgis-cobb-residential-permits', 'arcgis-cobb-commercial-permits', 'arcgis-cobb-multiunit-permits',
  'html-houston-permits',
];

function replay() {
  const adapters: HealthAdapter[] = [];
  const runs: HealthRun[] = [];
  for (const [id, err] of ERRORS) {
    adapters.push({ id, label: id, kind: 'permit', cadenceMinutes: 360 });
    runs.push({ source: id, started_at: ago(10 * MIN), fetched: 5, inserted: 0, error: `error: ${err}` });
  }
  for (const id of QUIET) {
    adapters.push({ id, label: id, kind: 'permit', cadenceMinutes: 360 });
    // 4 days of healthy runs that fetch rows but insert none, newest 10 minutes ago.
    for (let t = 0; t <= 4 * 24 * HOUR; t += 6 * HOUR) runs.push({ source: id, started_at: ago(t + 10 * MIN), fetched: 5, inserted: 0, error: null });
  }
  return planHealth({ adapters, runs, counts, now: NOW });
}

const problemBlock = (text: string) => text.split('\nNeeds attention\n')[1].split('\n\n')[0].split('\n');

describe('owner health email: the 34-line replay', () => {
  const report = replay();
  it('has the same shape as the live run: 34 problem lines, 20 errors', () => {
    expect(report.problems).toHaveLength(34);
    expect(report.problems.filter((l) => l.includes('errored on its latest run'))).toHaveLength(20);
    expect(report.problems.findIndex((l) => l.startsWith('arcgis-atlanta-permits:'))).toBeGreaterThanOrEqual(25);
  });
  it('shows Atlanta and the three Cobb layers, and every other no-new-rows source', () => {
    const m = renderHealthEmail(report);
    const lines = problemBlock(m.text);
    for (const id of ['arcgis-atlanta-permits', 'arcgis-cobb-residential-permits', 'arcgis-cobb-commercial-permits', 'arcgis-cobb-multiunit-permits']) {
      expect(lines.some((l) => l.includes(id) && l.includes('no new rows for 3 days running'))).toBe(true);
    }
    for (const id of QUIET) expect(m.text).toContain(id);
    expect(m.html).toContain('arcgis-atlanta-permits');
  });
  it('keeps the email short and still names every errored source', () => {
    const m = renderHealthEmail(report);
    const lines = problemBlock(m.text);
    expect(lines.length).toBeLessThan(15);
    for (const [id] of ERRORS) expect(m.text).toContain(id);
    expect(lines.some((l) => /^- 12 sources errored on their latest run \(schema mismatch\)/.test(l))).toBe(true);
    expect(lines.some((l) => l.includes('and ') && l.includes(' more'))).toBe(false);
  });
  it('does not change which sources count as problems', () => {
    expect(report.problemCount).toBe(34);
    expect(report.subject).toBe('Holler health: 34 sources need attention');
  });
});

describe('owner health email: cuts are never silent', () => {
  const stale = (i: number) => `old${i}: no run in 5 h (expected every 15 min)`;
  const quiet = (i: number) => `quiet${i}: no new rows for 3 days running`;
  const err = (i: number) => `e${i}: errored on its latest run: unique failure number ${i} words${'x'.repeat(i)}`;

  it('ends with an explicit "and N more: names" line whenever lines are cut, and cuts only errors', () => {
    const problems = [...Array.from({ length: 4 }, (_, i) => stale(i)), ...Array.from({ length: 5 }, (_, i) => quiet(i)), ...Array.from({ length: 30 }, (_, i) => err(i))];
    const out = condenseProblems(problems, 25);
    expect(out[out.length - 1]).toMatch(/^\.\.\.and \d+ more: /);
    for (let i = 0; i < 4; i++) expect(out.join('\n')).toContain(`old${i}:`);
    for (let i = 0; i < 5; i++) expect(out.join('\n')).toContain(`quiet${i}`);
    const shownErrors = out.filter((l) => l.includes('errored on its latest run'));
    const more = out[out.length - 1];
    const n = Number(/and (\d+) more/.exec(more)![1]);
    expect(shownErrors.length + n).toBe(30);
    for (let i = 0; i < 30; i++) expect(out.join('\n')).toContain(`e${i}`); // shown, or named in the count line
    expect(out.length).toBeLessThanOrEqual(26);
  });
  it('shows every stale and no-new-rows line even when they alone exceed the limit', () => {
    const problems = [...Array.from({ length: 30 }, (_, i) => stale(i)), ...Array.from({ length: 3 }, (_, i) => err(i))];
    const out = condenseProblems(problems, 25);
    for (let i = 0; i < 30; i++) expect(out).toContain(stale(i));
    expect(out[out.length - 1]).toMatch(/^\.\.\.and 3 more: e0, e1, e2$/);
  });
  it('prints no count line when nothing is cut', () => {
    expect(condenseProblems([stale(1), quiet(1), err(1)], 25).some((l) => l.includes(' more:'))).toBe(false);
  });
  it('a lone no-new-rows line and a lone error stay word for word', () => {
    expect(condenseProblems([quiet(1), err(1)], 25)).toEqual([quiet(1), err(1)]);
  });
  it('names the cut watch lines too', () => {
    const watch = Array.from({ length: 13 }, (_, i) => `w${i}: nothing fetched in the last 24 h`);
    const m = renderHealthEmail({ ...replay(), problems: [], watch });
    expect(m.text).toContain('...and 3 more: w10, w11, w12');
  });
});
