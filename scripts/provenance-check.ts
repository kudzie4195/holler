/**
 * Round 50: check a saved copy of a page from another site for Holler's hidden provenance markers (lib/hardening/provenance.ts).
 *
 *   CRON_SECRET=... npm run provenance:check -- <saved-page.html> [record id ...]
 *
 * Reads only the local file you saved (File > Save Page As, or "view source" pasted into a file); it fetches nothing. It prints every
 * data-holler-ref (the Holler deploy the copy came from) and every data-hr record marker. Give record ids (the numbers from Holler's own
 * city or weekly page for the same records) and it says which markers were made by Holler for those records with this CRON_SECRET.
 */
import { readFileSync } from 'node:fs';
import { markerMatches } from '../lib/hardening/provenance';

function main(argv: string[]): number {
  const [file, ...ids] = argv;
  if (!file) {
    console.log('Usage: npm run provenance:check -- <saved-page.html> [record id ...]');
    return 2;
  }
  const html = readFileSync(file, 'utf8');
  const refs = [...new Set([...html.matchAll(/data-holler-ref="([^"]{1,64})"/g)].map((m) => m[1]))];
  const markers = [...new Set([...html.matchAll(/data-hr="([^"]{1,64})"/g)].map((m) => m[1]))];
  console.log(`Page markers (data-holler-ref): ${refs.length ? refs.join(', ') : 'none'}`);
  console.log(`Record markers (data-hr): ${markers.length}`);
  if (!process.env.CRON_SECRET) console.log('CRON_SECRET is not set: record markers cannot be checked, only listed.');
  for (const m of markers) {
    const hits = ids.filter((id) => process.env.CRON_SECRET && markerMatches(m, id));
    console.log(`  ${m}${hits.length ? `  matches record ${hits.join(', ')}` : ''}`);
  }
  return 0;
}

process.exitCode = main(process.argv.slice(2));
