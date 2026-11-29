// Replays the shape of the owner health email of 2026-11-28 13:03 UTC: 34 problem lines, 20 of them errors, 14 "no new rows for 3 days".
// Before the fix the email showed 25 lines and cut Atlanta and the three Cobb layers behind "...and 9 more". Inputs are hand-written
// (assumed) in the shape of holler_scan_runs rows; the source ids and error wording are copied from the live log read for that review.
import { describe, expect, it } from 'vitest';
import { classifyProblem, condenseProblems, planHealth, renderHealthEmail, type HealthAdapter, type HealthCounts, type HealthRun } from '../../lib/email/health';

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

/** Exact source-name match: the name must stand alone as a token, so "e1" never matches "e10". */
const names = (text: string): Set<string> => new Set(text.match(/[A-Za-z0-9_.-]*[A-Za-z0-9_]/g) ?? []);
const has = (text: string, id: string): boolean => names(text).has(id);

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
      expect(lines.some((l) => has(l, id) && l.includes('no new rows for 3 days running'))).toBe(true);
    }
    for (const id of QUIET) expect(has(m.text, id)).toBe(true);
    expect(has(m.html, 'arcgis-atlanta-permits')).toBe(true);
  });
  it('keeps the email short and still names every errored source', () => {
    const m = renderHealthEmail(report);
    const lines = problemBlock(m.text);
    expect(lines.length).toBeLessThan(15);
    for (const [id] of ERRORS) expect(has(m.text, id)).toBe(true);
    // The portal-refused group has 8 sources; the sources with different missing columns stay on their own lines with the column names.
    expect(lines.some((l) => /^- 8 sources errored on their latest run \(schema mismatch: the portal refused the column list\)/.test(l))).toBe(true);
    for (const col of ['expected ID, ISSUDATE', 'IssuedDate is text', 'expected CASE_NUMBER, OPEN_DATE', 'expected LICENSE_NUMBER, ISSUE_DATE']) {
      expect(lines.some((l) => l.includes(col))).toBe(true);
    }
    expect(lines.some((l) => /^- 2 sources errored on their latest run \(The operation was aborted\): arcgis-dc-311, arcgis-miamidade-business$/.test(l))).toBe(true);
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
    const text = out.join('\n');
    expect(out[out.length - 1]).toMatch(/^\.\.\.and \d+ more: /);
    for (let i = 0; i < 4; i++) expect(has(text, `old${i}`)).toBe(true);
    for (let i = 0; i < 5; i++) expect(has(text, `quiet${i}`)).toBe(true);
    const n = Number(/and (\d+) more/.exec(out[out.length - 1])![1]);
    expect(out.filter((l) => l.includes('errored on its latest run')).length + n).toBe(30);
    for (let i = 0; i < 30; i++) expect(has(text, `e${i}`)).toBe(true);
    expect(out.length).toBeLessThanOrEqual(26);
  });
  it('shows every no-new-rows source even when the limit is smaller than the outage lines', () => {
    const problems = [...Array.from({ length: 30 }, (_, i) => quiet(i)), stale(1), ...Array.from({ length: 3 }, (_, i) => err(i))];
    const out = condenseProblems(problems, 1);
    for (let i = 0; i < 30; i++) expect(has(out.join('\n'), `quiet${i}`)).toBe(true);
    expect(out[out.length - 1]).toBe('...and 3 more: e0, e1, e2');
  });
  it('prints no count line when nothing is cut', () => {
    expect(condenseProblems([stale(1), quiet(1), err(1)], 25).some((l) => l.includes(' more:'))).toBe(false);
  });
  it('a lone stale, no-new-rows or error line stays word for word', () => {
    expect(condenseProblems([stale(1), quiet(1), err(1)], 25)).toEqual([stale(1), quiet(1), err(1)]);
  });
  it('shows identical input lines once', () => {
    expect(condenseProblems([err(1), err(1), quiet(2), quiet(2)], 25)).toEqual([quiet(2), err(1)]);
  });
  it('names the cut watch lines too', () => {
    const watch = Array.from({ length: 13 }, (_, i) => `w${i}: nothing fetched in the last 24 h`);
    const m = renderHealthEmail({ ...replay(), problems: [], watch });
    expect(m.text).toContain('...and 3 more: w10, w11, w12');
  });
});

