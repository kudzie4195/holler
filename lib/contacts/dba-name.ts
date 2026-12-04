import { looksLikeFullPersonName, looksLikePersonName } from './org';
import { hasLegalSuffix, isPlaceholderName } from './trade-name';

/**
 * Round 48 review D1-4: a licence's DBA ("doing business as") is a TRADE name by definition (the name on the door of a bar or restaurant),
 * so it is not held to the strict licence rule (trade-name.ts cleanBusinessName, which refuses any listed surname or possessive, so "BAYOU
 * GRILL", "THE BROOKLYN TAVERN" and "JOE'S PIZZA" all fail it). It is accepted unless it reads as a person's name, by the existing
 * person-name detectors (org.ts looksLikePersonName, looksLikeFullPersonName), applied to the DBA with its venue words taken out:
 *
 *  - it must name a venue (VENUE_WORDS: grill, tavern, pizza, bar, restaurant ...): a DBA with none ("JOHN SMITH", "MARIA GARCIA") gives
 *    nothing;
 *  - the words left once the venue words, "the", "and", "&" and a possessive 's are removed must not read as a person when two or more
 *    are left ("MARIA GARCIA PIZZA" gives nothing); one word left is a shop-name word ("JOE'S PIZZA" leaves "JOE" and passes);
 *  - a word it shares with the row's other name columns (the licensee) gives nothing when that licensee is a full personal name with no
 *    legal form ("SMITH'S TAVERN" licensed to "JOHN SMITH"; "BAYOU GRILL" licensed to "BAYOU GRILL LLC" is fine);
 *  - plain shape: letters, digits, spaces and & ' . , - only, 3 to 80 characters, no phone-like digit run, not a placeholder.
 *
 * Used only where a source names its DBA column (OrgSpec.tradeNameField, the SLA pending licences). The contact keeps `tradeName: true` in
 * memory so the write-time re-check (sanitize.ts) applies this same rule; holler_signal_contacts stores no such flag, and the paid lookup
 * and outreach readers, which re-check with the strict rule, leave such a name out. Pure.
 */

export const VENUE_WORDS: ReadonlySet<string> = new Set(
  (
    'bar bars pub tavern grill grille restaurant restaurante cafe cafes bistro kitchen pizza pizzeria deli diner lounge club hotel inn ' +
    'brewery brewpub brewing taproom taphouse cantina trattoria osteria steakhouse sushi taqueria eatery bbq barbecue burger burgers bakery ' +
    'saloon cocktails cocktail wine wines beer beers spirits ramen noodle noodles bodega cocina comedor ristorante brasserie gastropub ' +
    'biergarten beerhall hall smokehouse chophouse oyster seafood tapas dumpling dumplings bagel bagels creperie cafeteria catering caterers ' +
    'banquet banquets nightclub karaoke billiards bowling theater theatre cinema venue'
  ).split(' '),
);

const STOP = new Set(['the', 'and', '&', 'of', 'at', 'on', 'in', 'y', 'el', 'la', 'le', 'de', 'del']);

const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '');

function words(s: string): string[] {
  return fold(s)
    .toLowerCase()
    .split(/[\s,./-]+/)
    .map((w) => w.replace(/^'+|'+$/g, '').replace(/['’]s$/, ''))
    .filter(Boolean);
}

export function cleanDbaTradeName(raw: unknown, ctx: { otherNames?: readonly (string | null | undefined)[] } = {}): string | null {
  if (typeof raw !== 'string') return null;
  const name = fold(raw).replace(/\s+/g, ' ').trim();
  if (name.length < 3 || name.length > 80) return null;
  if (isPlaceholderName(name)) return null;
  if (!/^[A-Za-z0-9&'.,\- ]+$/.test(name)) return null;
  if (/\d{5,}/.test(name.replace(/[\s.-]/g, ''))) return null;
  const ws = words(name);
  if (!ws.some((w) => VENUE_WORDS.has(w))) return null;
  const rest = ws.filter((w) => !VENUE_WORDS.has(w) && !STOP.has(w));
  // One word left ("JOE" of "JOE'S PIZZA", "BROOKLYN" of "THE BROOKLYN TAVERN") is a shop-name word, not a person's full name.
  if (rest.length >= 2) {
    const restText = rest.join(' ');
    if (looksLikePersonName(restText) || looksLikeFullPersonName(restText)) return null;
  }
  for (const other of ctx.otherNames ?? []) {
    if (typeof other !== 'string' || !other.trim()) continue;
    // A licensee with a legal form (LLC, Inc, Corp ...) is a company; only a full personal name counts ("JOHN SMITH", "SMITH, J").
    if (hasLegalSuffix(other) || !looksLikeFullPersonName(other)) continue;
    const ow = new Set(words(other).filter((w) => !STOP.has(w)));
    if (rest.some((w) => ow.has(w))) return null;
  }
  return name;
}
