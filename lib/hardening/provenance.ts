import { createHmac } from 'node:crypto';
import { hardeningEnabled } from './switch';

/**
 * Round 50 (HOLLER_HARDENING_ENABLED): a hidden provenance marker on the public summary pages, so the owner can show that a page
 * elsewhere was copied from Holler. Data attributes only:
 * - data-holler-ref="hlr1-<deploy>" on the <main> of every /local, /for and /storms page, where <deploy> is the first 12 characters
 *   of the deployment's git commit (VERCEL_GIT_COMMIT_SHA), so it names the exact build the copy came from;
 * - data-hr="<deploy>.<code>" on every record row of the city and weekly pages, where <code> is 10 hex characters of
 *   HMAC-SHA256(HOLLER_PROVENANCE_SECRET, "holler-prov:v1:<deploy>:<record id>"). Nobody without the secret can make a matching code for
 *   a record, so a copied code is proof the row came from Holler's page (LAUNCH.md says how to check one).
 * Review P2-7: the key is HOLLER_PROVENANCE_SECRET, used for nothing else (never CRON_SECRET, which guards the cron and admin routes and
 * may need rotating). At least 32 characters, NEVER rotated (a new key makes every older proof unverifiable). Unset or shorter: no
 * marker of either kind is emitted.
 * Nothing is visible, nothing is read out by a screen reader (assistive technology ignores data attributes), no fake data is added, and
 * no text, link, heading, canonical, hreflang or structured data changes. Off: no attribute at all (React drops undefined).
 */

/** The deployment tag: the commit's first 12 characters, else the Vercel deployment id's, else "local". */
export function deployTag(env: Record<string, string | undefined> = process.env): string {
  const sha = (env.VERCEL_GIT_COMMIT_SHA ?? '').trim();
  if (/^[0-9a-f]{7,}$/i.test(sha)) return sha.slice(0, 12).toLowerCase();
  const id = (env.VERCEL_DEPLOYMENT_ID ?? '').trim().replace(/^dpl_/, '');
  if (/^[A-Za-z0-9]{6,}$/.test(id)) return id.slice(0, 12);
  return 'local';
}

/** The provenance key, or null when it is missing or shorter than 32 characters (then no marker is emitted). */
export function provenanceSecret(value: string | undefined = process.env.HOLLER_PROVENANCE_SECRET): string | null {
  const v = (value ?? '').trim();
  return v.length >= 32 ? v : null;
}

/** The page marker, or undefined with the switch off or no provenance key. */
export function pageMarker(on: boolean = hardeningEnabled()): string | undefined {
  return on && provenanceSecret() ? `hlr1-${deployTag()}` : undefined;
}

/** The code for one record in one deploy, keyed with the provenance secret. */
export function recordCode(id: number | string, deploy: string, secret: string): string {
  return createHmac('sha256', secret).update(`holler-prov:v1:${deploy}:${id}`).digest('hex').slice(0, 10);
}

/** The record marker, or undefined with the switch off or no provenance key. */
export function recordMarker(id: number | string, on: boolean = hardeningEnabled()): string | undefined {
  const secret = on ? provenanceSecret() : null;
  if (!secret) return undefined;
  const deploy = deployTag();
  return `${deploy}.${recordCode(id, deploy, secret)}`;
}

/** For the owner: does a marker found on another site belong to this record? (scripts/provenance-check.ts) */
export function markerMatches(marker: string, id: number | string, secret: string | null = provenanceSecret()): boolean {
  const m = /^([A-Za-z0-9]{4,12})\.([0-9a-f]{10})$/.exec(marker.trim());
  return !!m && !!secret && recordCode(id, m[1], secret) === m[2];
}
