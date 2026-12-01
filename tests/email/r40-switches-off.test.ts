// Round 40: with HOLLER_ALERT_CARDS_V2, HOLLER_ALERT_PRO_TIMING and HOLLER_WEEKLY_RECAP off, the notify run is byte-for-byte what it was
// before round 40. The snapshot files under __snapshots__/r40-off were written by this test against main at 9dd3fb7 (before any round 40
// change) and are committed as they came out: every table read with its exact column list, every write, the run's JSON, and every
// email's subject, HTML and text. A change to any of them fails here.
import { describe, expect, it } from 'vitest';
import { loadFixtures, PROFILES, runNotify, type RunLog } from './r40-harness';

const fx = loadFixtures();

function serialize(log: RunLog): string {
  return [
    '## reads',
    ...log.reads,
    '## writes',
    ...log.writes,
    '## json',
    JSON.stringify(log.json, null, 1),
    ...log.emails.flatMap((e, i) => [`## email ${i + 1} to ${e.to}`, `subject: ${e.subject}`, `headers: ${JSON.stringify(e.headers ?? {})}`, '### text', e.text, '### html', e.html]),
    '',
  ].join('\n');
}

const OFF_VALUES: Array<[string, Record<string, string>]> = [
  ['unset', {}],
  ['zero', { HOLLER_ALERT_CARDS_V2: '0', HOLLER_ALERT_PRO_TIMING: 'off', HOLLER_WEEKLY_RECAP: '' }],
];

describe('round 40 switches off: the notify run is unchanged', () => {
  for (const k of ['a', 'b', 'c', 'd'] as const) {
    for (const [name, env] of OFF_VALUES) {
      it(`member ${k}, switches ${name}`, async () => {
        const log = await runNotify({ matches: fx[k], profiles: [PROFILES[k]], now: fx.now, env, contacts: k === 'd' ? fx.contacts : [] });
        expect(log.emails.length).toBe(1);
        await expect(serialize(log)).toMatchFileSnapshot(`./__snapshots__/r40-off/member-${k}.txt`);
      });
    }
  }

  it('all four members in one run, switches unset', async () => {
    const log = await runNotify({
      matches: [...fx.a, ...fx.b, ...fx.c, ...fx.d.map((m) => ({ ...m, id: m.id + 500 }))],
      profiles: Object.values(PROFILES),
      now: fx.now,
      contacts: fx.contacts,
    });
    expect(log.emails.length).toBe(4);
    await expect(serialize(log)).toMatchFileSnapshot('./__snapshots__/r40-off/all-members.txt');
  });

  it('a Monday morning run, switches unset: no recap, no batching', async () => {
    // 2026-11-30 is a Monday; 13:20 UTC is 7:20 in Chicago and 8:20 in New York.
    const log = await runNotify({ matches: fx.b, profiles: [PROFILES.b], now: '2026-11-30T13:20:00.000Z' });
    await expect(serialize(log)).toMatchFileSnapshot('./__snapshots__/r40-off/monday-morning.txt');
  });
});
