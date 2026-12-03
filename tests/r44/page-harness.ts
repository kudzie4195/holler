// Round 44 (review P2-2): the REAL feed page (app/app/page.tsx, loader and render) and the REAL moat cron route, run over in-memory data,
// so a switch-off test catches a leak in the entry points themselves, not only in the components below them. The calling test file must
// mock 'server-only' at the top (vi.mock), as every test of server modules does.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { vi } from 'vitest';
import { makeFake } from './fake';
import { makeDb } from '../moat/fakedb';

export const PAGE_PROFILE = {
  user_id: 'u1',
  business_name: 'Sample Roofing Co',
  categories: ['roofing', 'landscaping'],
  zip: '30060',
  city: 'Marietta',
  state: 'GA',
  lat: 33.9526,
  lon: -84.5499,
  radius_mi: 25,
  alert_email: true,
  subscription_status: 'active',
  plan: 'pro',
  trial_ends_at: null,
  created_at: '2026-10-01T00:00:00Z',
  email_verified_at: '2026-10-01T00:00:00Z',
  extra_areas: null,
  keywords: null,
  language: 'en',
};

export interface PageRun {
  html: string;
  reads: string[];
}

/** Renders /app for member u1 at `now` with these match rows (each with its `signal` object) and env. */
export async function renderAppPage(opts: { matches: Array<Record<string, unknown>>; now: string; env?: Record<string, string>; profile?: Record<string, unknown>; contacts?: Map<number, unknown[]> }): Promise<PageRun> {
  vi.resetModules();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(opts.now));
  // Production has the bid switches on (COMMON.md round 35), so the feed shows bids here too.
  vi.stubEnv('HOLLER_BIDS_ENABLED', '1');
  vi.stubEnv('HOLLER_LOCAL_BIDS_ENABLED', '1');
  for (const [k, v] of Object.entries(opts.env ?? {})) vi.stubEnv(k, v);
  const profile = { ...PAGE_PROFILE, ...(opts.profile ?? {}) };
  const member = makeFake({ holler_matches: opts.matches.map((m) => ({ user_id: 'u1', ...m })), holler_signal_feedback: [], holler_act_outcomes: [] });
  const admin = makeFake({});
  vi.doMock('@/lib/auth/session', () => ({ requireProfile: async () => ({ user: { id: 'u1' }, profile }), getUser: async () => ({ id: 'u1' }), getProfile: async () => profile }));
  vi.doMock('@/lib/auth/trial', () => ({ repairShortTrial: async () => null }));
  vi.doMock('@/lib/supabase/server', () => ({ createClient: async () => member }));
  vi.doMock('@/lib/supabase/admin', () => ({ createAdminClient: () => admin }));
  vi.doMock('@/lib/signals/source-state-snapshot', () => ({ loadSourceStateSnapshot: async () => null }));
  vi.doMock('@/lib/outreach/loader', () => ({ loadMemberContacts: async () => opts.contacts ?? new Map() }));
  vi.doMock('@/lib/lists/load', async (orig) => ({ ...(await orig<object>()), stormCardLinks: async () => new Map() }));
  vi.doMock('@/lib/ai', async (orig) => ({ ...(await orig<object>()), notesFor: async () => new Map(), scoresFor: async () => new Map() }));
  vi.doMock('@/components/coming-next-member', () => ({ ComingNextForMember: () => null }));
  vi.doMock('@/app/app/actions', () => ({ setMatchStatus: async () => ({ ok: true }), getRequestReplyStates: async () => ({}), submitFeedback: async () => ({ ok: true }), submitOutcome: async () => ({ ok: true }) }));
  try {
    const AppHome = (await import('@/app/app/page')).default;
    const el = await AppHome({ searchParams: Promise.resolve({}), params: Promise.resolve({}) } as never);
    const html = renderToStaticMarkup(createElement('div', null, el)).replace(/></g, '>\n<');
    return { html, reads: [...member.reads, ...admin.reads.map((r: string) => `admin ${r}`)] };
  } finally {
    vi.unstubAllEnvs();
    vi.useRealTimers();
    for (const m of ['@/lib/auth/session', '@/lib/auth/trial', '@/lib/supabase/server', '@/lib/supabase/admin', '@/lib/signals/source-state-snapshot', '@/lib/outreach/loader', '@/lib/lists/load', '@/lib/ai', '@/components/coming-next-member', '@/app/app/actions']) vi.doUnmock(m);
  }
}

export interface MoatRun {
  json: Record<string, unknown>;
  sent: Array<{ to: string; subject: string; text: string }>;
  writes: unknown[];
  tables: Record<string, unknown[]>;
}

/** Runs the REAL moat cron GET once at `now` over these tables (tests/moat/fakedb.ts), with `env`. */
export async function runMoatRoute(opts: { tables: Record<string, Array<Record<string, unknown>>>; users: Record<string, string>; now: string; env?: Record<string, string>; db?: ReturnType<typeof makeDb> }): Promise<MoatRun> {
  vi.resetModules();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(opts.now));
  vi.stubEnv('CRON_SECRET', 's3cret');
  vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'https://localholler.com');
  for (const [k, v] of Object.entries(opts.env ?? {})) vi.stubEnv(k, v);
  const db = opts.db ?? makeDb(opts.tables, { users: opts.users });
  const sent: MoatRun['sent'] = [];
  vi.doMock('@/lib/supabase/admin', () => ({ createAdminClient: () => db }));
  vi.doMock('@/lib/email', async (orig) => ({ ...(await orig<object>()), sendEmail: async (m: { to: string; subject: string; text: string }) => (sent.push({ to: m.to, subject: m.subject, text: m.text }), { ok: true, id: 'x' }) }));
  try {
    const { GET } = await import('@/app/api/cron/moat/route');
    const res = await GET(new Request('http://localhost/api/cron/moat', { headers: { authorization: 'Bearer s3cret' } }));
    const json = (await res.json()) as Record<string, unknown>;
    delete json.ms;
    return { json, sent, writes: db.writes, tables: db.tables };
  } finally {
    vi.unstubAllEnvs();
    vi.useRealTimers();
    for (const m of ['@/lib/supabase/admin', '@/lib/email']) vi.doUnmock(m);
  }
}
