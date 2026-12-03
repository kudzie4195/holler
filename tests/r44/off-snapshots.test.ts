// Round 44 (HOLLER_ACT_ON_CARD): with the switch off, the app feed, the alert emails, the recap, the follow-up cron, the door hanger page
// and the database writes are byte-for-byte what they were. The snapshot files under __snapshots__/off were written by this test against
// untouched main at 653eb3a (before any round 44 change) and are committed as they came out. A change to any of them fails here.
// Review P2-2: every test goes through a real entry point (the notify route, the feed page app/app/page.tsx, the moat cron route, the
// server actions, the door hanger page), and each one fails when the switch is forced on (checked by hand: see the PR notes).
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { loadFixtures, PROFILES, runNotify, type RunLog, type ScenarioProfile } from '../email/r40-harness';
import { renderAppPage, runMoatRoute } from './page-harness';

vi.mock('server-only', () => ({}));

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

const later = (p: ScenarioProfile): ScenarioProfile => ({ ...p, last_notified_at: '2026-11-30T21:00:00Z' });

describe('r44 off: the notify run (alert v2 and the Monday recap on) is unchanged', () => {
  it('later alert with a still-open bid, cards v2 on', async () => {
    const log = await runNotify({ matches: [fx.a[0], fx.a[2]], profiles: [later(PROFILES.a)], now: fx.now, env: { HOLLER_ALERT_CARDS_V2: '1' }, notifiedMatches: [fx.a[1]], emailedSignals: [fx.a[1].signal.id as number] });
    expect(log.emails.length).toBe(1);
    await expect(serialize(log)).toMatchFileSnapshot('./__snapshots__/off/notify-v2-later.txt');
  });

  it('Monday morning, cards v2 and recap on, two members', async () => {
    const log = await runNotify({
      matches: [...fx.a, ...fx.c],
      profiles: [{ ...PROFILES.a, last_notified_at: '2026-11-29T21:00:00Z' }, { ...PROFILES.c, last_notified_at: '2026-11-29T21:00:00Z' }],
      now: '2026-11-30T13:20:00.000Z',
      env: { HOLLER_ALERT_CARDS_V2: '1', HOLLER_WEEKLY_RECAP: '1' },
      notifiedMatches: [fx.a[1]],
      recapMatches: fx.c,
      emailedSignals: [fx.a[1].signal.id as number],
    });
    await expect(serialize(log)).toMatchFileSnapshot('./__snapshots__/off/notify-monday-recap.txt');
  });

  it('legacy digest (cards v2 off) with the Monday recap on', async () => {
    const log = await runNotify({
      matches: [...fx.a, ...fx.d],
      profiles: [{ ...PROFILES.a, last_notified_at: '2026-11-29T21:00:00Z' }, PROFILES.d, { ...PROFILES.c, last_notified_at: '2026-11-29T21:00:00Z' }],
      now: '2026-11-30T13:20:00.000Z',
      env: { HOLLER_WEEKLY_RECAP: '1' },
      contacts: fx.contacts,
      recapMatches: fx.c,
    });
    await expect(serialize(log)).toMatchFileSnapshot('./__snapshots__/off/notify-legacy.txt');
  });
});

describe('r44 off: the daily follow-up cron is unchanged', () => {
  it('the moat cron route: one emailed member, one feed-only member, saved matches present', async () => {
    const NOW = new Date('2026-11-19T12:00:00Z');
    const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString();
    const prof = (user_id: string, over: Record<string, unknown> = {}) => ({ user_id, business_name: 'Acme Roofing', alert_email: true, subscription_status: 'active', trial_ends_at: null, last_notified_at: daysAgo(1), email_verified_at: daysAgo(30), created_at: daysAgo(40), ...over });
    const run = await runMoatRoute({
      now: NOW.toISOString(),
      users: { u1: 'u1@example.test', u2: 'u2@example.test' },
      tables: {
        holler_signal_feedback: [
          { user_id: 'u1', signal_id: 1, verdict: 'useful', updated_at: daysAgo(10) },
          { user_id: 'u1', signal_id: 2, verdict: 'useful', updated_at: daysAgo(9) },
          { user_id: 'u2', signal_id: 3, verdict: 'useful', updated_at: daysAgo(8) },
        ],
        holler_signals: [
          { id: 1, source: 'nws', kind: 'alert', title: 'Storm 1', city: 'Marietta', state: 'GA', occurred_at: daysAgo(12) },
          { id: 2, source: 'socrata-austin-permits', kind: 'permit', title: 'New construction permit in Austin', city: 'Austin', state: 'TX', occurred_at: daysAgo(12) },
          { id: 3, source: 'bids-gwinnett', kind: 'contract', title: 'Open bid in Gwinnett County: Roof', city: null, state: 'GA', occurred_at: daysAgo(12) },
          { id: 4, source: 'socrata-austin-violations', kind: 'civic', title: 'Code violation in Austin', city: 'Austin', state: 'TX', occurred_at: daysAgo(12) },
        ],
        holler_matches: [
          { id: 11, user_id: 'u1', signal_id: 4, status: 'saved', created_at: daysAgo(12) },
          { id: 12, user_id: 'u2', signal_id: 3, status: 'saved', created_at: daysAgo(12) },
        ],
        holler_profiles: [prof('u1'), prof('u2', { alert_email: false })],
        holler_outcome_asks: [],
      },
    });
    await expect(JSON.stringify(run, null, 1)).toMatchFileSnapshot('./__snapshots__/off/moat-route.txt');
  });
});

