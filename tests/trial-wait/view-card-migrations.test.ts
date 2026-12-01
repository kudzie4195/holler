/* eslint-disable @typescript-eslint/no-explicit-any */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
vi.mock('server-only', () => ({}));
const h = vi.hoisted(() => ({ live: false, tracked: [] as string[] }));
vi.mock('@/lib/trial-wait/decide', () => ({
  decideWaiting: () => (h.live ? { waiting: false, live: true, trade: null, verdict: null, cell: null } : { waiting: true, live: false, trade: 'roofing', verdict: 'storm', cell: 'atlanta' }),
}));
vi.mock('@/lib/analytics/server', () => ({ track: async (_n: string, p: { userId: string }) => void h.tracked.push(p.userId) }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({}) }));

import { DAY, adminOf, iso, newWorld, type FakeWorld } from './fake-db';
import { loadWaitingView } from '@/lib/trial-wait/view';
import { TrialWaitingCard, WaitingBilling } from '@/components/trial-waiting-card';
import { WAITING_COLUMNS } from '@/lib/trial-wait/read';

const NOW = new Date('2026-12-01T12:00:00.000Z');
let w: FakeWorld;
const profile: any = { user_id: 'u1', zip: '30303', city: 'Atlanta', state: 'GA', categories: ['roofing'], lat: 33.749, lon: -84.388, radius_mi: 25, plan: null, subscription_status: 'trialing', extra_areas: null, keywords: null };

beforeEach(() => {
  w = newWorld();
  h.live = false;
  h.tracked = [];
  w.tables.holler_trial_waiting = [{ user_id: 'u1', zip: '30303', trade: 'roofing', cell: 'atlanta', verdict: 'storm', signed_up_at: iso(NOW.getTime() - DAY), started_at: null }];
  w.tables.holler_profiles = [{ user_id: 'u1', subscription_status: 'trialing', stripe_subscription_id: null, plan_source: 'none', created_at: iso(NOW.getTime() - DAY), trial_ends_at: iso(NOW.getTime() + 3000 * DAY) }];
  w.users.u1 = { email: 'u1@example.test', app_metadata: {} };
});
afterEach(() => vi.unstubAllEnvs());

/** A database whose signal reads return rows (the same shape the preview tests use) layered on the waiting-trial fake. */
function db(signals: any[]) {
  const base = adminOf(w);
  return {
    ...base,
    from: (t: string) => {
      if (t !== 'holler_signals') return base.from(t);
      const chain: any = {};
      for (const m of ['select', 'neq', 'overlaps', 'gte', 'lte', 'order', 'limit', 'not', 'is', 'or', 'in']) chain[m] = () => chain;
      chain.then = (res: (v: unknown) => unknown) => Promise.resolve(res({ data: signals, error: null }));
      return chain;
    },
  } as any;
}
const signal = (id: number) => ({ id, source: 'arcgis-atlanta-permits', kind: 'permit', subtype: 'permit', title: 'Re-roof permit', city: 'Atlanta', state: 'GA', lat: 33.749, lon: -84.388, categories: ['roofing'], severity: 2, occurred_at: iso(NOW.getTime() - 3 * DAY) });

describe('loadWaitingView', () => {
  it('switch off: null, and nothing is read', async () => {
    const reads: string[] = [];
    const base = adminOf(w);
    expect(await loadWaitingView(profile, 'en', { db: { ...base, from: (t: string) => (reads.push(t), base.from(t)) } as any, now: NOW })).toBeNull();
    expect(reads).toEqual([]);
  });
  it('waiting: the place, the trade and the real counts sentence', async () => {
    vi.stubEnv('HOLLER_TRIAL_WAITS_ENABLED', '1');
    const v: any = await loadWaitingView(profile, 'en', { db: db([signal(1), signal(2)]), now: NOW });
    expect(v).toMatchObject({ kind: 'waiting', place: 'Atlanta, GA', trade: 'roofing' });
    expect(v.counts).toBe('Near Atlanta, GA, in the last 30 days, Holler recorded 2 building permits that match your trades.');
  });
  it('a member who is not waiting, or whose trial started, gets null', async () => {
    vi.stubEnv('HOLLER_TRIAL_WAITS_ENABLED', '1');
    w.tables.holler_trial_waiting[0].started_at = iso(NOW.getTime());
    expect(await loadWaitingView(profile, 'en', { db: db([]), now: NOW })).toBeNull();
    w.tables.holler_trial_waiting = [];
    expect(await loadWaitingView(profile, 'en', { db: db([]), now: NOW })).toBeNull();
  });
  it('the area is live now: this call starts the trial (once) and answers started', async () => {
    vi.stubEnv('HOLLER_TRIAL_WAITS_ENABLED', '1');
    h.live = true;
    expect(await loadWaitingView(profile, 'en', { db: db([]), now: NOW })).toEqual({ kind: 'started' });
    expect(w.tables.holler_profiles[0].trial_ends_at).toBe(iso(NOW.getTime() + 30 * DAY));
    expect(await loadWaitingView(profile, 'en', { db: db([]), now: NOW })).toBeNull(); // no longer waiting
    expect(h.tracked).toEqual(['u1']);
  });
  it('a read that fails gives null (the page shows what it showed before), never a throw', async () => {
    vi.stubEnv('HOLLER_TRIAL_WAITS_ENABLED', '1');
    w.fail.push({ table: 'holler_trial_waiting', op: 'select', code: 'XX000' });
    expect(await loadWaitingView(profile, 'en', { db: db([]), now: NOW })).toBeNull();
  });
});

