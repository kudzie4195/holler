/**
 * Round 50: rewrite the bundled crawler IP lists (lib/hardening/crawler-ranges.json) from the vendor JSON files.
 *
 *   npm run crawler-ranges:refresh
 *
 * Fetches every list in lib/hardening/crawlers.ts CRAWLER_LISTS (Google, Bing, Apple, DuckDuckGo, OpenAI). A list that cannot be read
 * keeps its current entry and is named in the output. Commit the changed file; the next deploy ships it as the fallback copy.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { CRAWLER_LISTS, FETCH_TIMEOUT_MS, prefixesOf } from '../lib/hardening/crawlers';

const FILE = 'lib/hardening/crawler-ranges.json';

async function main(): Promise<number> {
  const doc = JSON.parse(readFileSync(FILE, 'utf8')) as { note: string; lists: Record<string, unknown> };
  let failed = 0;
  for (const l of CRAWLER_LISTS) {
    try {
      const res = await fetch(l.url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS * 3), headers: { accept: 'application/json' } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as { creationTime?: unknown };
      const prefixes = prefixesOf(json);
      if (!prefixes || prefixes.length === 0) throw new Error('no prefixes in the file');
      doc.lists[l.id] = { seed: false, creationTime: typeof json.creationTime === 'string' ? json.creationTime : null, fetchedAt: new Date().toISOString(), prefixes };
      console.log(`${l.id}: ${prefixes.length} ranges`);
    } catch (e) {
      failed += 1;
      console.log(`${l.id}: NOT updated (${e instanceof Error ? e.message : 'error'}), kept the current entry`);
    }
  }
  writeFileSync(FILE, `${JSON.stringify(doc, null, 2)}\n`);
  return failed ? 1 : 0;
}

main().then((code) => {
  process.exitCode = code;
});
