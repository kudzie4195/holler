// Round 42: Holler branding on Stripe Checkout and a Holler portal configuration. Stripe is mocked; nothing touches the network.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Fn = ReturnType<typeof vi.fn>;
let list: Fn, create: Fn, portalCreate: Fn;

async function load(opts: { switchOn?: string } = {}) {
  vi.resetModules();
  vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'https://holler.test');
  vi.stubEnv('HOLLER_STRIPE_BRANDING_ENABLED', opts.switchOn ?? '1');
  return import('../../lib/stripe/branding');
}
const stripe = () => ({ billingPortal: { configurations: { list, create }, sessions: { create: portalCreate } } }) as never;

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  list = vi.fn(async () => ({ data: [], has_more: false }));
  create = vi.fn(async () => ({ id: 'bpc_new' }));
  portalCreate = vi.fn(async () => ({ url: 'https://portal.test/p' }));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('checkoutBranding', () => {
  it('names Holler, uses an absolute https icon from the site and the site colors', async () => {
    const { checkoutBranding } = await load();
    const b = checkoutBranding()!;
    expect(b.display_name).toBe('Holler');
    expect(b.icon).toEqual({ type: 'url', url: 'https://holler.test/apple-touch-icon.png' });
    expect(b.icon!.url).toMatch(/^https:\/\//);
    expect(b.button_color).toBe('#1E3A2C');
    expect(b.background_color).toBe('#F5F4EF');
    expect(b).not.toHaveProperty('logo');
  });
  it('is undefined when the switch is off or empty', async () => {
    expect((await (await load({ switchOn: '' })).checkoutBranding())).toBeUndefined();
    expect((await (await load({ switchOn: '0' })).checkoutBranding())).toBeUndefined();
  });
  it('leaves the icon out for a non-https site (Stripe could not fetch it)', async () => {
    const { checkoutBranding } = await load();
    const b = checkoutBranding('http://localhost:3000')!;
    expect(b.display_name).toBe('Holler');
    expect(b).not.toHaveProperty('icon');
  });
});

let lastSessionCreate: Fn;
describe('POST /api/stripe/checkout passes branding_settings', () => {
  async function run(sw: string, impl?: (p: Record<string, unknown>) => Promise<{ url: string }>) {
    vi.resetModules();
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'https://holler.test');
    vi.stubEnv('HOLLER_STRIPE_BRANDING_ENABLED', sw);
    const sessionCreate = vi.fn(impl ?? (async () => ({ url: 'https://checkout.stripe.test/s' })));
    lastSessionCreate = sessionCreate;
    vi.doMock('server-only', () => ({}));
    vi.doMock('@/lib/supabase/server', () => ({ createClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: 'user-1', email: 'a@x.com' } } }) } }) }));
    vi.doMock('@/lib/supabase/admin', () => ({
      createAdminClient: () => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { stripe_customer_id: 'cus_1', subscription_status: 'trialing', trial_ends_at: new Date(Date.now() + 5 * 86_400_000).toISOString() }, error: null }) }) }) }) }),
    }));
    vi.doMock('@/lib/auth/ratelimit', () => ({ hit: async () => 'allowed' }));
    vi.doMock('@/lib/stripe', async (orig) => ({
      ...(await orig<typeof import('../../lib/stripe')>()),
      getStripe: () => ({ checkout: { sessions: { create: sessionCreate } }, customers: { create: vi.fn() }, subscriptions: { retrieve: vi.fn() }, products: { retrieve: async (id: string) => ({ id, active: true, name: id === 'holler_pro' ? 'Holler Pro' : 'Holler Solo', metadata: { app: 'holler' } }), create: vi.fn(), update: vi.fn() } }),
    }));
    const { POST } = await import('../../app/api/stripe/checkout/route');
    const res = await POST(new Request('http://x.test/api/stripe/checkout', { method: 'POST', headers: { 'content-type': 'application/json' } }));
    return { res, arg: (sessionCreate.mock.calls[0] as unknown[])?.[0] as Record<string, unknown> | undefined };
  }
  it('switch on: branding_settings with display_name Holler and an absolute https icon', async () => {
    const { res, arg } = await run('1');
    expect(res.status).toBe(200);
    const b = arg!.branding_settings as { display_name: string; icon: { type: string; url: string } };
    expect(b.display_name).toBe('Holler');
    expect(b.icon.type).toBe('url');
    expect(b.icon.url).toMatch(/^https:\/\/.+\.png$/);
    expect(arg!.mode).toBe('subscription');
  });
  it('Stripe rejects the branding: retries once without it and still returns the checkout url', async () => {
    const rejecting = async (p: Record<string, unknown>) => {
      if ('branding_settings' in p) throw Object.assign(new Error('Invalid icon url'), { type: 'StripeInvalidRequestError' });
      return { url: 'https://checkout.stripe.test/plain' };
    };
    const { res } = await run('1', rejecting);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ url: 'https://checkout.stripe.test/plain' });
    expect(lastSessionCreate).toHaveBeenCalledTimes(2);
    expect(lastSessionCreate.mock.calls[1][0]).not.toHaveProperty('branding_settings');
    expect(lastSessionCreate.mock.calls[1][0]).toMatchObject({ mode: 'subscription', customer: 'cus_1' });
  });
  it('a non-invalid-request error is not retried (502 as before)', async () => {
    const { res } = await run('1', async () => { throw Object.assign(new Error('down'), { type: 'StripeAPIError' }); });
    expect(res.status).toBe(502);
    expect(lastSessionCreate).toHaveBeenCalledTimes(1);
  });
  it('switch off: an invalid-request error is not retried (one Stripe call, 502)', async () => {
    const { res } = await run('', async () => { throw Object.assign(new Error('No such customer'), { type: 'StripeInvalidRequestError' }); });
    expect(res.status).toBe(502);
    expect(lastSessionCreate).toHaveBeenCalledTimes(1);
  });
  it('switch on: an error about another parameter (customer) is not retried', async () => {
    const { res } = await run('1', async () => { throw Object.assign(new Error('No such customer'), { type: 'StripeInvalidRequestError', code: 'resource_missing', param: 'customer' }); });
    expect(res.status).toBe(502);
    expect(lastSessionCreate).toHaveBeenCalledTimes(1);
  });
  it('switch on: an error on branding_settings[icon][url] is retried without branding', async () => {
    const { res } = await run('1', async (p) => {
      if ('branding_settings' in p) throw Object.assign(new Error('bad icon'), { type: 'StripeInvalidRequestError', param: 'branding_settings[icon][url]' });
      return { url: 'https://checkout.stripe.test/plain' };
    });
    expect(res.status).toBe(200);
    expect(lastSessionCreate).toHaveBeenCalledTimes(2);
  });
  it('switch off: no branding_settings key at all', async () => {
    const { arg } = await run('');
    expect(arg).not.toHaveProperty('branding_settings');
  });
});

