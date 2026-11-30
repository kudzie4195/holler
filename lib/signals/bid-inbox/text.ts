/**
 * Plain-text helpers for untrusted e-mail content (round 37). Nothing here ever fetches a link or follows what the text says.
 * The text is only read for a title, a link and a date; whatever is stored is cut short, and e-mail addresses, phone numbers and
 * sign-in or unsubscribe links are removed first (the stored raw text is for the owner to read, never for anyone else).
 */

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '-', mdash: '-', rsquo: "'", lsquo: "'", rdquo: '"', ldquo: '"', hellip: '...', bull: '*', middot: '*' };

export function decodeEntities(s: string): string {
  return s
    .replace(/&#(\d{1,6});/g, (_, n) => safeChar(Number(n)))
    .replace(/&#x([0-9a-f]{1,5});/gi, (_, n) => safeChar(parseInt(n, 16)))
    .replace(/&([a-z]{2,8});/gi, (m, n) => ENTITIES[String(n).toLowerCase()] ?? m);
}

function safeChar(n: number): string {
  if (!Number.isFinite(n) || n <= 0 || n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff)) return ' ';
  return String.fromCodePoint(n);
}

/** Control characters (including NUL, which Postgres text cannot hold) and zero-width or direction marks out; tabs to spaces. */
export function stripControl(s: string): string {
  return s
    .replace(/\t/g, ' ')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f​-‏‪-‮⁠-⁤﻿]/g, '')
    .replace(/\r\n?/g, '\n');
}

/**
 * HTML to text without a DOM: scripts, styles and comments dropped, a link written as "text [https://link]", block tags as line breaks.
 * Not a sanitizer and never used as one: the result is shown as plain text only (React escapes it) and is never put back into HTML.
 */
export function htmlToText(html: string): string {
  let t = dropSpans(html.slice(0, 600_000));
  t = linkSpans(t);
  t = t.replace(/<\s*(?:br|\/p|\/div|\/tr|\/table|\/li|\/ul|\/ol|\/h[1-6]|hr|\/blockquote|\/section|\/article)\b[^<>]*>/gi, '\n');
  t = t.replace(/<\/t[dh]\s*>/gi, ' | ').replace(/<li\b[^<>]*>/gi, '\n- ');
  t = t.replace(/<[^<>]*>/g, ' ');
  t = decodeEntities(t);
  return tidy(stripControl(t));
}

/**
 * Every scan below is linear in the size of the text, whatever it holds: an e-mail of 600,000 "<" or of unclosed tags must not take
 * seconds (a lazy "[\s\S]*?" restarted at every opening tag, or "<[^>]*>" at every "<", is quadratic). So tags are read as [^<>]*, and a
 * closing marker that is missing once is missing for every later opening tag too and is not searched for again.
 */
function dropSpans(html: string): string {
  let out = '';
  let at = 0;
  const lower = html.toLowerCase();
  const missing = new Set<string>();
  const open = /<!--|<(script|style|head|title)\b/gi;
  for (let m = open.exec(html); m; m = open.exec(html)) {
    const kind = m[0] === '<!--' ? '--' : m[1].toLowerCase();
    if (m.index < at) continue;
    if (missing.has(kind)) continue;
    let end = -1;
    if (kind === '--') end = html.indexOf('-->', m.index + 4);
    else {
      const close = /<\/\s*(?:script|style|head|title)\s*>/g;
      // The closing tag must be the same kind as the opening one.
      for (let from = m.index + m[0].length; ; ) {
        const c = lower.indexOf(`</${kind}`, from);
        if (c < 0) break;
        close.lastIndex = c;
        const cm = close.exec(lower);
        if (cm && cm.index === c) {
          end = c + cm[0].length;
          break;
        }
        from = c + 2;
      }
    }
    if (end < 0) {
      missing.add(kind);
      continue;
    }
    out += `${html.slice(at, m.index)} `;
    at = end;
    open.lastIndex = end;
  }
  return out + html.slice(at);
}

