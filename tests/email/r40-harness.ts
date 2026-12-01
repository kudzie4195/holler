// Round 40: the REAL notify route (app/api/cron/notify/route.ts) run over real Holler records (tests/email/fixtures/r40-alert-fixtures.json:
// Gwinnett County bids, Austin violations and permits, Chicago violations, read on 2026-12-01) through a fake admin client. Records every
// table read (with its column list), every write and every email the route sends, so a test can prove the run is byte-for-byte what it was.
import { vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

export interface FixtureMatch {
  id: number;
  user_id: string;
  created_at: string;
  distance_mi: number | null;
  alert_hold: string | null;
  signal: Record<string, unknown>;
}
export interface Fixtures {
  a: FixtureMatch[];
  b: FixtureMatch[];
  c: FixtureMatch[];
  d: FixtureMatch[];
  contacts: Array<{ signalId: number; role: string; name: string }>;
  now: string;
}

export function loadFixtures(): Fixtures {
  return JSON.parse(fs.readFileSync(path.resolve(__dirname, './fixtures/r40-alert-fixtures.json'), 'utf8')) as Fixtures;
}

export interface ScenarioProfile {
  user_id: string;
  alert_email: boolean;
  business_name: string;
  categories: string[];
  plan: string | null;
  subscription_status: string;
  trial_ends_at: string | null;
  last_notified_at: string | null;
  email_verified_at: string;
  created_at: string;
  language?: string;
  zip?: string;
  city?: string;
  state?: string;
  lat?: number;
  lon?: number;
  radius_mi?: number;
  extra_areas?: unknown;
  keywords?: string[];
  alert_mode?: string | null;
  last_recap_at?: string | null;
}

export const PROFILES: Record<'a' | 'b' | 'c' | 'd', ScenarioProfile> = {
  a: { user_id: 'a', alert_email: true, business_name: 'Sample Roofing Co', categories: ['roofing'], plan: 'starter', subscription_status: 'trialing', trial_ends_at: '2026-12-29T00:00:00Z', last_notified_at: '2026-11-30T21:00:00Z', email_verified_at: '2026-11-01T00:00:00Z', created_at: '2026-11-29T00:00:00Z', zip: '30060', city: 'Marietta', state: 'GA', lat: 33.9526, lon: -84.5499, radius_mi: 25 },
  b: { user_id: 'b', alert_email: true, business_name: 'Sample Landscaping Co', categories: ['landscaping'], plan: 'starter', subscription_status: 'trialing', trial_ends_at: '2026-12-31T00:00:00Z', last_notified_at: null, email_verified_at: '2026-11-01T00:00:00Z', created_at: '2026-12-01T00:00:00Z', zip: '78701', city: 'Austin', state: 'TX', lat: 30.2711, lon: -97.7431, radius_mi: 25 },
  c: { user_id: 'c', alert_email: true, business_name: 'Sample Painting and Building Co', categories: ['painting', 'general-contractor'], plan: 'pro', subscription_status: 'active', trial_ends_at: null, last_notified_at: '2026-11-30T14:00:00Z', email_verified_at: '2026-11-01T00:00:00Z', created_at: '2026-10-01T00:00:00Z', zip: '60614', city: 'Chicago', state: 'IL', lat: 41.9229, lon: -87.6504, radius_mi: 25, extra_areas: [{ zip: '60615', city: 'Chicago', state: 'IL', lat: 41.8022, lon: -87.6006 }], keywords: ['porch'] },
  d: { user_id: 'd', alert_email: true, business_name: 'Sample Landscaping Co', categories: ['landscaping'], plan: 'starter', subscription_status: 'trialing', trial_ends_at: '2026-12-31T00:00:00Z', last_notified_at: null, email_verified_at: '2026-11-01T00:00:00Z', created_at: '2026-12-01T00:00:00Z', zip: '78701', city: 'Austin', state: 'TX', lat: 30.2711, lon: -97.7431, radius_mi: 25 },
};

export interface RunLog {
  reads: string[];
  writes: string[];
  emails: Array<{ to: string; subject: string; html: string; text: string; headers?: Record<string, string> }>;
  json: Record<string, unknown>;
}

/** Copies each row so a route that edits its rows never edits the fixture. */
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

/**
 * A chainable fake of the parts of the Supabase client the notify route uses. `extra` answers reads of other tables (by table name)
 * and of holler_matches with notified = true (the "still open" read of the redesign).
 */
function adminFake(log: RunLog, matches: FixtureMatch[], profiles: ScenarioProfile[], extra: { notifiedMatches?: FixtureMatch[]; recapMatches?: FixtureMatch[]; emailedSignals?: number[]; failColumns?: RegExp } = {}) {
  return {
    from(table: string) {
      const q: Record<string, unknown> = {};
      const filters: string[] = [];
      let cols = '';
      let patch: unknown = null;
      let op = 'select';
      const record = () => log.reads.push(`${table} | ${cols} | ${filters.join(' ')}`);
      const rowsFor = (): { data: unknown; error: unknown } => {
        if (extra.failColumns && extra.failColumns.test(cols)) return { data: null, error: { code: '42703', message: `column does not exist: ${cols}` } };
        if (table === 'holler_matches') {
          if (filters.includes('eq:notified=true')) return { data: clone(extra.notifiedMatches ?? []), error: null };
          // The Monday recap reads the member's last 7 days without a notified filter.
          if (!filters.includes('eq:notified=false') && extra.recapMatches) return { data: clone(extra.recapMatches), error: null };
          return { data: clone(matches), error: null };
        }
        if (table === 'holler_profiles') return { data: clone(filters.includes('eq:alert_mode=recap_only') ? profiles.filter((p) => p.alert_mode === 'recap_only') : profiles), error: null };
        if (table === 'holler_alert_log' && extra.emailedSignals) return { data: extra.emailedSignals.map((signal_id) => ({ signal_id })), error: null };
        return { data: [], error: null };
      };
      q.select = (c: string) => ((cols = c), q);
      for (const m of ['eq', 'is', 'gte', 'lte', 'lt', 'not', 'order', 'limit', 'neq', 'gt']) {
        q[m] = (...args: unknown[]) => (filters.push(`${m}:${args.map((a) => (typeof a === 'object' ? JSON.stringify(a) : String(a))).join('=')}`), q);
      }
      q.range = (a: number, b: number) => {
        record();
        if (op === 'select') {
          const r = rowsFor();
          return Promise.resolve(Array.isArray(r.data) ? { data: (r.data as unknown[]).slice(a, b + 1), error: null } : r);
        }
        return Promise.resolve({ data: [], error: null });
      };
      q.update = (p: unknown) => ((patch = p), (op = 'update'), q);
      q.insert = (row: unknown) => (log.writes.push(`${table} insert ${JSON.stringify(row)}`), Promise.resolve({ error: null }));
      q.upsert = (row: unknown) => (log.writes.push(`${table} upsert ${JSON.stringify(row)}`), Promise.resolve({ error: null }));
      q.in = (col: string, ids: unknown) => {
        filters.push(`in:${col}=${JSON.stringify(ids)}`);
        return q;
      };
      q.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => {
        if (op === 'update') {
          log.writes.push(`${table} update ${JSON.stringify(patch)} ${filters.join(' ')}`);
          return Promise.resolve({ data: null, error: null }).then(res, rej);
        }
        record();
        return Promise.resolve(rowsFor()).then(res, rej);
      };
      return q;
    },
    rpc: () => Promise.resolve({ data: null, error: null }),
    auth: { admin: { getUserById: async (id: string) => ({ data: { user: { email: `${id}@member.test` } }, error: null }) } },
  };
}

/**
 * Runs the real notify GET once at `now` for the given members and matches, with `env` stubbed (the switches), and returns everything
 * it read, wrote and sent. Contacts for the Austin permits come from the fixture (the contractor names the permits carry).
 */
export async function runNotify(opts: {
  matches: FixtureMatch[];
  profiles: ScenarioProfile[];
  now: string;
  env?: Record<string, string>;
  contacts?: Fixtures['contacts'];
  notifiedMatches?: FixtureMatch[];
  recapMatches?: FixtureMatch[];
  /** holler_alert_log rows with emailed_at for these signal ids (the still-open read). */
  emailedSignals?: number[];
  failColumns?: RegExp;
}): Promise<RunLog> {
  const log: RunLog = { reads: [], writes: [], emails: [], json: {} };
  vi.resetModules();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(opts.now));
  vi.stubEnv('CRON_SECRET', 's3cret');
  vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'https://localholler.com');
  vi.stubEnv('SUPPORT_EMAIL', 'support@localholler.com');
  // Production has the bid switches on (COMMON.md round 35): the Gwinnett bids are emailed there, so they are here.
  vi.stubEnv('HOLLER_BIDS_ENABLED', '1');
  vi.stubEnv('HOLLER_LOCAL_BIDS_ENABLED', '1');
  for (const [k, v] of Object.entries(opts.env ?? {})) vi.stubEnv(k, v);
  vi.doMock('server-only', () => ({}));
  vi.doMock('@/lib/supabase/admin', () => ({ createAdminClient: () => adminFake(log, opts.matches, opts.profiles, { notifiedMatches: opts.notifiedMatches, recapMatches: opts.recapMatches, emailedSignals: opts.emailedSignals, failColumns: opts.failColumns }) }));
  const contacts = opts.contacts ?? [];
  vi.doMock('@/lib/outreach/loader', async (orig) => {
    const real = await orig<typeof import('@/lib/outreach/loader')>();
    return {
      ...real,
      loadMemberContacts: async (o: { signalIds: number[] }) => {
        const out = new Map<number, Array<{ signalId: number; role: string; name: string }>>();
        for (const c of contacts) if (o.signalIds.includes(c.signalId)) out.set(c.signalId, [...(out.get(c.signalId) ?? []), c]);
        return out;
      },
    };
  });
  vi.doMock('@/lib/push/notify', () => ({ pushNewMatches: async () => ({}) }));
  vi.doMock('@/lib/email', async (orig) => {
    const real = await orig<typeof import('@/lib/email')>();
    return {
      ...real,
      sendEmail: async (m: { to: string; subject: string; html: string; text: string; headers?: Record<string, string> }) => (log.emails.push({ to: m.to, subject: m.subject, html: m.html, text: m.text, headers: m.headers }), { ok: true, id: 'x' }),
    };
  });
  try {
    const GET = (await import('@/app/api/cron/notify/route')).GET;
    const res = await GET(new Request('http://localhost/api/cron/notify', { headers: { authorization: 'Bearer s3cret' } }));
    const json = (await res.json()) as Record<string, unknown>;
    delete json.ms;
    log.json = json;
  } finally {
    vi.unstubAllEnvs();
    vi.useRealTimers();
    vi.doUnmock('@/lib/supabase/admin');
    vi.doUnmock('@/lib/outreach/loader');
    vi.doUnmock('@/lib/push/notify');
    vi.doUnmock('@/lib/email');
  }
  return log;
}