describe('hollerPortalConfigurationId', () => {
  it('creates once when none matches, with Holler headline, privacy and terms URLs and the usual features', async () => {
    const { hollerPortalConfigurationId } = await load();
    expect(await hollerPortalConfigurationId(stripe())).toBe('bpc_new');
    const [params, opts] = create.mock.calls[0];
    expect(params.business_profile).toEqual({ headline: 'Manage your Holler subscription', privacy_policy_url: 'https://holler.test/privacy', terms_of_service_url: 'https://holler.test/terms' });
    expect(params.metadata).toMatchObject({ app: 'holler' });
    expect(params.features.subscription_cancel.enabled).toBe(true);
    expect(params.features.payment_method_update.enabled).toBe(true);
    expect(params.features.invoice_history.enabled).toBe(true);
    expect(opts.idempotencyKey).toMatch(/^holler-portal-config-/);
  });
  it('reuses an existing Holler configuration, ignores other apps, and caches the id', async () => {
    list.mockResolvedValue({ data: [{ id: 'bpc_clover', metadata: { app: 'clovermap' } }, { id: 'bpc_holler', metadata: { app: 'holler', config_version: '1', site: 'https://holler.test' } }], has_more: false });
    const { hollerPortalConfigurationId } = await load();
    expect(await hollerPortalConfigurationId(stripe())).toBe('bpc_holler');
    expect(await hollerPortalConfigurationId(stripe())).toBe('bpc_holler');
    expect(list).toHaveBeenCalledTimes(1);
    expect(create).not.toHaveBeenCalled();
  });
  it('follows pagination before creating', async () => {
    list.mockResolvedValueOnce({ data: [{ id: 'bpc_a', metadata: {} }], has_more: true }).mockResolvedValueOnce({ data: [{ id: 'bpc_h', metadata: { app: 'holler', config_version: '1', site: 'https://holler.test' } }], has_more: false });
    const { hollerPortalConfigurationId } = await load();
    expect(await hollerPortalConfigurationId(stripe())).toBe('bpc_h');
    expect(list.mock.calls[1][0]).toMatchObject({ starting_after: 'bpc_a' });
  });
  it('fails soft to null on a list or create error, and tries again next time', async () => {
    list.mockRejectedValueOnce(new Error('boom'));
    const { hollerPortalConfigurationId } = await load();
    expect(await hollerPortalConfigurationId(stripe())).toBeNull();
    vi.useFakeTimers();
    vi.advanceTimersByTime(6 * 60_000);
    expect(await hollerPortalConfigurationId(stripe())).toBe('bpc_new');
    vi.useRealTimers();
  });
  it('a create error also fails soft to null, and the failure is cached for a few minutes (no extra Stripe call)', async () => {
    create.mockRejectedValue(new Error('nope'));
    const { hollerPortalConfigurationId } = await load();
    expect(await hollerPortalConfigurationId(stripe())).toBeNull();
    expect(await hollerPortalConfigurationId(stripe())).toBeNull();
    expect(create).toHaveBeenCalledTimes(1);
    expect(list).toHaveBeenCalledTimes(1);
  });
  it('lists non-default configs only, skips a default, and needs the same site in metadata', async () => {
    list.mockResolvedValue({ data: [{ id: 'bpc_def', is_default: true, metadata: { app: 'holler', config_version: '1', site: 'https://holler.test' } }, { id: 'bpc_prev', metadata: { app: 'holler', config_version: '1', site: 'https://preview.test' } }], has_more: false });
    const { hollerPortalConfigurationId } = await load();
    expect(await hollerPortalConfigurationId(stripe())).toBe('bpc_new');
    expect(list.mock.calls[0][0]).toMatchObject({ is_default: false });
    expect(create.mock.calls[0][0].metadata.site).toBe('https://holler.test');
  });
  it('idempotency key differs per site', async () => {
    const { hollerPortalConfigurationId, resetPortalConfigCache } = await load();
    await hollerPortalConfigurationId(stripe(), 'https://a.test');
    resetPortalConfigCache();
    await hollerPortalConfigurationId(stripe(), 'https://b.test');
    expect(create.mock.calls[0][1].idempotencyKey).not.toBe(create.mock.calls[1][1].idempotencyKey);
  });
  it('switch off: null and no Stripe call', async () => {
    const { hollerPortalConfigurationId } = await load({ switchOn: '' });
    expect(await hollerPortalConfigurationId(stripe())).toBeNull();
    expect(list).not.toHaveBeenCalled();
  });
});

