import { t, type Lang } from '@/lib/i18n';

/**
 * Round 45: attribution a source's terms require next to its records (client-safe, no switch read). Today only Arlington County, Virginia:
 * its Open Data Public Use Notice says any use must show "Arlington County Data API was used for this purpose, but it is not endorsed or
 * certified by Arlington County." The English sentence is that text word for word; the Spanish one adds a translation in front of it.
 * Shown under the source line of a feed card (components/feed/brief-block.tsx), a /check record, an empty-feed example and a city page
 * record, and sent with a mobile feed card. Null for every other source.
 */
const ATTRIBUTION_KEY: Record<string, 'srcl.attr.arlingtonva'> = {
  'odata-arlingtonva-permits': 'srcl.attr.arlingtonva',
  // Round 48: the same county API, the same required sentence.
  'odata-arlingtonva-stop-work': 'srcl.attr.arlingtonva',
  'odata-arlingtonva-sales': 'srcl.attr.arlingtonva',
};

export function sourceAttribution(source: string | null | undefined, lang: Lang = 'en'): string | null {
  const key = typeof source === 'string' ? ATTRIBUTION_KEY[source.trim()] : undefined;
  return key ? t(lang, key) : null;
}
