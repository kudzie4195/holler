// Round 40: writes the sample renders for review (EN Solo day 1, day 2, week 2 recap, Pro; plus one Spanish and today's email for
// comparison) to R40_RENDERS_DIR. Skipped unless that variable is set: `R40_RENDERS_DIR=/path npx vitest run tests/email/r40-renders.test.ts`.
import { it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { loadFixtures, PROFILES, runNotify, type RunLog } from './r40-harness';

const dir = process.env.R40_RENDERS_DIR;
const fx = loadFixtures();
const ON = { HOLLER_ALERT_CARDS_V2: '1' };
const withViolations = [...fx.d, ...fx.b.map((m) => ({ ...m, id: m.id + 500, user_id: 'd' }))];

function write(name: string, log: RunLog, note: string): string {
  const e = log.emails[0];
  if (!e) throw new Error(`${name}: no email`);
  fs.writeFileSync(path.join(dir!, `${name}.html`), e.html);
  fs.writeFileSync(path.join(dir!, `${name}.txt`), `Subject: ${e.subject}\n\n${e.text}`);
  return `${name}: ${note}\n  Subject: ${e.subject}`;
}

it.skipIf(!dir)('writes the sample renders', async () => {
  fs.mkdirSync(dir!, { recursive: true });
  const lines: string[] = [];
  lines.push(write('1-solo-day1-austin-landscaper', await runNotify({ matches: withViolations, profiles: [PROFILES.d], now: fx.now, env: { ...ON, HOLLER_WEEKLY_RECAP: '1' }, contacts: fx.contacts }),
    'Solo trial, first alert ever. 25 real Austin permits (contractor names from the permits) and 14 real Austin violations. HOLLER_ALERT_CARDS_V2 and HOLLER_WEEKLY_RECAP on.'));
  lines.push(write('2-solo-day2-marietta-roofer', await runNotify({ matches: [fx.a[0], fx.a[2]], profiles: [PROFILES.a], now: fx.now, env: { ...ON, HOLLER_ALERT_PRO_TIMING: '1' }, notifiedMatches: [fx.a[1]], emailedSignals: [fx.a[1].signal.id as number] }),
    'Solo trial, later alert (last one yesterday 4pm), sent in the 7am batch (7:20am Marietta). New: the Fire Station #18 bid. The Lime Building bid came in an earlier alert and is still open. HOLLER_ALERT_CARDS_V2 and HOLLER_ALERT_PRO_TIMING on.'));
  const recap = await runNotify({ matches: [], profiles: [{ ...PROFILES.d, created_at: '2026-11-20T00:00:00Z', last_notified_at: '2026-12-04T15:00:00Z', alert_mode: null, last_recap_at: null }], now: '2026-12-07T13:20:00.000Z', env: { HOLLER_WEEKLY_RECAP: '1' }, recapMatches: withViolations, contacts: fx.contacts });
  lines.push(write('3-solo-week2-recap-austin-landscaper', recap, 'Monday recap, Monday Dec 7 7:20am Austin, the member week 3 (the design calls it the week 2 board). Counts and picks from the same real records. HOLLER_WEEKLY_RECAP on (needs migration 0045).'));
  const kw = { ...fx.a[1], signal: { ...fx.a[1].signal, categories: [] } };
  lines.push(write('4-pro-marietta-roofer-two-areas', await runNotify({
    matches: [fx.a[0], kw],
    profiles: [{ ...PROFILES.a, plan: 'pro', subscription_status: 'active', trial_ends_at: null, extra_areas: [{ zip: '30043', city: 'Lawrenceville', state: 'GA', lat: 34.0018, lon: -84.0068 }], keywords: ['roof replacement'] }],
    now: fx.now,
    env: { ...ON, HOLLER_ALERT_PRO_TIMING: '1' },
  }), 'Pro, paid, two areas (Marietta 30060 and Lawrenceville 30043), keyword watch "roof replacement". The Lime Building bid has its trade tags cleared here to stand in for a record only the keyword matched. Area tag on the card; the keyword match in its own block. Pro is not batched.'));
  lines.push(write('5-pro-chicago-two-areas', await runNotify({ matches: fx.c, profiles: [PROFILES.c], now: fx.now, env: ON }),
    'Pro, paid, painting and general contractor, two Chicago ZIPs (60614, 60615): 14 real Chicago violations, later alert, area tag per card.'));
  lines.push(write('6-es-solo-day1-austin-landscaper', await runNotify({ matches: withViolations, profiles: [{ ...PROFILES.d, language: 'es' }], now: fx.now, env: ON, contacts: fx.contacts }), 'Spanish twin of render 1.'));
  lines.push(write('0-today-switches-off-austin-landscaper', await runNotify({ matches: withViolations, profiles: [PROFILES.d], now: fx.now, contacts: fx.contacts }), 'For comparison: the same member and records with every round 40 switch off (today\'s email, byte for byte).'));
  fs.writeFileSync(path.join(dir!, 'INDEX.txt'), `Round 40 sample renders. Real Holler records read 2026-12-01 (tests/email/fixtures/r40-alert-fixtures.json), rendered by the real notify route through a fake database at 2026-12-01 12:20 UTC unless noted. Business names are invented ("Sample Roofing Co"); contractor names are the ones the permits carry. Support address and site URL are placeholders.\n\n${lines.join('\n\n')}\n`);
});