describe('POST /api/stripe/portal', () => {
  async function run(sw: string) {
    vi.resetModules();
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'https://holler.test');
    vi.stubEnv('HOLLER_STRIPE_BRANDING_ENABLED', sw);
    vi.doMock('@/lib/supabase/server', () => ({ createClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: 'user-1' } } }) } }) }));
    vi.doMock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { stripe_customer_id: 'cus_1' } }) }) }) }) }) }));
    vi.doMock('@/lib/auth/ratelimit', () => ({ hit: async () => 'allowed' }));
    vi.doMock('@/lib/stripe', async (orig) => ({ ...(await orig<typeof import('../../lib/stripe')>()), getStripe: () => stripe() }));
    const { POST } = await import('../../app/api/stripe/portal/route');
    return POST(new Request('https://holler.test/api/stripe/portal', { method: 'POST', headers: { origin: 'https://holler.test' } }));
  }
  it('passes the configuration id to the portal session', async () => {
    const res = await run('1');
    expect(await res.json()).toEqual({ url: 'https://portal.test/p' });
    expect(portalCreate.mock.calls[0][0]).toMatchObject({ customer: 'cus_1', configuration: 'bpc_new' });
  });
  it('configuration lookup failure: portal opens with no configuration', async () => {
    list.mockRejectedValue(new Error('down'));
    const res = await run('1');
    expect(res.status).toBe(200);
    expect(portalCreate.mock.calls[0][0]).not.toHaveProperty('configuration');
  });
  it('session create rejects the configuration: retries once without it', async () => {
    portalCreate.mockRejectedValueOnce(new Error('bad config'));
    const res = await run('1');
    expect(res.status).toBe(200);
    expect(portalCreate).toHaveBeenCalledTimes(2);
    expect(portalCreate.mock.calls[1][0]).not.toHaveProperty('configuration');
  });
  it('switch off: exactly the old call', async () => {
    await run('');
    expect(portalCreate.mock.calls[0][0]).toEqual({ customer: 'cus_1', return_url: 'https://holler.test/app/settings' });
    expect(list).not.toHaveBeenCalled();
  });
});
