// The owner lookup probe's optional role= (contractor | business): the SAME name rule the alert run applies to a contact of that role
// (lookupBusiness with input.role: isStoredContactName for the role AND nameRefusal), never a looser one. No role: unchanged.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ENV, dbWithoutCache, fakeFetch, item } from '../enrich/helpers';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.doUnmock('@/lib/supabase/admin');
  vi.restoreAllMocks();
});

async function probe(qs: string) {
  vi.resetModules();
  vi.stubEnv('CRON_SECRET', 's3cret');
  for (const k of ['DATAFORSEO_LOGIN', 'DATAFORSEO_PASSWORD'] as const) vi.stubEnv(k, ENV[k]);
  for (const k of ['DATAFORSEO_MONTHLY_CAP_USD', 'HOLLER_LOOKUP_MAX_PER_DAY', 'HOLLER_LOOKUP_MAX_PER_RUN', 'HOLLER_LOOKUP_DRY_RUN']) vi.stubEnv(k, '');
  const fetchImpl = fakeFetch([item()]);
  vi.stubGlobal('fetch', fetchImpl);
  vi.doMock('server-only', () => ({}));
  const store = dbWithoutCache('PGRST205');
  vi.doMock('@/lib/supabase/admin', () => ({ createAdminClient: () => store }));
  const { GET } = await import('@/app/api/admin/lookup-probe/route');
  const res = await GET(new Request(`https://localholler.com/api/admin/lookup-probe${qs}`, { headers: { authorization: 'Bearer s3cret' } }));
  return { res, body: (await res.json()) as Record<string, unknown>, fetchImpl };
}
const q = (name: string, extra = '') => `?name=${encodeURIComponent(name)}&city=Atlanta&state=GA&dry=1${extra}`;

describe('lookup probe role=', () => {
  it('no role: unchanged (strict checks only, no role or nameChecks in the answer)', async () => {
    const { res, body, fetchImpl } = await probe(q('Jurassic Parc Lawn Care'));
    expect(res.status).toBe(200);
    expect(body).toEqual({ status: 'skipped', path: 'city', wouldAttach: null, reason: 'not_business', costUsd: 0, estimateUsd: expect.any(Number) });
    expect(fetchImpl).not.toHaveBeenCalled();
    const ok = await probe(q('Peachtree Roofing LLC'));
    expect(ok.body).toMatchObject({ status: 'skipped', reason: 'dry_run' });
    expect(ok.body).not.toHaveProperty('role');
  });

  it('an unknown role is 400 invalid_role, no call', async () => {
    for (const r of ['owner', 'site', 'applicant', '1']) {
      const { res, body, fetchImpl } = await probe(q('Peachtree Roofing LLC', `&role=${r}`));
      expect(res.status, r).toBe(400);
      expect(body).toEqual({ error: 'invalid_role' });
      expect(fetchImpl).not.toHaveBeenCalled();
    }
  });

  it('role=contractor refuses what the alert run refuses and says which rule refused', async () => {
    const a = await probe(q('Jurassic Parc Lawn Care', '&role=contractor'));
    expect(a.body).toMatchObject({ status: 'skipped', reason: 'not_business', role: 'contractor', nameChecks: { roleRule: false, strictRule: false } });
    // The contractor trade-name rule accepts it, the strict classifier does not: the alert run never looks it up either.
    const b = await probe(q('NEW LIGHT ELECTRIC INC', '&role=contractor'));
    expect(b.body).toMatchObject({ status: 'skipped', reason: 'not_business', role: 'contractor', nameChecks: { roleRule: true, strictRule: false } });
    for (const r of [a, b]) expect(r.fetchImpl).not.toHaveBeenCalled();
  });

  it('role=contractor and role=business pass a name the run would look up (case-insensitive), with no nameChecks', async () => {
    for (const r of ['contractor', 'BUSINESS']) {
      const { body } = await probe(q('Peachtree Roofing LLC', `&role=${r}`));
      expect(body).toMatchObject({ status: 'skipped', reason: 'dry_run', role: r.toLowerCase() });
      expect(body).not.toHaveProperty('nameChecks');
    }
  });

  it('parity: the probe with a role refuses a name exactly when the alert run (lookupKey with that role) does', async () => {
    vi.doMock('server-only', () => ({}));
    const { lookupKey } = await import('@/lib/enrich/business-lookup');
    const names = ['Jurassic Parc Lawn Care', 'NEW LIGHT ELECTRIC INC', 'Lawn Love', 'Peachtree Roofing LLC', 'Summit Roofing LLC', 'John Smith', 'TBD', 'Kowalski Roofing'];
    for (const role of ['contractor', 'business'] as const) {
      for (const n of names) {
        const { body } = await probe(q(n, `&role=${role}`));
        const runRefuses = lookupKey({ name: n, city: 'Atlanta', state: 'GA', zip: null, role }) === null;
        expect(body.reason !== 'dry_run', `${role} ${n}`).toBe(runRefuses);
      }
    }
  });
});
