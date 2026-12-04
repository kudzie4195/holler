import { NextResponse, type NextFetchEvent, type NextRequest } from 'next/server';
import { decidePublicRoute } from '@/lib/seo/route-check';
import { updateSession } from '@/lib/supabase/proxy';
import { COVERAGE_PATH, COVERAGE_PATH_ES, coverageMapEnabled } from '@/lib/coverage/switch';
import { requestPageAllowed, REQUEST_V2_PATHS } from '@/lib/requests/v2-paths';
import { hardeningMode } from '@/lib/hardening/switch';
import { gatePublicPage, isLimitedPublicPath, tooManyPagesResponse } from '@/lib/hardening/page-limit';
import type { Limit } from '@/lib/auth/limits';

/** Round 50: the shared counter, loaded only when the switch is on (it is a server-only module). */
async function limitHit(limits: Limit[]) {
  return (await import('@/lib/auth/ratelimit')).hit(limits);
}

export async function proxy(request: NextRequest, event?: NextFetchEvent) {
  const { pathname } = request.nextUrl;
  // Round 43: the coverage map. Off (HOLLER_COVERAGE_MAP_ENABLED), the site's normal 404 for an unknown path, answered per request
  // before the page, exactly as an unknown slug below. On, the page is public: no cookies, no session.
  if (pathname === COVERAGE_PATH || pathname === COVERAGE_PATH_ES) {
    if (!coverageMapEnabled()) {
      const res = NextResponse.rewrite(new URL('/_holler-not-found', request.url), { status: 404 });
      res.headers.set('x-robots-tag', 'noindex');
      return res;
    }
    return NextResponse.next();
  }
  // Round 47: the request portal v2 pages (/es/request, /es/request/sent, /request/status, /request/invite). Off, the same 404 as an
  // unknown path, before the page runs; on, no cookies and no session.
  if (REQUEST_V2_PATHS.includes(pathname)) {
    if (!requestPageAllowed(pathname)) {
      const res = NextResponse.rewrite(new URL('/_holler-not-found', request.url), { status: 404 });
      res.headers.set('x-robots-tag', 'noindex');
      return res;
    }
    return NextResponse.next();
  }
  // Public SEO paths: no cookies, no session, no Supabase. Unknown slugs get a real 404 on the first
  // request by rewriting to a path that does not exist, which renders app/not-found.tsx with status 404. That includes weekly pages
  // (/local/<state>/<city>/week/<date>) whose date is malformed, not a Monday, in the future or older than the 12 week window.
  if (
    pathname === '/local' ||
    pathname.startsWith('/local/') ||
    pathname === '/for' ||
    pathname.startsWith('/for/') ||
    pathname.startsWith('/guides/') ||
    pathname === '/storms' ||
    pathname.startsWith('/storms/')
  ) {
    if (decidePublicRoute(pathname, Date.now()) === 'not-found') {
      const res = NextResponse.rewrite(new URL('/_holler-not-found', request.url), { status: 404 });
      res.headers.set('x-robots-tag', 'noindex');
      return res;
    }
    // Round 50 (HOLLER_HARDENING_ENABLED, lib/hardening/page-limit.ts): a per-address limit on the record pages. Verified crawlers and
    // signed-in members never count, prefetches count a tenth, it fails open; "log" counts without limiting. Off, nothing runs here.
    const mode = hardeningMode();
    if (mode !== 'off' && isLimitedPublicPath(pathname)) {
      const waitUntil = event ? (p: Promise<unknown>) => event.waitUntil(p) : undefined;
      if ((await gatePublicPage(request, { hit: limitHit, mode, waitUntil })) === 'limited') return tooManyPagesResponse();
    }
    return NextResponse.next();
  }
  return updateSession(request);
}

// /app, /onboarding and the guest-only pages need the session. /local, /for, /storms and /guides/<slug> only get the slug check;
// they never read or write cookies, so Set-Cookie headers can't interfere with their caching. The /guides hub itself is not matched.
export const config = {
  // Round 18 ES: the Spanish account pages get the same session refresh and gate as their English twins.
  // Round 43: '/coverage' and '/es/coverage' (the coverage map's switch, above).
  // Round 47: the request portal v2 pages (lib/requests/v2-paths.ts).
  matcher: ['/coverage', '/es/coverage', '/es/request', '/es/request/sent', '/request/status', '/request/invite', '/app/:path*', '/onboarding/:path*', '/login', '/signup', '/forgot', '/es/login', '/es/signup', '/es/forgot', '/es/onboarding/:path*', '/local/:path*', '/for/:path*', '/guides/:path+', '/storms', '/storms/:path*'],
};
