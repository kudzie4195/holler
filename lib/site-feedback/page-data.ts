import 'server-only';
import { headers } from 'next/headers';
import { getProfile, getUser } from '@/lib/auth/session';
import { siteUrl } from '@/lib/env';
import { cleanPath } from './model';
import { issueFormToken } from './token';

/**
 * Round 49: what the /feedback pages need per request: a fresh time token, whether the visitor is a member (no email field then), and the
 * page they came from (the Referer's path when it is this site, else the feedback page itself). Never throws.
 */
export async function feedbackPageData(self: string): Promise<{ token: string; member: boolean; page: string }> {
  let page = self;
  try {
    const h = await headers();
    const ref = h.get('referer');
    if (ref) {
      const u = new URL(ref);
      const host = h.get('x-forwarded-host') ?? h.get('host');
      if (u.host === host || u.host === new URL(siteUrl).host) page = cleanPath(u.pathname);
    }
  } catch {
    page = self;
  }
  let member = false;
  try {
    const user = await getUser();
    member = !!(user && (await getProfile(user.id)));
  } catch {
    member = false;
  }
  return { token: issueFormToken(Date.now()), member, page };
}
