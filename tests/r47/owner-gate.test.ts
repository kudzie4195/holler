// Round 47 review P1-2: the owner gate of the request queue. Every action, the gate itself, the page and the proxy refuse with the switch
// off, when signed out, and for any account but HOLLER_OWNER_USER_ID, and none of them builds a database client or a mail sender first.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('server-only', () => ({}));

const h = vi.hoisted(() => ({
  user: null as null | { id: string; email?: string },
  sub: null as string | null,
  adminClient: vi.fn(() => ({ marker: 'admin' })),
  requestDeps: vi.fn(() => ({ marker: 'deps' })),
  markHandled: vi.fn(async () => ({ ok: true, message: 'Marked handled.' })),
  closeNoMatch: vi.fn(async () => ({ ok: true, message: 'Closed.' })),
  inviteBusiness: vi.fn(async () => ({ ok: true, message: 'Invite sent.' })),
  listQueue: vi.fn(async () => ({ waiting: [], done: [] })),
}));

vi.mock('@/lib/auth/session', () => ({ getUser: async () => h.user }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: h.adminClient }));
vi.mock('@/lib/requests/deps', () => ({ requestDeps: h.requestDeps }));
vi.mock('@/lib/requests/owner', () => ({ markHandled: h.markHandled, closeNoMatch: h.closeNoMatch, inviteBusiness: h.inviteBusiness, listQueue: h.listQueue }));
vi.mock('@/lib/requests/cache', () => ({ expireRequestPages: () => true }));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
}));
vi.mock('@supabase/ssr', () => ({
  createServerClient: () => ({ auth: { getClaims: async () => ({ data: h.sub ? { claims: { sub: h.sub } } : null }) } }),
}));

import { requestOwnerGate } from '@/lib/requests/owner-gate';
import { ownerRequestsPathAllowed } from '@/lib/signals/manual-bids/owner-id';
import { closeNoMatchAction, inviteAction, markHandledAction } from '@/app/app/owner/requests/actions';
import OwnerRequestsPage from '@/app/app/owner/requests/page';

const OWNER_ID = '6f1c2d3e-4a5b-4c6d-8e7f-0123456789ab';
const MEMBER_ID = '11111111-2222-4333-8444-555555555555';
const REQ_ID = '22222222-3333-4444-8555-666666666666';

function form(fields: Record<string, string>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
}
const ACTIONS = [
  ['markHandledAction', () => markHandledAction(null, form({ id: REQ_ID, note: 'x' })), h.markHandled],
  ['closeNoMatchAction', () => closeNoMatchAction(null, form({ id: REQ_ID })), h.closeNoMatch],
  ['inviteAction', () => inviteAction(null, form({ id: REQ_ID, email: 'a@b.test', name: 'Peach Roofing', confirm: 'on' })), h.inviteBusiness],
] as const;

type Case = { name: string; set: () => void };
const REFUSED: Case[] = [
  { name: 'switch off', set: () => { vi.stubEnv('HOLLER_REQUEST_ROUTING', ''); h.user = { id: OWNER_ID }; h.sub = OWNER_ID; } },
  { name: 'signed out', set: () => { h.user = null; h.sub = null; } },
  { name: 'not the owner', set: () => { h.user = { id: MEMBER_ID, email: 'owner@example.com' }; h.sub = MEMBER_ID; } },
  { name: 'owner id not configured', set: () => { vi.stubEnv('HOLLER_OWNER_USER_ID', ''); h.user = { id: OWNER_ID }; h.sub = OWNER_ID; } },
];

beforeEach(() => {
  vi.stubEnv('HOLLER_REQUEST_ROUTING', '1');
  vi.stubEnv('HOLLER_REQUEST_INVITES', '1');
  vi.stubEnv('HOLLER_MANUAL_BIDS_ENABLED', '1');
  vi.stubEnv('HOLLER_OWNER_USER_ID', OWNER_ID);
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://example.supabase.co');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'anon-key-for-tests');
  h.user = { id: OWNER_ID };
  h.sub = OWNER_ID;
  for (const f of [h.adminClient, h.requestDeps, h.markHandled, h.closeNoMatch, h.inviteBusiness, h.listQueue]) f.mockClear();
});
afterEach(() => vi.unstubAllEnvs());