describe('owner health email: 150 stale sources (scanner down)', () => {
  const adapters: HealthAdapter[] = Array.from({ length: 150 }, (_, i) => ({ id: `src-${i}`, label: `s${i}`, kind: 'permit', cadenceMinutes: 60 }));
  const runs: HealthRun[] = adapters.map((a) => ({ source: a.id, started_at: ago(8 * HOUR), fetched: 3, inserted: 1, error: null }));
  const report = planHealth({ adapters, runs, counts, now: NOW });
  it('is one line per kind, naming every source', () => {
    const lines = problemBlock(renderHealthEmail(report).text);
    expect(report.problems).toHaveLength(151);
    expect(lines).toHaveLength(2);
    const stale = lines.find((l) => l.startsWith('- 150 sources: no recent run'))!;
    for (const a of adapters) expect(has(stale, a.id)).toBe(true);
    expect(lines.some((l) => l.startsWith('- scanner:'))).toBe(true);
  });
});

describe('owner health email: 60 different errors', () => {
  const adapters: HealthAdapter[] = Array.from({ length: 60 }, (_, i) => ({ id: `bad-${i}`, label: `b${i}`, kind: 'ask', cadenceMinutes: 360 }));
  const runs: HealthRun[] = adapters.map((a, i) => ({ source: a.id, started_at: ago(10 * MIN), fetched: 0, inserted: 0, error: `error: ${a.id}: failure kind ${'abcdefghij'[i % 10]}${'xyz'[i % 3]} on the portal` }));
  const report = planHealth({ adapters, runs, counts, now: NOW });
  it('collapses by cause, and names every source either in a group or in the count line', () => {
    const text = renderHealthEmail(report).text;
    for (const a of adapters) expect(has(text, a.id)).toBe(true);
    const lines = problemBlock(text);
    expect(lines.length).toBeLessThanOrEqual(26);
  });
  it('60 unique causes: 25 shown, the other 35 named in one count line', () => {
    const problems = Array.from({ length: 60 }, (_, i) => `u${i}: errored on its latest run: error: cause ${'a'.repeat(i + 1)} happened`);
    const out = condenseProblems(problems, 25);
    expect(out).toHaveLength(26);
    expect(out[25]).toMatch(/^\.\.\.and 35 more: u25, /);
    for (let i = 0; i < 60; i++) expect(has(out.join('\n'), `u${i}`)).toBe(true);
  });
});

describe('error causes', () => {
  const g = (...lines: string[]) => condenseProblems(lines, 25);
  it('skips generic prefixes and URLs when grouping', () => {
    const out = g(
      'a: errored on its latest run: TypeError: fetch failed',
      'b: errored on its latest run: TypeError: Cannot read properties of undefined',
      'c: errored on its latest run: Error: socket hang up',
      'd: errored on its latest run: Error: 401',
      'e: errored on its latest run: https://x.example/api: ENOTFOUND',
      'f: errored on its latest run: https://y.example/api: cert expired',
    );
    expect(out).toHaveLength(6);
  });
  it('groups the same cause across sources and different status codes stay apart', () => {
    const out = g('a: errored on its latest run: error: a: HTTP 500', 'b: errored on its latest run: error: b: HTTP 500', 'c: errored on its latest run: error: c: HTTP 400');
    expect(out).toEqual(['2 sources errored on their latest run (HTTP 500): a, b', 'c: errored on its latest run: error: c: HTTP 400']);
  });
  it('labels never end in a cut-off phrase', () => {
    const out = g('a: errored on its latest run: error: a: The operation was aborted due to...', 'b: errored on its latest run: error: b: The operation was aborted due to...');
    expect(out[0]).toBe('2 sources errored on their latest run (The operation was aborted): a, b');
  });
});

