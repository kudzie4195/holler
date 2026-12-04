import { createHash, createHmac } from 'node:crypto';
import { hardeningEnabled } from './switch';

/**
 * Round 50 (HOLLER_HARDENING_ENABLED): a hidden provenance marker on the public summary pages, so the owner can show that a page
 * elsewhere was copied from Holler. Data attributes only:
 * - data-holler-ref="hlr1-<deploy>" on the <main> of every /local, /for and /storms page, where <deploy> is the first 12 characters
 *   of the deployment's git commit (VERCEL_GIT_COMMIT_SHA), so it names the exact build the copy came from;
 * - data-hr="<deploy>.<code>" on every record row of the city and weekly pages, where <code> is 10 hex characters of
 *   HMAC-SHA256(CRON_SECRET, "holler-prov:v1:<deploy>:<record id>"). Nobody without the secret can make a matching code for a record,
 *   so a copied code is proof the row came from Holler's page (LAUNCH.md says how to check one).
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

/** The page marker, or undefined with the switch off. */
export function pageMarker(on: boolean = hardeningEnabled()): string | undefined {
  return on ? `hlr1-${deployTag()}` : undefined;
}

/** The code for one record in one deploy. Keyed with CRON_SECRET; a plain hash only where no secret is set (tests, a dev box). */
export function recordCode(id: number | string, deploy: string, secret: string | undefined = process.env.CRON_SECRET): string {
  const msg = `holler-prov:v1:${deploy}:${id}`;
  const h = secret ? createHmac('sha256', secret).update(msg) : createHash('sha256').update(msg);
  return h.digest('hex').slice(0, 10);
}

/** The record marker, or undefined with the switch off. */
export function recordMarker(id: number | string, on: boolean = hardeningEnabled()): string | undefined {
  if (!on) return undefined;
  const deploy = deployTag();
  return `${deploy}.${recordCode(id, deploy)}`;
}

/** For the owner: does a marker found on another site belong to this record? (scripts/provenance-check.ts) */
export function markerMatches(marker: string, id: number | string, secret: string | undefined = process.env.CRON_SECRET): boolean {
  const m = /^([A-Za-z0-9]{4,12})\.([0-9a-f]{10})$/.exec(marker.trim());
  return !!m && recordCode(id, m[1], secret) === m[2];
}