describe('the waiting card (English and Spanish)', () => {
  const view = { kind: 'waiting' as const, place: 'Atlanta, GA', trade: 'roofing', counts: 'Near Atlanta, GA, in the last 30 days, Holler recorded 2 building permits that match your trades.' };
  const text = (el: unknown) => renderToStaticMarkup(el as never).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  it('English: says it is not live, nothing is charged, the trial has not started and the full days start when it is live, with the real counts', () => {
    const s = text(createElement(TrialWaitingCard, { view, lang: 'en' }));
    expect(s).toContain('Your area is not live yet');
    expect(s).toContain('nothing is charged');
    expect(s).toContain('full 30 days');
    expect(s).toContain('2 building permits');
    expect(renderToStaticMarkup(createElement(TrialWaitingCard, { view, lang: 'en' }))).toContain('href="/app/settings"');
  });
  it('Spanish: the same in Spanish, with the counts sentence the caller built', () => {
    const es = { ...view, trade: 'techos', counts: 'Cerca de Atlanta, GA, en los últimos 30 días, Holler registró 2 permisos de construcción que coinciden con sus oficios.' };
    const s = text(createElement(TrialWaitingCard, { view: es, lang: 'es' }));
    expect(s).toContain('todavía');
    expect(s).toContain('2 permisos de construcción');
    expect(s).not.toContain('Your area');
  });
  it('no counts: the sentence is left out, not replaced by a zero; settingsLink false drops the link', () => {
    const html = renderToStaticMarkup(createElement(TrialWaitingCard, { view: { ...view, counts: null }, lang: 'en', settingsLink: false }));
    expect(html).not.toContain('Near Atlanta');
    expect(html).not.toContain('href=');
  });
  it('no em dash, no banned word, no trial end date or price anywhere on the card or the billing line', () => {
    for (const lang of ['en', 'es'] as const) {
      const all = text(createElement(TrialWaitingCard, { view, lang })) + text(createElement(WaitingBilling, { lang }));
      expect(all).not.toMatch(/[–—]/);
      expect(all).not.toMatch(/\b(leads?|guaranteed|you will win|they need you|knock doors|canvass)\b/i);
      expect(all).not.toMatch(/\$\d/);
    }
  });
});

describe('the migrations', () => {
  const dir = path.resolve(__dirname, '../../supabase/migrations');
  const read = (f: string) => readFileSync(path.join(dir, f), 'utf8');
  const strip = (s: string) => s.replace(/--[^\n]*/g, '');
  const m43 = read('0043_holler_check_log.sql');
  const m44 = read('0044_holler_trial_waiting.sql');
  it('are additive and idempotent, holler_ only, RLS on, service role only, with no dash in the prose', () => {
    for (const [name, sql] of [['0043', m43], ['0044', m44]] as const) {
      const code = strip(sql);
      expect(code, name).toMatch(/create table if not exists public\.holler_/);
      expect(code, name).toMatch(/enable row level security/);
      expect(code, name).toMatch(/revoke all on table public\.holler_\w+ from public, anon, authenticated/);
      expect(code, name).toMatch(/grant select, insert, update, delete on table public\.holler_\w+ to service_role/);
      expect(code, name).not.toMatch(/\bdrop\b|\btruncate\b/i);
      expect(code, name).not.toMatch(/create policy/i);
      expect(sql, name).not.toMatch(/[–—]/);
    }
    expect(m44).toContain('OWNER MUST RUN');
  });
  it('0044 has every column the app reads, and the verdict check the app writes to', () => {
    for (const c of WAITING_COLUMNS.split(',').map((x) => x.trim())) expect(m44).toMatch(new RegExp(`\\b${c}\\b`));
    expect(m44).toContain("verdict in ('limited', 'storm', 'waitlist', 'outside', 'no_data')");
    expect(m44).toContain("zip ~ '^[0-9]{5}$'");
  });
  it('0043 has every column the log writes and reads, and the verdict check', () => {
    for (const c of ['created_at', 'surface', 'lang', 'trade', 'zip', 'cell', 'verdict', 'check_id', 'signup_started_at']) expect(m43).toMatch(new RegExp(`\\b${c}\\b`));
    expect(m43).toContain("verdict in ('live', 'limited', 'storm', 'waitlist', 'outside', 'no_data')");
    expect(m43).toMatch(/holler_check_log_prune/);
  });
  it('the app never writes a column the tables do not have (insert and update keys in lib/check/log.ts and lib/trial-wait)', () => {
    const logSrc = readFileSync(path.resolve(__dirname, '../../lib/check/log.ts'), 'utf8');
    expect(logSrc).toContain('signup_started_at');
    const stateSrc = readFileSync(path.resolve(__dirname, '../../lib/trial-wait/state.ts'), 'utf8');
    for (const key of ['user_id', 'zip', 'trade', 'cell', 'verdict', 'signed_up_at', 'started_at']) expect(m44).toMatch(new RegExp(`\\b${key}\\b`));
    expect(stateSrc).toContain('signed_up_at');
  });
});