describe('requestOwnerGate', () => {
  it('passes only the configured owner with HOLLER_REQUEST_ROUTING on', async () => {
    expect(await requestOwnerGate()).toEqual({ ok: true, userId: OWNER_ID });
    const reasons: Record<string, string> = { 'switch off': 'off', 'signed out': 'signed_out', 'not the owner': 'not_owner', 'owner id not configured': 'not_owner' };
    for (const c of REFUSED) {
      c.set();
      expect(await requestOwnerGate(), c.name).toEqual({ ok: false, reason: reasons[c.name] });
      vi.stubEnv('HOLLER_REQUEST_ROUTING', '1');
      vi.stubEnv('HOLLER_OWNER_USER_ID', OWNER_ID);
    }
  });
  it('the manual bids switch does not open the request queue', async () => {
    vi.stubEnv('HOLLER_REQUEST_ROUTING', '');
    expect(await requestOwnerGate()).toEqual({ ok: false, reason: 'off' });
  });
});

describe('the three owner actions', () => {
  for (const [name, run, service] of ACTIONS) {
    for (const c of REFUSED) {
      it(`${name}: ${c.name} -> "Not found.", no client, no service call`, async () => {
        c.set();
        expect(await run()).toMatchObject({ ok: false, error: 'Not found.' });
        expect(h.requestDeps).not.toHaveBeenCalled();
        expect(h.adminClient).not.toHaveBeenCalled();
        expect(service).not.toHaveBeenCalled();
      });
    }
    it(`${name}: the owner gets through to the service`, async () => {
      expect(await run()).toMatchObject({ ok: true });
      expect(service).toHaveBeenCalledTimes(1);
    });
  }
});

describe('the page', () => {
  for (const c of REFUSED) {
    it(`${c.name}: notFound, nothing read`, async () => {
      c.set();
      await expect(OwnerRequestsPage()).rejects.toThrow('NEXT_NOT_FOUND');
      expect(h.adminClient).not.toHaveBeenCalled();
      expect(h.listQueue).not.toHaveBeenCalled();
    });
  }
  it('the owner sees the queue', async () => {
    await expect(OwnerRequestsPage()).resolves.toBeTruthy();
    expect(h.listQueue).toHaveBeenCalledTimes(1);
  });
});

describe('the proxy', () => {
  async function statusFor(path: string): Promise<number> {
    const { updateSession } = await import('@/lib/supabase/proxy');
    return (await updateSession(new NextRequest(`https://localholler.com${path}`))).status;
  }
  it('ownerRequestsPathAllowed', () => {
    expect(ownerRequestsPathAllowed(OWNER_ID)).toBe(true);
    expect(ownerRequestsPathAllowed(MEMBER_ID)).toBe(false);
    expect(ownerRequestsPathAllowed(null)).toBe(false);
    vi.stubEnv('HOLLER_REQUEST_ROUTING', '');
    expect(ownerRequestsPathAllowed(OWNER_ID)).toBe(false);
  });
  for (const c of REFUSED) {
    it(`/app/owner/requests: ${c.name} -> 404`, async () => {
      c.set();
      expect(await statusFor('/app/owner/requests')).toBe(404);
    });
  }
  it('/app/owner/requests: 200 for the owner; /app/owner/bids still follows its own switch', async () => {
    expect(await statusFor('/app/owner/requests')).toBe(200);
    vi.stubEnv('HOLLER_REQUEST_ROUTING', '');
    expect(await statusFor('/app/owner/bids')).toBe(200);
    vi.stubEnv('HOLLER_MANUAL_BIDS_ENABLED', '');
    vi.stubEnv('HOLLER_REQUEST_ROUTING', '1');
    expect(await statusFor('/app/owner/requests')).toBe(200);
    expect(await statusFor('/app/owner/bids')).toBe(404);
  });
});
