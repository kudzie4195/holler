import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { siteUrl } from '@/lib/env';
import { billingNotConfigured, getStripe } from '@/lib/stripe';
import { hollerPortalConfigurationId } from '@/lib/stripe/branding';
import { originAllowed } from '@/lib/auth/origin';
import { hit } from '@/lib/auth/ratelimit';
import { LIMITS } from '@/lib/auth/limits';

/** SEC-5: same-origin only when the browser sends an Origin (the billing button's fetch always does). */
export async function POST(req: Request) {
  if (!originAllowed(req, siteUrl)) return Response.json({ error: 'forbidden' }, { status: 403 });
  const stripe = getStripe();
  if (!stripe) return billingNotConfigured();

  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  const user = auth?.user;
  if (!user) return Response.json({ error: 'unauthorized' }, { status: 401 });

  const admin = createAdminClient();
  // Review P2-4d: 20 portal opens an hour per member. Fails OPEN when the limiter itself cannot run: the portal is where a member
  // cancels, and a limiter outage must not stop that.
  const limited = await hit([LIMITS.portalUser(user.id)], admin).catch(() => 'error' as const);
  if (limited === 'limited') return Response.json({ error: 'rate_limited' }, { status: 429, headers: { 'Retry-After': '3600' } });

  const { data: profile } = await admin
    .from('holler_profiles')
    .select('stripe_customer_id')
    .eq('user_id', user.id)
    .maybeSingle();
  if (!profile?.stripe_customer_id) return Response.json({ error: 'no_customer' }, { status: 400 });

  try {
    const base = { customer: profile.stripe_customer_id as string, return_url: `${siteUrl}/app/settings` };
    // Round 42: Holler's own portal configuration (headline, privacy and terms links). Any problem falls back to the account default.
    const configuration = await hollerPortalConfigurationId(stripe);
    const session = configuration
      ? await stripe.billingPortal.sessions.create({ ...base, configuration }).catch((e) => {
          console.error('[stripe] portal with Holler configuration failed, retrying with the default', e instanceof Error ? e.message : e);
          return stripe.billingPortal.sessions.create(base);
        })
      : await stripe.billingPortal.sessions.create(base);
    return Response.json({ url: session.url });
  } catch (e) {
    console.error('[stripe] portal failed', e instanceof Error ? e.message : e);
    return Response.json({ error: 'portal_failed' }, { status: 502 });
  }
}
