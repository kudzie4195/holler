/**
 * Round 50: the address helpers the anti-scrape limits share. No imports, so proxy.ts can use them.
 * ipBucket was written in round 47 (lib/requests/precount.ts re-exports it from here, unchanged).
 */

/** The rate-limit key for an address: IPv4 as it is, IPv6 cut to its /64 (one home or one cloud host holds a whole /64). */
export function ipBucket(ip: string): string {
  const v = (ip ?? '').trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  if (!v.includes(':')) return v;
  if (/^::ffff:\d+\.\d+\.\d+\.\d+$/.test(v)) return v.slice(7);
  const [head, tail = ''] = v.split('::');
  const h = head ? head.split(':') : [];
  const tl = v.includes('::') ? (tail ? tail.split(':') : []) : [];
  const groups = v.includes('::') ? [...h, ...Array(Math.max(0, 8 - h.length - tl.length)).fill('0'), ...tl] : h;
  return `${groups.slice(0, 4).map((g) => (g || '0').replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

/** The full address, lower case, without brackets, zone or the IPv4-mapped prefix, so two spellings of one address compare equal. */
export function normalIp(ip: string): string {
  const v = (ip ?? '').trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  if (/^::ffff:\d+\.\d+\.\d+\.\d+$/.test(v)) return v.slice(7);
  if (!v.includes(':')) return v;
  const [head, tail = ''] = v.split('::');
  const h = head ? head.split(':') : [];
  const tl = v.includes('::') ? (tail ? tail.split(':') : []) : [];
  const groups = v.includes('::') ? [...h, ...Array(Math.max(0, 8 - h.length - tl.length)).fill('0'), ...tl] : h;
  return groups.map((g) => (g || '0').replace(/^0+(?=.)/, '')).join(':');
}
