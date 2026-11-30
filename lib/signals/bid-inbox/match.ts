import { ALERT_SOURCES, SHARED_HOSTS, type AlertSource } from './sources';
import { hostOf, onHost, type FoundLink } from './text';

/**
 * Which government sent an alert (round 37). Three signals, strongest first:
 *   1. a link inside the e-mail on the government's own host (bid page or sign-up host), +10 (a host many governments share, such as
 *      procurement.opengov.com, counts only together with the government's own path, "/portal/orlando");
 *   2. the sender's domain is the government's own domain or a subdomain of it, +6;
 *   3. the government's name in the subject, +4 (a name in the body alone is +1: it is only a mention, e.g. "City of Kyle" in a footer).
 * A match needs 4 or more points AND a link or sender signal: a government named only in the subject or the body is never a match
 * (anyone can write "Marietta" in a subject), it is offered as a hint on an unmatched e-mail. The name only ranks governments that
 * already have a link or sender signal (it settles Boston against Boston Public Schools). A tie is "ambiguous": the first is offered and
 * the draft is held for the owner's check. Nothing here fetches anything.
 */

export interface MatchInput {
  fromDomain: string | null;
  subject: string;
  text: string;
  links: Pick<FoundLink, 'url'>[];
}

export type MatchHow = 'link' | 'sender' | 'name';

export type MatchResult =
  | { status: 'matched'; source: AlertSource; score: number; how: MatchHow[] }
  | { status: 'ambiguous'; source: AlertSource; candidates: AlertSource[]; score: number; how: MatchHow[] }
  /** `hint`: the government the subject or body NAMES, when nothing else ties the e-mail to it (a name alone never matches). */
  | { status: 'unmatched'; hint: AlertSource | null };

const words = (s: string): string =>
  ` ${s
    .toLowerCase()
    .replace(/\bst\.?\s/g, 'saint ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()} `;

/** "Hempstead (Town)" is written "Hempstead"; "St. Bernard Parish" is compared as "saint bernard parish". */
const nameOf = (s: AlertSource): string => words(s.government.replace(/\s*\((?:town|city|village)\)\s*$/i, ''));

const SORTED = [...ALERT_SOURCES].sort((a, b) => nameOf(b).length - nameOf(a).length);

function linkMatches(s: AlertSource, urls: string[]): boolean {
  const bases = [s.bidHost, s.signupHost].filter((h): h is string => !!h);
  for (const u of urls) {
    const h = hostOf(u);
    if (!h) continue;
    let path = '';
    try {
      path = new URL(u).pathname.toLowerCase();
    } catch {
      continue;
    }
    for (const base of bases) {
      if (!onHost(h, base)) continue;
      const shared = SHARED_HOSTS.includes(base);
      if (!shared) return true;
      if (s.pathKey && (path === s.pathKey || path.startsWith(`${s.pathKey}/`))) return true;
    }
  }
  return false;
}

function senderMatches(s: AlertSource, from: string | null): boolean {
  if (!from) return false;
  return [s.bidHost, s.signupHost].some((base) => !!base && !SHARED_HOSTS.includes(base) && onHost(from, base));
}

export function matchSource(input: MatchInput): MatchResult {
  const urls = input.links.map((l) => l.url);
  // Names are looked for longest first, and a name found is blanked out, so "Boston Public Schools" is not also "Boston" and
  // "Newport News" is not also "Newport".
  let subject = words(input.subject);
  // Links are not mentions: the host and path of a link are read by the link rule, not as words.
  let body = words(input.text.slice(0, 20_000).replace(/https?:\/\/\S+/gi, ' '));
  const nameScore = new Map<string, number>();
  for (const s of SORTED) {
    const n = nameOf(s);
    if (n.trim().length < 3) continue;
    let pts = 0;
    if (subject.includes(n)) {
      pts += 4;
      subject = subject.split(n).join(' ');
    }
    if (body.includes(n)) {
      pts += 1;
      body = body.split(n).join(' ');
    }
    if (pts) nameScore.set(s.id, pts);
  }
  const scored: { s: AlertSource; score: number; how: MatchHow[] }[] = [];
  for (const s of ALERT_SOURCES) {
    const how: MatchHow[] = [];
    let score = 0;
    if (linkMatches(s, urls)) {
      score += 10;
      how.push('link');
    }
    if (senderMatches(s, input.fromDomain)) {
      score += 6;
      how.push('sender');
    }
    const ns = nameScore.get(s.id) ?? 0;
    if (ns) {
      score += ns;
      how.push('name');
    }
    if (score >= 4) scored.push({ s, score, how });
  }
  scored.sort((a, b) => b.score - a.score);
  const proven = scored.filter((x) => x.how.includes('link') || x.how.includes('sender'));
  if (proven.length === 0) return { status: 'unmatched', hint: scored.find((x) => x.how.includes('name') && x.score >= 4)?.s ?? null };
  const top = proven[0];
  const tied = proven.filter((x) => x.score === top.score);
  if (tied.length > 1) return { status: 'ambiguous', source: top.s, candidates: tied.map((x) => x.s), score: top.score, how: top.how };
  return { status: 'matched', source: top.s, score: top.score, how: top.how };
}