describe('error causes: parentheses and numbers', () => {
  const g = (...lines: string[]) => condenseProblems(lines, 25);
  it('keeps the cause in a parenthesis that does not name the source', () => {
    const out = g('bids-a: errored on its latest run: error: bids-a: extract_failed (timeout)', 'bids-b: errored on its latest run: error: bids-b: extract_failed (insufficient_credits)', 'bids-c: errored on its latest run: error: bids-c: extract_failed (timeout)');
    expect(out).toEqual(['2 sources errored on their latest run (extract_failed (timeout)): bids-a, bids-c', 'bids-b: errored on its latest run: error: bids-b: extract_failed (insufficient_credits)']);
  });
  it('cuts a parenthesis that names the source', () => {
    const out = g('a-x: errored on its latest run: error: schema mismatch: expected ID (a-x: from the layer)', 'b-x: errored on its latest run: error: schema mismatch: expected ID (b-x: from the layer)');
    expect(out).toEqual(['2 sources errored on their latest run (schema mismatch: expected ID): a-x, b-x']);
  });
  it('live cook and phl case: each source keeps its own numbers', () => {
    const out = g(
      'socrata-cook-sales: errored on its latest run: error: socrata-cook-sales: no rows in the last 60 days: newest is 2026-09-15',
      'carto-phl-sales: errored on its latest run: error: carto-phl-sales: no rows in the last 21 days: newest is 2026-08-11',
    );
    expect(out).toEqual(['2 sources errored on their latest run (no rows in the last N days: newest is N): socrata-cook-sales (60, 2026-09-15), carto-phl-sales (21, 2026-08-11)']);
    expect(out[0]).not.toMatch(/60 days/);
  });
  it('identical numbers are printed once in the label', () => {
    const out = g('a: errored on its latest run: error: a: parsed 0 of 188 rows', 'b: errored on its latest run: error: b: parsed 0 of 188 rows');
    expect(out).toEqual(['2 sources errored on their latest run (parsed 0 of 188 rows): a, b']);
  });
  it('long messages that differ late stay on separate lines', () => {
    const base = 'violates foreign key constraint on the signals table while writing one batch of rows, key ';
    const out = g(`a: errored on its latest run: error: a: ${base}fk_user`, `b: errored on its latest run: error: b: ${base}fk_signal`);
    expect(out).toHaveLength(2);
  });
  it('a URL-only message keeps its host', () => {
    const out = g('a: errored on its latest run: https://api.example.test/v1/x', 'b: errored on its latest run: https://api.example.test/v1/y');
    expect(out).toEqual(['2 sources errored on their latest run (api.example.test): a, b']);
  });
  it('a stale group with identical detail prints it once', () => {
    const out = g('a: no run in 30 h (expected every 60 min)', 'b: no run in 30 h (expected every 60 min)', 'c: no run in 31 h (expected every 60 min)');
    expect(out).toEqual(['3 sources: no recent run: a (30 h, every 60 min), b (30 h, every 60 min), c (31 h, every 60 min)']);
    expect(g('a: no run in 30 h (expected every 60 min)', 'b: no run in 30 h (expected every 60 min)')).toEqual(['2 sources: no recent run (30 h, every 60 min): a, b']);
  });
});

describe('drift guard: planHealth wording against the renderer patterns', () => {
  const a = (id: string, kind = 'permit', cadenceMinutes = 360): HealthAdapter => ({ id, label: id, kind, cadenceMinutes });
  const mk = (id: string, over: Partial<HealthRun> = {}, days = 4): HealthRun[] => {
    const out: HealthRun[] = [];
    for (let t = 0; t <= days * 24 * HOUR; t += 6 * HOUR) out.push({ source: id, started_at: ago(t + 10 * MIN), fetched: 5, inserted: 0, error: null, ...over });
    return out;
  };
  it('classifies every line planHealth writes', () => {
    const adapters = [a('never-one'), a('stale-one'), a('quiet-one'), a('err-one')];
    const runs: HealthRun[] = [
      ...mk('stale-one').map((r) => ({ ...r, started_at: new Date(Date.parse(r.started_at as string) - 20 * HOUR).toISOString(), inserted: 1 })),
      ...mk('quiet-one'),
      { source: 'err-one', started_at: ago(10 * MIN), fetched: 0, inserted: 0, error: 'error: boom' },
    ];
    const rep = planHealth({ adapters, runs, counts, now: NOW });
    const kinds = new Map(rep.problems.map((l) => [classifyProblem(l).id, classifyProblem(l).kind]));
    expect(kinds.get('never-one')).toBe('never_ran');
    expect(kinds.get('stale-one')).toBe('stale');
    expect(kinds.get('quiet-one')).toBe('zero_rows');
    expect(kinds.get('err-one')).toBe('errored');
    expect(rep.problems.every((l) => classifyProblem(l).kind !== 'other')).toBe(true);
  });
  it('classifies the scanner line', () => {
    const rep = planHealth({ adapters: [a('x')], runs: [], counts, now: NOW });
    expect(rep.problems.map((l) => classifyProblem(l).kind)).toContain('scanner');
  });
  it('each kind is a code planHealth reports, so a new code fails here until the renderer knows it', () => {
    const adapters = [a('never-one'), a('quiet-one')];
    const rep = planHealth({ adapters, runs: mk('quiet-one'), counts, now: NOW });
    const codes = new Set(rep.sources.flatMap((s) => s.problems));
    expect([...codes].sort()).toEqual(['never_ran', 'zero_rows_3d']);
  });
});
