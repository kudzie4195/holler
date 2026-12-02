/**
 * Round 42: Holler's own look inside Stripe-hosted pages, without touching the shared Stripe account's branding (CloverMap still
 * uses that). Everything here is per session or per portal configuration, and all of it is behind HOLLER_STRIPE_BRANDING_ENABLED
 * (off unless 1, true, on or yes), so with the switch off Checkout and the portal behave exactly as before.
 *
 * Colors are the site tokens in app/globals.css (--color-brand, --color-background), the same values lib/email/theme.ts uses.
 * The icon is public/apple-touch-icon.png: 180 x 180, opaque, square, which is what Stripe asks for an icon. public/og.png is a
 * 1200 x 630 social card, not a logo, so it is not used as a Checkout logo.
 */
import type Stripe from 'stripe';
import { env, siteUrl } from '../env';
import { switchOn } from '../build-switches';
import { APP_TAG } from './scope';

export const BRAND_NAME = 'Holler';
export const BRAND_BUTTON_COLOR = '#1E3A2C';
export const BRAND_BACKGROUND_COLOR = '#F5F4EF';
export const BRAND_ICON_PATH = '/apple-touch-icon.png';
/** Bump when the portal configuration below changes: a new version is created and looked up by this tag. */
export const PORTAL_CONFIG_VERSION = '1';

export function stripeBrandingEnabled(): boolean {
  return switchOn(env.HOLLER_STRIPE_BRANDING_ENABLED);
}

/** Per-session Checkout branding, or undefined when the switch is off. The icon is left out unless the site URL is https (Stripe fetches it). */
export function checkoutBranding(base: string = siteUrl): Stripe.Checkout.SessionCreateParams.BrandingSettings | undefined {
  if (!stripeBrandingEnabled()) return undefined;
  const branding: Stripe.Checkout.SessionCreateParams.BrandingSettings = {
    display_name: BRAND_NAME,
    button_color: BRAND_BUTTON_COLOR,
    background_color: BRAND_BACKGROUND_COLOR,
  };
  if (/^https:\/\//i.test(base)) branding.icon = { type: 'url', url: `${base}${BRAND_ICON_PATH}` };
  return branding;
}

/** The portal configuration Holler creates once. Same features as Stripe's usual default for a subscription product: cancel at period end, card update, invoices. */
export function portalConfigParams(base: string = siteUrl): Stripe.BillingPortal.ConfigurationCreateParams {
  return {
    name: 'Holler',
    business_profile: {
      headline: 'Manage your Holler subscription',
      privacy_policy_url: `${base}/privacy`,
      terms_of_service_url: `${base}/terms`,
    },
    features: {
      customer_update: { enabled: true, allowed_updates: ['email', 'name', 'address', 'phone'] },
      invoice_history: { enabled: true },
      payment_method_update: { enabled: true },
      subscription_cancel: { enabled: true, mode: 'at_period_end', proration_behavior: 'none' },
    },
    metadata: { app: APP_TAG, config_version: PORTAL_CONFIG_VERSION },
  };
}

let cachedConfigId: string | null = null;
let inflight: Promise<string | null> | null = null;

/** Test hook: forget the in-memory id. */
export function resetPortalConfigCache(): void {
  cachedConfigId = null;
  inflight = null;
}

async function findOrCreate(stripe: Stripe, base: string): Promise<string | null> {
  let startingAfter: string | undefined;
  for (let page = 0; page < 5; page++) {
    const res = await stripe.billingPortal.configurations.list({ active: true, limit: 100, ...(startingAfter ? { starting_after: startingAfter } : {}) });
    const hit = res.data.find((c) => c.metadata?.app === APP_TAG && c.metadata?.config_version === PORTAL_CONFIG_VERSION);
    if (hit) return hit.id;
    if (!res.has_more || res.data.length === 0) break;
    startingAfter = res.data[res.data.length - 1].id;
  }
  const created = await stripe.billingPortal.configurations.create(portalConfigParams(base), { idempotencyKey: `holler-portal-config-v${PORTAL_CONFIG_VERSION}` });
  return created.id;
}

/**
 * The Holler portal configuration id, or null (switch off, or any Stripe error: the portal then opens with the account default as before).
 * Looked up by metadata, created once, kept in memory for the life of the server instance.
 */
export async function hollerPortalConfigurationId(stripe: Stripe, base: string = siteUrl): Promise<string | null> {
  if (!stripeBrandingEnabled()) return null;
  if (cachedConfigId) return cachedConfigId;
  if (!inflight) {
    inflight = findOrCreate(stripe, base)
      .then((id) => {
        cachedConfigId = id;
        return id;
      })
      .catch((e) => {
        console.error('[stripe] portal configuration unavailable, using the account default', e instanceof Error ? e.message : e);
        return null;
      })
      .finally(() => {
        inflight = null;
      });
  }
  return inflight;
}
