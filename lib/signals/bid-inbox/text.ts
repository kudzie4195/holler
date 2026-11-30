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

/** A UTF-16 surrogate with no partner (a forwarder's JSON "\ud800"): Postgres refuses it, so it never reaches a column. */
const LONE_SURROGATE_RE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
export const stripLoneSurrogates = (s: string): string => s.replace(LONE_SURROGATE_RE, '');

/** Control characters (including NUL, which Postgres text cannot hold), lone surrogates and zero-width or direction marks out; tabs to spaces. */
export function stripControl(s: string): string {
  return stripLoneSurrogates(s)
    .replace(/\t/g, ' ')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/g, '')
    .replace(/\r\n?/g, '\n');
}

/** The text cut to `max` characters without splitting a surrogate pair. */
export function clip(s: string, max: number): string {
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  return /[\ud800-\udbff]$/.test(cut) ? cut.slice(0, -1) : cut;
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

/**
 * Spaces collapsed inside lines (every kind of white space except the line break: no-break and em spaces, U+3000, U+2028, form feeds ...
 * each run becomes one space FIRST, so no pattern after it ever meets a long run), blank-line runs cut to one, trimmed. Linear in the text.
 */
export function tidy(s: string): string {
  return s
    .split('\n')
    .map((l) => l.replace(/[^\S\n]+/g, ' ').replace(/ ?\| ?(?:\| ?)+/g, ' | ').trim())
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
// Letters of any script count (a local part such as "josé.pé"), and so does the percent-encoded "@" of a link ("%40") and the spelled
// "[at]" / "(at)" / " at " between brackets with "[dot]" for the dots.
const LOCAL = String.raw`[\p{L}\p{N}_.+'-]{1,64}`;
const LABEL = String.raw`[\p{L}\p{N}-]{1,63}`;
const EMAIL_RE = new RegExp(String.raw`${LOCAL}(?:@|%40|%2540|\s?[\[(]\s?at\s?[\])]\s?)${LABEL}(?:(?:\.|\s?[\[(]\s?dot\s?[\])]\s?)${LABEL}){1,8}`, 'giu');
// A phone: North American with 10 digits and separators (optionally +1 and brackets), or international "+CC" with 7 to 13 more digits.
const PHONE_RE = /(?<![\w-])(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.‐-―-]*\d{3}[\s.‐-―-]*\d{4}(?![\w-])/g;
const INTL_PHONE_RE = /(?<![\w-])\+\d{1,3}(?:[\s.‐-―()-]{0,3}\d){7,13}(?![\w-])/g;

// Every pattern below starts at a "letter boundary" written as a lookbehind over the SAME class the letters use ((?<![\p{L}\p{N}])).
// `\b` must not be used here: under the u flag it still sees only ASCII word characters, so in a run like "aÉaÉaÉ" it finds a
// boundary before every capital and the scan restarts there (quadratic). Every run of letters is bounded too ({n,m}), and the text
// is cut to its stored size before it gets here, so the worst case is small and linear in the text.
const NB = String.raw`(?<![\p{L}\p{N}])`;
const NAME = String.raw`\p{Lu}[\p{L}'.-]{0,39}`;
const GAP = String.raw`\s{1,3}`;
// Inside a line only: the two title rules must never join a title to the next line ("Construction Manager\nBid Number").
const LGAP = String.raw`[^\S\n]{1,3}`;
const TITLE_WORD = String.raw`(?:Specialist|Officer|Manager|Coordinator|Director|Administrator|Analyst|Supervisor|Clerk|Representative|Buyer|Agent)`;
const CAP_WORD = String.raw`\p{Lu}\p{L}{1,39}`;
// A person's name right after a contact word: "Contact Mary Jones", "Questions? Call Jane Smith", "Attn: R. Brown", "c/o J. Doe",
// "Submitted by John A. Doe", "Please ask for Mary Jones", "reach out to Mary Jones".
const NAME_AFTER_RE = new RegExp(
  String.raw`${NB}((?:[Cc]ontact(?:\s{1,3}[Pp]erson|\s{1,3}[Nn]ame)?|CONTACT|[Aa]ttn\.?|ATTN|[Aa]ttention|[Cc]\/[Oo]|POC|[Pp]oint\s{1,3}of\s{1,3}[Cc]ontact|[Cc]all|[Aa]sk\s{1,3}for|[Rr]each\s{1,3}out\s{1,3}to|[Bb]uyer|[Pp]urchasing\s{1,3}[Aa]gent|[Pp]rocurement\s{1,3}[Oo]fficer|[Qq]uestions?\s{1,3}(?:to|for)|[Dd]irected\s{1,3}to|(?:[Ss]ubmitted|[Pp]repared|[Pp]osted|[Ss]ent|[Ss]igned|[Cc]reated|[Aa]pproved)\s{1,3}by))(?![\p{L}\p{N}])([\s:.-]{0,6})((?:${NAME}${GAP}){1,2}${NAME})`,
  'gu',
);
// A name after a job title: "Procurement Specialist Robert Brown", "Senior Buyer Mary Jones".
const NAME_AFTER_TITLE_RE = new RegExp(
  String.raw`${NB}((?:${CAP_WORD}${LGAP}){0,2}${TITLE_WORD})${LGAP}((?:${NAME}${LGAP}){1,2}${NAME})`,
  'gu',
);
// A name before a job title, set off by a comma or dash: "Maria O'Brien, Senior Buyer", "Jane Q. Smith - Purchasing Manager".
const NAME_BEFORE_TITLE_RE = new RegExp(
  String.raw`${NB}(${NAME}(?:${GAP}${NAME}){1,2})([ \t]{0,2}[,–—-][ \t]{0,2}(?:${CAP_WORD}${GAP}){0,2}${TITLE_WORD})(?=[^\S\n]{0,3}(?:$|[,;.|)]))`,
  'gmu',
);
// Words of a bid title or an agency name. A "name" that holds one of them is not a person ("Tree Trimming Services - Parks Supervisor",
// "Marietta Housing Authority, Procurement Officer"), so the two title rules keep it. Kept short on purpose: no surnames.
const NOT_A_NAME = new Set(
  (
    'services service system systems replacement renovation remodel maintenance repair repairs construction project projects bid bids rfp rfq rfi ' +
    'ifb itb request proposal proposals quote quotes qualifications contract contracts procurement purchasing authority county city town village ' +
    'state department dept division office board commission commissioners district schools school public hall station plant center centre park parks ' +
    'fire police library housing water sewer resources fleet building buildings facility facilities road roads street streets bridge bridges ' +
    'program improvement improvements capital upgrade upgrades installation install supply supplies equipment vehicle vehicles software ' +
    'management manager director officer coordinator administrator analyst supervisor clerk representative buyer agent specialist assistant ' +
    'owner risk generator emergency janitorial landscaping paving roofing hvac electrical plumbing demolition design engineering inspection ' +
    'tree trimming cleaning security transit airport county\'s county of the and for at new annual on-call'
  ).split(' '),
);
const looksLikeName = (words: string): boolean =>
  words.split(/[^\S\n]+/).every((w) => !NOT_A_NAME.has(w.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '').toLowerCase()));

// A greeting that names someone: "Dear Kudzi Moyo," / "Hello Mary," (not "Dear Vendor," or "Hello all,").
const GENERIC_ADDRESSEE = /^(?:all|everyone|everybody|team|vendors?|bidders?|suppliers?|contractors?|subscribers?|sir|madam|sirs|colleagues?|customers?|friends?|businesses|business|registered|valued|interested|there|procurement|purchasing|city|county|town|village|bid|bids|bidder)$/i;
const GREETING_RE = new RegExp(String.raw`^([^\S\n]{0,8}(?:Dear|Hello|Hi|Hey|Greetings)[^\S\n]{1,3})((?:${NAME}[^\S\n]{1,3}){0,2}${NAME})([^\S\n]{0,3}[,:])`, 'gmu');
const CLOSING_RE = /^\s*(?:sincerely|regards|best\s+regards|kind\s+regards|warm\s+regards|best|thanks|thank\s+you|respectfully|cordially|yours\s+truly|yours\s+sincerely|with\s+thanks)\s*[,.!]?\s*$/i;
const NAME_LINE_RE = new RegExp(String.raw`^\s{0,8}${NAME}(?:\s{1,3}\p{Lu}\.)?(?:\s{1,3}${NAME}){1,2}\s{0,8}$`, 'u');
const JOB_WORD_RE = /\b(?:specialist|officer|manager|coordinator|director|administrator|analyst|supervisor|clerk|representative|buyer|agent|assistant|purchasing|procurement)\b/i;

/** A signature: the name line after "Sincerely," and a name line that sits right above a job title or a removed phone or address. */
function redactSignatures(text: string): string {
  const lines = text.split('\n');
  let prevNonEmpty = '';
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    if (ln.trim() === '') continue;
    if (ln.length <= 60 && NAME_LINE_RE.test(ln)) {
      let next = '';
      for (let k = i + 1; k < lines.length && k <= i + 2; k++) if (lines[k].trim() !== '') { next = lines[k]; break; }
      const afterClosing = CLOSING_RE.test(prevNonEmpty);
      const aboveContact = next !== '' && (JOB_WORD_RE.test(next) || /\[(?:phone|address) removed\]/.test(next)) && next.length <= 120;
      if (afterClosing || aboveContact) lines[i] = '[name removed]';
    }
    prevNonEmpty = ln;
  }
  return lines.join('\n');
}

