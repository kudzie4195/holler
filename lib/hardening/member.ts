/**
 * Round 50 (review P1-3): is this request from a signed-in Holler member? Members are never counted by the page or check limits.
 *
 * Only a request that carries a Supabase session cookie (or, for the app's API, a Bearer token) is checked at all, so a visitor without
 * one costs nothing. The check is the one proxy.ts already trusts for /app: supabase.auth.getClaims(), which verifies the JWT signature,
 * so a forged cookie is not a member. The claims must also say the account is a Holler account (app_metadata.products contains
 * "holler", the same rule as holler_member_id), because the sign-in is shared with other products. Cookies are only read: a token
 * refresh during the check is never written back (setAll does nothing), so public pages still send no Set-Cookie.
 *
 * One overall time cap (MEMBER_CHECK_TIMEOUT_MS). Past it, or on any error, the answer is "not a member", and the request is counted
 * like any visitor's; with the generous limit that costs a member nothing in practice.
 */
export const MEMBER_CHECK_TIMEOUT_MS = 300;

type Claims = { sub?: unknown; app_metadata?: { products?: unknown } } | null | undefined;

export function isHollerClaims(claims: Claims): boolean {
  if (!claims || typeof claims.sub !== 'string' || !claims.sub) return false;
  const products = claims.app_metadata?.products;
  return Array.isArray(products) && products.includes('holler');
}

export interface MemberDeps {
  claimsFromCookies: (cookies: { name: string; value: string }[]) => Promise<Claims>;
  claimsFromToken: (token: string) => Promise<Claims>;
  timeoutMs?: number;
}

/** Cookie names the Supabase SSR client uses for the session: sb-<project>-auth-token, possibly split into .0, .1 chunks. */
export function hasSessionCookie(cookies: { name: string }[]): boolean {
  return cookies.some((c) => /^sb-[a-z0-9]+-auth-token(?:\.\d+)?$/i.test(c.name));
}

export function parseCookieHeader(header: string | null): { name: string; value: string }[] {
  if (!header) return [];
  return header
    .split(';')
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => {
      const i = p.indexOf('=');
      return i < 0 ? { name: p, value: '' } : { name: p.slice(0, i).trim(), value: p.slice(i + 1).trim() };
    });
}

async function defaultDeps(): Promise<MemberDeps | null> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anon) return null;
  const { createServerClient } = await import('@supabase/ssr');
  const { createClient } = await import('@supabase/supabase-js');
  return {
    claimsFromCookies: async (cookies) => {
      const sb = createServerClient(url, anon, { cookies: { getAll: () => cookies, setAll: () => {} } });
      const { data } = await sb.auth.getClaims();
      return (data?.claims ?? null) as Claims;
    },
    claimsFromToken: async (token) => {
      const sb = createClient(url, anon, { auth: { autoRefreshToken: false, persistSession: false } });
      const { data } = await sb.auth.getClaims(token);
      return (data?.claims ?? null) as Claims;
    },
  };
}

/** True when the request's own session (cookie or Bearer token) is a verified Holler account. Never throws. */
export type HeaderReader = { get(name: string): string | null };

export async function isSignedInMember(headers: HeaderReader, deps?: MemberDeps): Promise<boolean> {
  const cookies = parseCookieHeader(headers.get('cookie'));
  const bearer = /^Bearer\s+(\S+)$/i.exec(headers.get('authorization') ?? '')?.[1] ?? null;
  if (!hasSessionCookie(cookies) && !bearer) return false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const d = deps ?? (await defaultDeps());
    if (!d) return false;
    const check = (async () => isHollerClaims(bearer ? await d.claimsFromToken(bearer) : await d.claimsFromCookies(cookies)))();
    const timeout = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), d.timeoutMs ?? MEMBER_CHECK_TIMEOUT_MS);
    });
    return await Promise.race([check.catch(() => false), timeout]);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
