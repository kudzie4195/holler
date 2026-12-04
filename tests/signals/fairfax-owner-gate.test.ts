// Round 48 review P2: the Fairfax upload page and action. Both refuse with HOLLER_FAIRFAX_UPLOAD_ENABLED off, with the manual bids switch
// off, when signed out, for any account but HOLLER_OWNER_USER_ID, and when the owner id is not configured; neither builds a database client
// before the gate has passed.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { FakeDb } from '../ops/fakedb';

vi.mock('server-only', () => ({}));

const h = vi.hoisted(() => ({
  user: null as null | { id: string },
  db: null as unknown,
  adminClient: vi.fn(() => h.db),
}));
vi.mock('@/lib/auth/session', () => ({ getUser: async () => h.user }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: h.adminClient }));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
}));

import { fairfaxUploadAction } from '@/app/app/owner/fairfax/actions';
import OwnerFairfaxPage from '@/app/app/owner/fairfax/page';

const OWNER_ID = '6f1c2d3e-4a5b-4c6d-8e7f-0123456789ab';
const MEMBER_ID = '11111111-2222-4333-8444-555555555555';
const CSV = 'Date,Record Number,Record Type,Description,Address,Status,Contractor\n11/26/2026,BLDR-1,Residential Mechanical,Replace furnace,"4512 ELM ST, ANNANDALE VA 22003",Issued,COOL AIR LLC\n';

function form(intent: 'check' | 'save'): FormData {
  const f = new FormData();
  f.set('csv', CSV);
  f.set('intent', intent);
  return f;
}

type Case = { name: string; set: () => void };
const REFUSED: Case[] = [
  { name: 'Fairfax switch off', set: () => vi.stubEnv('HOLLER_FAIRFAX_UPLOAD_ENABLED', '') },
  { name: 'manual bids switch off', set: () => vi.stubEnv('HOLLER_MANUAL_BIDS_ENABLED', '') },
  { name: 'signed out', set: () => { h.user = null; } },
  { name: 'not the owner', set: () => { h.user = { id: MEMBER_ID }; } },
  { name: 'owner id not configured', set: () => vi.stubEnv('HOLLER_OWNER_USER_ID', '') },
];

beforeEach(() => {
  vi.stubEnv('HOLLER_FAIRFAX_UPLOAD_ENABLED', '1');
  vi.stubEnv('HOLLER_MANUAL_BIDS_ENABLED', '1');
  vi.stubEnv('HOLLER_OWNER_USER_ID', OWNER_ID);
  h.user = { id: OWNER_ID };
  h.db = new FakeDb({ holler_source_samples: [] });
  h.adminClient.mockClear();
});
afterEach(() => vi.unstubAllEnvs());

describe('Fairfax upload page', () => {
  it('renders for the owner with both switches on', async () => {
    const html = renderToStaticMarkup(await OwnerFairfaxPage());
    expect(html).toContain('Fairfax County permits: weekly upload');
    expect(h.adminClient).not.toHaveBeenCalled();
  });
  for (const c of REFUSED) {
    it(`is a 404: ${c.name}`, async () => {
      c.set();
      await expect(OwnerFairfaxPage()).rejects.toThrow('NEXT_NOT_FOUND');
      expect(h.adminClient).not.toHaveBeenCalled();
    });
  }
});

describe('Fairfax upload action', () => {
  it('the owner can check (no write) and save (samples only)', async () => {
    const check = await fairfaxUploadAction(null, form('check'));
    expect(check).toMatchObject({ ok: true, saved: null, kept: 1, intent: 'check' });
    expect(h.adminClient).not.toHaveBeenCalled();
    const save = await fairfaxUploadAction(null, form('save'));
    expect(save).toMatchObject({ ok: true, saved: 1, intent: 'save' });
    expect(h.adminClient).toHaveBeenCalledTimes(1);
    expect((h.db as FakeDb).tables.holler_source_samples.map((r) => r.source)).toEqual(['upload-fairfax-permits']);
  });
  for (const c of REFUSED) {
    it(`answers not found and touches nothing: ${c.name}`, async () => {
      c.set();
      for (const intent of ['check', 'save'] as const) {
        expect(await fairfaxUploadAction(null, form(intent))).toEqual({ ok: false, error: 'not_found', intent });
      }
      expect(h.adminClient).not.toHaveBeenCalled();
      expect((h.db as FakeDb).tables.holler_source_samples).toHaveLength(0);
    });
  }
});
