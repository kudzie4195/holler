/**
 * Did the receiving mail server see the sender prove who it is (round 37)? Resend signs the WEBHOOK, which proves only that Resend sent
 * the request; anyone can mail the inbox with any From address. So the e-mail's own SPF, DKIM and DMARC results are read from the headers
 * the receiving server stamps on it (Resend's receiving API returns them as `headers`; a forwarder may pass them the same way):
 *   Authentication-Results: mx.example; spf=pass ...; dkim=pass header.d=...; dmarc=pass ...
 *   Received-SPF: pass (...)
 * Result:
 *   "pass"     DMARC passed, or both SPF and DKIM passed.
 *   "fail"     any of the three failed (fail, softfail, permerror, temperror).
 *   "unknown"  no such header, or too little in it (for example dmarc=none, or only SPF passed). Treated as NOT verified: a draft is never "ready" on an unknown result.
 * The header names and values come from the e-mail's own envelope, so only the receiving server's header is trusted in practice; this
 * code cannot tell a forged Authentication-Results line from a real one when the receiving server does not strip it (UNVERIFIED for Resend).
 */

export type AuthResult = 'pass' | 'fail' | 'unknown';

const METHOD_RE = /\b(spf|dkim|dmarc)\s*=\s*([a-z]+)/gi;
const BAD = new Set(['fail', 'softfail', 'permerror', 'temperror', 'hardfail']);

export function authFromHeaders(headers: Record<string, unknown> | null | undefined): AuthResult {
  if (!headers || typeof headers !== 'object') return 'unknown';
  const seen: Record<string, string[]> = { spf: [], dkim: [], dmarc: [] };
  for (const [name, raw] of Object.entries(headers).slice(0, 200)) {
    const key = name.toLowerCase();
    const value = (Array.isArray(raw) ? raw.filter((x) => typeof x === 'string').join('; ') : typeof raw === 'string' ? raw : '').slice(0, 4000);
    if (key === 'authentication-results') {
      for (const m of value.matchAll(METHOD_RE)) seen[m[1].toLowerCase()].push(m[2].toLowerCase());
    } else if (key === 'received-spf') {
      const m = /^\s*([a-z]+)/i.exec(value);
      if (m) seen.spf.push(m[1].toLowerCase());
    }
  }
  const all = [...seen.spf, ...seen.dkim, ...seen.dmarc];
  if (all.length === 0) return 'unknown';
  if (all.some((r) => BAD.has(r))) return 'fail';
  if (seen.dmarc.includes('pass')) return 'pass';
  return seen.spf.includes('pass') && seen.dkim.includes('pass') ? 'pass' : 'unknown';
}

/** The result for an inbound payload: its `headers` object, or an `authenticationResults` string a forwarder wrote itself. */
export function authFromPayload(p: { headers?: unknown; authenticationResults?: unknown }): AuthResult {
  if (p.headers && typeof p.headers === 'object' && !Array.isArray(p.headers)) {
    const r = authFromHeaders(p.headers as Record<string, unknown>);
    if (r !== 'unknown') return r;
  }
  if (typeof p.authenticationResults === 'string') return authFromHeaders({ 'authentication-results': p.authenticationResults });
  return 'unknown';
}