/** "<a href=...>label</a>" becomes "label [url]" (or just the label when the link is not https), in one pass. */
function linkSpans(html: string): string {
  let out = '';
  let at = 0;
  const lower = html.toLowerCase();
  const open = /<a\b([^<>]*)>/gi;
  let noClose = false;
  for (let m = open.exec(html); m && !noClose; m = open.exec(html)) {
    const c = lower.indexOf('</a', m.index + m[0].length);
    if (c < 0) {
      noClose = true;
      break;
    }
    const closeEnd = /^<\/a\s*>/.exec(lower.slice(c, c + 40));
    if (!closeEnd) continue;
    const attrs = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(m[1]);
    if (!attrs) continue;
    const href = decodeEntities(String(attrs[1] ?? attrs[2] ?? attrs[3] ?? '')).trim();
    const label = decodeEntities(html.slice(m.index + m[0].length, c).replace(/<[^<>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
    const text = !/^https?:\/\//i.test(href) ? (label ? ` ${label} ` : ' ') : label && label !== href ? ` ${label} [${href}] ` : ` [${href}] `;
    out += html.slice(at, m.index) + text;
    at = c + closeEnd[0].length;
    open.lastIndex = at;
  }
  return out + html.slice(at);
}

/** Spaces collapsed inside lines, blank-line runs cut to one, trimmed. */
export function tidy(s: string): string {
  return s
    .split('\n')
    .map((l) => l.replace(/[  ]+/g, ' ').replace(/\s*\|\s*(?:\|\s*)+/g, ' | ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const URL_RE = /https?:\/\/[^\s<>"'\])]+/gi;

export interface FoundLink {
  /** The link as written, trailing punctuation removed. */
  url: string;
  /** Text before the link on its line (the anchor text in a converted HTML mail), or ''. */
  label: string;
  /** Index of the line it was found on. */
  line: number;
}

const MAX_LINKS = 400;

/** Every http(s) link in the text with the text just before it on the same line. */
export function findLinks(text: string): FoundLink[] {
  const out: FoundLink[] = [];
  const lines = text.split('\n');
  lines.forEach((ln, i) => {
    for (const m of ln.matchAll(URL_RE)) {
      // At most MAX_LINKS links per e-mail, and only the 400 characters before a link are read for its label (a line of thousands of
      // links must not cost thousands of full-line scans).
      if (out.length >= MAX_LINKS) return;
      const url = m[0].replace(/[.,;:!?)]+$/, '');
      let label = ln.slice(Math.max(0, (m.index ?? 0) - 400), m.index).replace(/[\[(<\s:-]+$/, '').trim();
      // A converted anchor reads "label [url]": the label is what is before the "[", and may carry an earlier link's "[url]".
      label = label.replace(/^.*\]\s*/, '').trim();
      out.push({ url, label: label.slice(0, 200), line: i });
    }
  });
  return out;
}

const SECRET_LINK_RE = /unsubscribe|opt[-_]?out|manage[-_]?(?:subscri|pref|your)|preferences|\/u\/|[?&](?:token|auth|key|sig|signature|hash|code|email|e|uid|user|userid|sid|subscriber|s|u|t)=|login|signin|sign-in|\/accounts?\b|confirm|verify|\/remove/i;

/** A link that names the subscriber or lets someone change the subscription: never stored, never shown, never chosen as the bid link. */
export function isPersonalLink(url: string): boolean {
  return SECRET_LINK_RE.test(url);
}

// Bounded parts (RFC limits: 64 local, 63 per label): an unbounded run of word characters with no @ made this scan quadratic on a long body.
const EMAIL_RE = /[\w.+'-]{1,64}@[\w-]{1,63}(?:\.[\w-]{1,63}){1,8}/g;
// A North American phone: 10 digits with separators, optionally +1 and brackets.
const PHONE_RE = /(?<![\w-])(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.‐-―-]*\d{3}[\s.‐-―-]*\d{4}(?![\w-])/g;

// A person's name right after a contact word: "Contact Mary Jones", "Questions? Call Jane Smith", "Attn: R. Brown", "c/o J. Doe".
const NAME_AFTER_RE = /\b((?:[Cc]ontact(?:\s+[Pp]erson)?|CONTACT|[Aa]ttn\.?|ATTN|[Aa]ttention|[Cc]\/[Oo]|POC|[Cc]all|[Aa]sk\s+for|[Bb]uyer|[Pp]urchasing\s+[Aa]gent|[Pp]rocurement\s+[Oo]fficer|[Qq]uestions?\s+(?:to|for)))\b([\s:.-]*)((?:[A-Z][A-Za-z'.-]*\s+){1,2}[A-Z][A-Za-z'.-]*)/g;

/**
 * E-mail addresses and phone numbers replaced by a marker; sign-in or unsubscribe links replaced too; a name written right after a
 * contact word ("Call Jane Smith") replaced. Used on every stored text. Over-removal is the safe side: the text is only for the owner to read.
 */
export function redactContacts(text: string): string {
  return text
    .replace(URL_RE, (u) => (isPersonalLink(u) ? '[link removed]' : u))
    .replace(EMAIL_RE, '[address removed]')
    .replace(PHONE_RE, '[phone removed]')
    .replace(NAME_AFTER_RE, (_m, word: string, gap: string) => `${word}${gap}[name removed]`);
}

/** The stored raw text: control characters out, contacts redacted, cut to `max` characters with a mark when cut. */
export function storedText(text: string, max: number): string {
  const t = redactContacts(tidy(stripControl(text)));
  return t.length <= max ? t : `${t.slice(0, max - 20).trimEnd()}\n[cut at ${max} characters]`;
}

/** One line, cut to `max`, contacts redacted. For the subject. */
export function oneLineText(text: string, max: number): string {
  const t = redactContacts(stripControl(text)).replace(/\s+/g, ' ').trim();
  return t.length <= max ? t : `${t.slice(0, max - 3).trimEnd()}...`;
}

/** The domain of an address or "Name <address>", lower-cased, or null. Only the domain is ever kept (never a name or an address). */
export function senderDomain(from: unknown): string | null {
  if (typeof from !== 'string') return null;
  const m = /@([a-z0-9.-]+\.[a-z]{2,})\b/i.exec(from.slice(0, 500));
  return m ? m[1].toLowerCase().replace(/\.+$/, '') : null;
}

/** Lower-case letters and digits only. */
export const squash = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '');

/** A host without "www.", lower-case; '' when the link does not parse. */
export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

/** True when `host` is `base` or a subdomain of it. */
export const onHost = (host: string, base: string): boolean => !!host && !!base && (host === base || host.endsWith(`.${base}`));
