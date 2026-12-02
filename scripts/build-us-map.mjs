#!/usr/bin/env node
/**
 * Round 43: builds the US state outlines the /coverage map draws (public/coverage/us-states.svg and lib/coverage/us-states.ts).
 *
 * Source: us-atlas 3.0.1 states-albers-10m.json (npm package us-atlas, ISC licence, Copyright Michael Bostock). Its geometry is the US Census
 * Bureau's cartographic state boundary files, 2017 edition (a US government work, public domain), already projected with
 * d3.geoAlbersUsa().scale(1300).translate([487.5, 305]) into a 975 x 610 box. lib/coverage/projection.ts projects a pin's latitude and
 * longitude with the same projection, so pins and outlines line up.
 *
 * Not run by the build and not a dependency: run it by hand when the outlines need rebuilding.
 *   npm pack us-atlas@3.0.1 && tar xzf us-atlas-3.0.1.tgz
 *   node scripts/build-us-map.mjs package/states-albers-10m.json
 *
 * Each shared arc is simplified once (Douglas-Peucker, TOLERANCE px), so neighbouring states keep one common edge, then rounded to 0.1 px.
 *
 * us-atlas licence (ISC), reproduced as it asks:
 *
 * Copyright 2013-2019 Michael Bostock
 *
 * Permission to use, copy, modify, and/or distribute this software for any purpose
 * with or without fee is hereby granted, provided that the above copyright notice
 * and this permission notice appear in all copies.
 *
 * THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
 * REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND
 * FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
 * INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS
 * OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER
 * TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF
 * THIS SOFTWARE.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ISC_NOTICE = 'us-atlas licence (ISC), reproduced as it asks:\n\nCopyright 2013-2019 Michael Bostock\n\nPermission to use, copy, modify, and/or distribute this software for any purpose\nwith or without fee is hereby granted, provided that the above copyright notice\nand this permission notice appear in all copies.\n\nTHE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH\nREGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND\nFITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,\nINDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS\nOF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER\nTORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF\nTHIS SOFTWARE.';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TOLERANCE = 0.45;
const MIN_RING_AREA = 1.5; // px²: islands smaller than this are left out

const NAMES = {
  Alabama: 'AL', Alaska: 'AK', Arizona: 'AZ', Arkansas: 'AR', California: 'CA', Colorado: 'CO', Connecticut: 'CT', Delaware: 'DE',
  'District of Columbia': 'DC', Florida: 'FL', Georgia: 'GA', Hawaii: 'HI', Idaho: 'ID', Illinois: 'IL', Indiana: 'IN', Iowa: 'IA',
  Kansas: 'KS', Kentucky: 'KY', Louisiana: 'LA', Maine: 'ME', Maryland: 'MD', Massachusetts: 'MA', Michigan: 'MI', Minnesota: 'MN',
  Mississippi: 'MS', Missouri: 'MO', Montana: 'MT', Nebraska: 'NE', Nevada: 'NV', 'New Hampshire': 'NH', 'New Jersey': 'NJ',
  'New Mexico': 'NM', 'New York': 'NY', 'North Carolina': 'NC', 'North Dakota': 'ND', Ohio: 'OH', Oklahoma: 'OK', Oregon: 'OR',
  Pennsylvania: 'PA', 'Rhode Island': 'RI', 'South Carolina': 'SC', 'South Dakota': 'SD', Tennessee: 'TN', Texas: 'TX', Utah: 'UT',
  Vermont: 'VT', Virginia: 'VA', Washington: 'WA', 'West Virginia': 'WV', Wisconsin: 'WI', Wyoming: 'WY',
};

const file = process.argv[2];
if (!file) {
  console.error('usage: node scripts/build-us-map.mjs <path to us-atlas states-albers-10m.json>');
  process.exit(1);
}
const topo = JSON.parse(readFileSync(file, 'utf8'));
const { scale, translate } = topo.transform;

// Decode the delta-encoded, quantized arcs.
const arcs = topo.arcs.map((arc) => {
  let x = 0;
  let y = 0;
  return arc.map(([dx, dy]) => {
    x += dx;
    y += dy;
    return [x * scale[0] + translate[0], y * scale[1] + translate[1]];
  });
});

function simplify(points, tol) {
  if (points.length <= 2) return points;
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, ay] = points[a];
    const [bx, by] = points[b];
    const len = Math.hypot(bx - ax, by - ay);
    let best = -1;
    let bestD = 0;
    for (let i = a + 1; i < b; i++) {
      const [px, py] = points[i];
      const d = len === 0 ? Math.hypot(px - ax, py - ay) : Math.abs((bx - ax) * (ay - py) - (ax - px) * (by - ay)) / len;
      if (d > bestD) {
        bestD = d;
        best = i;
      }
    }
    if (best > 0 && bestD > tol) {
      keep[best] = 1;
      stack.push([a, best], [best, b]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

const simple = arcs.map((a) => simplify(a, TOLERANCE));
const arcPoints = (i) => (i >= 0 ? simple[i] : [...simple[~i]].reverse());

function ring(indices) {
  const out = [];
  for (const i of indices) {
    const pts = arcPoints(i);
    out.push(...(out.length ? pts.slice(1) : pts));
  }
  return out;
}

const area = (pts) => Math.abs(pts.reduce((s, [x, y], i) => {
  const [nx, ny] = pts[(i + 1) % pts.length];
  return s + x * ny - nx * y;
}, 0)) / 2;

const r = (n) => (Math.round(n * 10) / 10).toFixed(1).replace(/\.0$/, '');
function pathOf(pts, close) {
  let d = '';
  let last = '';
  pts.forEach(([x, y], i) => {
    const p = `${r(x)},${r(y)}`;
    if (p === last) return;
    d += (i === 0 ? 'M' : 'L') + p;
    last = p;
  });
  return close ? `${d}Z` : d;
}

const states = [];
const usedBy = new Map(); // arc index -> set of geometry ids
for (const g of topo.objects.states.geometries) {
  const code = NAMES[g.properties.name];
  if (!code) continue;
  const polys = g.type === 'Polygon' ? [g.arcs] : g.arcs;
  let d = '';
  for (const poly of polys) {
    poly.forEach((rg, k) => {
      for (const i of rg) {
        const key = i >= 0 ? i : ~i;
        const s = usedBy.get(key) ?? new Set();
        s.add(code);
        usedBy.set(key, s);
      }
      const pts = ring(rg);
      if (k === 0 && area(pts) < MIN_RING_AREA) return;
      if (k > 0 && area(pts) < MIN_RING_AREA) return;
      d += pathOf(pts, true);
    });
  }
  states.push({ code, name: g.properties.name, d });
}
states.sort((a, b) => a.code.localeCompare(b.code));

// Inner borders: arcs shared by two states, drawn once.
let borders = '';
for (const [i, s] of usedBy) if (s.size > 1) borders += pathOf(simple[i], false);

const svg = [
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 975 610" width="975" height="610">',
  `<!-- US states. Geometry: US Census Bureau cartographic boundary files 2017 (public domain), via us-atlas 3.0.1, Albers USA projection, simplified for Holler (scripts/build-us-map.mjs).\n\n${ISC_NOTICE}\n-->`,
  '<style>.s{fill:#e6e4da}.b{fill:none;stroke:#ffffff;stroke-width:1.1;stroke-linejoin:round}</style>',
  ...states.map((s) => `<path class="s" id="st-${s.code}" d="${s.d}"/>`),
  `<path class="b" d="${borders}"/>`,
  '</svg>',
  '',
].join('\n');

mkdirSync(join(ROOT, 'public/coverage'), { recursive: true });
writeFileSync(join(ROOT, 'public/coverage/us-states.svg'), svg);

const ts = [
  '/**',
  ' * GENERATED by scripts/build-us-map.mjs: do not edit by hand.',
  ' * US state outlines in the 975 x 610 Albers USA box of lib/coverage/projection.ts. Geometry: US Census Bureau cartographic boundary',
  ' * files, 2017 edition (public domain), redistributed by us-atlas 3.0.1 (ISC licence, Copyright Michael Bostock), simplified for Holler.',
  ' * The /coverage page draws every state from public/coverage/us-states.svg (one cached file) and uses these paths only to shade the',
  ' * states that have a live place, so each page carries a few outlines, not all of them.',
  ' *',
  ...ISC_NOTICE.split('\n').map((l) => ` * ${l}`.trimEnd()),
  ' */',
  'export const US_STATE_PATHS: Readonly<Record<string, string>> = {',
  ...states.map((s) => `  ${s.code}: '${s.d}',`),
  '};',
  '',
].join('\n');
writeFileSync(join(ROOT, 'lib/coverage/us-states.ts'), ts);

console.log(`states ${states.length}, svg ${svg.length} bytes, ts ${ts.length} bytes`);