/**
 * E-mail addresses (any script, percent-encoded or spelled with [at] and [dot]) and phone numbers (North American and international)
 * replaced by a marker; sign-in or unsubscribe links replaced too; a person's name replaced when it follows a contact word ("Call Jane
 * Smith", "Submitted by John A. Doe"), a job title ("Procurement Specialist Robert Brown"), a greeting ("Dear Mary Jones,") or sits in a
 * signature ("Sincerely," then the name). Used on every stored text. Over-removal is the safe side: the text is only for the owner to
 * read, and nothing parses the redacted copy.
 */
export function redactContacts(text: string, opts: { beforeTitle?: boolean } = {}): string {
  const beforeTitle = opts.beforeTitle !== false;
  return redactSignatures(
    text
      .replace(URL_RE, (u) => (isPersonalLink(u) ? '[link removed]' : u))
      .replace(EMAIL_RE, '[address removed]')
      .replace(PHONE_RE, '[phone removed]')
      .replace(INTL_PHONE_RE, '[phone removed]')
      .replace(NAME_AFTER_RE, (_m, word: string, gap: string) => `${word}${gap}[name removed]`)
      .replace(NAME_AFTER_TITLE_RE, (m, title: string, name: string) => (looksLikeName(name) ? `${title} [name removed]` : m))
      .replace(NAME_BEFORE_TITLE_RE, (m, name: string, tail: string) => (beforeTitle && looksLikeName(name) ? `[name removed]${tail}` : m))
      .replace(GREETING_RE, (m, lead: string, name: string, end: string) => (GENERIC_ADDRESSEE.test(name.trim().split(/\s+/)[0]) ? m : `${lead}[name removed]${end}`)),
  );
}

/** Redaction never sees more than the stored size plus this much (the marks it adds and the cut itself fit inside). */
const REDACT_SLACK = 2_000;

/**
 * The stored raw text: control characters out, white space collapsed (linear), then CUT to `max` plus a little slack BEFORE the contacts
 * are redacted (so redaction only ever scans about `max` characters, however big the mail), cut to `max` with a mark when cut.
 */
export function storedText(text: string, max: number): string {
  const t = tidy(stripControl(text));
  const wasCut = t.length > max + REDACT_SLACK;
  const r = redactContacts(wasCut ? clip(t, max + REDACT_SLACK) : t);
  if (!wasCut && r.length <= max) return r;
  const mark = `\n[cut at ${max} characters]`;
  return `${clip(r, max - mark.length).trimEnd()}${mark}`;
}

/** One line, cut to `max`, contacts redacted. For the subject. */
export function oneLineText(text: string, max: number): string {
  const one = stripControl(text).replace(/\s+/g, ' ').trim();
  const wasCut = one.length > max + REDACT_SLACK;
  const t = redactContacts(wasCut ? clip(one, max + REDACT_SLACK) : one, { beforeTitle: false });
  return !wasCut && t.length <= max ? t : `${clip(t, max - 3).trimEnd()}...`;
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