describe('r44 off: the feed page renders the same', () => {
  it('app/app/page.tsx with every card kind and status, English and Spanish: the reads and the HTML', async () => {
    const { PAGE_MATCHES } = await import('./feed-items');
    for (const language of ['en', 'es'] as const) {
      const run = await renderAppPage({ matches: PAGE_MATCHES, now: '2026-11-30T15:00:00Z', profile: { language } });
      await expect(['## reads', ...run.reads, '## html', run.html].join('\n')).toMatchFileSnapshot(`./__snapshots__/off/page-${language}.html`);
    }
  });
});

describe('r44 off: card status writes are the same', () => {
  it('setMatchStatus and submitFeedback make the same calls', async () => {
    const calls: string[] = [];
    const fake = () => {
      const q: Record<string, unknown> = {};
      for (const m of ['select', 'update', 'upsert', 'eq', 'in', 'limit', 'insert', 'is', 'order']) {
        q[m] = (...a: unknown[]) => (calls.push(`${m}(${JSON.stringify(a)})`), q);
      }
      q.then = (res: (v: unknown) => unknown) => Promise.resolve({ data: [{ id: 1 }], error: null }).then(res);
      return q;
    };
    vi.resetModules();
    vi.doMock('@/lib/supabase/server', () => ({ createClient: async () => ({ from: (t: string) => (calls.push(`from(${t})`), fake()) }) }));
    vi.doMock('@/lib/auth/session', () => ({ getUser: async () => ({ id: 'u1' }) }));
    vi.doMock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({ from: (t: string) => (calls.push(`admin.from(${t})`), fake()), rpc: (...a: unknown[]) => (calls.push(`admin.rpc(${JSON.stringify(a)})`), Promise.resolve({ data: null, error: null })) }) }));
    const { setMatchStatus, submitFeedback } = await import('@/app/app/actions');
    const results: unknown[] = [];
    for (const s of ['saved', 'done', 'dismissed', 'new', 'bogus']) results.push(await setMatchStatus(41, s));
    results.push(await submitFeedback(70, 'led_to_work', 1200));
    vi.doUnmock('@/lib/supabase/server');
    vi.doUnmock('@/lib/auth/session');
    vi.doUnmock('@/lib/supabase/admin');
    await expect(JSON.stringify({ calls, results }, null, 1)).toMatchFileSnapshot('./__snapshots__/off/status-writes.txt');
  });
});

describe('r44 off: the door hanger page is the same', () => {
  it('plain, storm=1, and with a match reference (ignored while off)', async () => {
    vi.resetModules();
    vi.doMock('next/server', () => ({ connection: async () => undefined }));
    const profile = { user_id: 'u1', business_name: 'Sample Roofing Co', categories: ['roofing'], language: 'en', subscription_status: 'active', plan: 'starter', trial_ends_at: null, created_at: '2026-11-01T00:00:00Z' };
    vi.doMock('@/lib/auth/session', () => ({ requireProfile: async () => ({ user: { id: 'u1' }, profile }) }));
    vi.doMock('@/lib/supabase/server', () => ({ createClient: async () => { throw new Error('no db read expected while off'); } }));
    const Page = (await import('@/app/app/lists/door-hanger/page')).default;
    const out: string[] = [];
    for (const sp of [{}, { storm: '1' }, { match: '41' }]) {
      const el = await Page({ searchParams: Promise.resolve(sp), params: Promise.resolve({}) } as never);
      out.push(`## ${JSON.stringify(sp)}`, renderToStaticMarkup(el).replace(/></g, '>\n<'));
    }
    vi.doUnmock('next/server');
    vi.doUnmock('@/lib/auth/session');
    vi.doUnmock('@/lib/supabase/server');
    await expect(out.join('\n')).toMatchFileSnapshot('./__snapshots__/off/door-hanger.html');
  });
});
