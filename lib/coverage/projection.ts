/**
 * Round 43: latitude and longitude to a point on the /coverage map. The same projection the state outlines were drawn with
 * (lib/coverage/us-states.ts, public/coverage/us-states.svg): d3.geoAlbersUsa().scale(1300).translate([487.5, 305]), a 975 x 610 box.
 * Written out here (three conic equal-area projections, as d3-geo composes them) so the page needs no map library. Pure and client-safe.
 * tests/coverage/coverage-map.test.ts holds it to points d3 itself gives.
 */
export const MAP_WIDTH = 975;
export const MAP_HEIGHT = 610;

const RAD = Math.PI / 180;
const SCALE = 1300;
const TX = 487.5;
const TY = 305;

interface Conic {
  n: number;
  c: number;
  r0: number;
  rotate: number;
  /** The projected centre, so that it lands on the translate point. */
  cx: number;
  cy: number;
  k: number;
  tx: number;
  ty: number;
}

function raw(n: number, c: number, r0: number, lambda: number, phi: number): [number, number] {
  const r = Math.sqrt(Math.max(0, c - 2 * n * Math.sin(phi))) / n;
  return [r * Math.sin(lambda * n), r0 - r * Math.cos(lambda * n)];
}

function conic(parallels: [number, number], rotate: number, center: [number, number], k: number, tx: number, ty: number): Conic {
  const sy0 = Math.sin(parallels[0] * RAD);
  const n = (sy0 + Math.sin(parallels[1] * RAD)) / 2;
  const c = 1 + sy0 * (2 * n - sy0);
  const r0 = Math.sqrt(c) / n;
  const [cx, cy] = raw(n, c, r0, center[0] * RAD, center[1] * RAD);
  return { n, c, r0, rotate, cx, cy, k, tx, ty };
}

function apply(p: Conic, lon: number, lat: number): [number, number] {
  let lambda = (lon + p.rotate) * RAD;
  if (lambda > Math.PI) lambda -= 2 * Math.PI;
  if (lambda < -Math.PI) lambda += 2 * Math.PI;
  const [x, y] = raw(p.n, p.c, p.r0, lambda, lat * RAD);
  return [p.tx + p.k * (x - p.cx), p.ty - p.k * (y - p.cy)];
}

// d3.geoAlbersUsa: the lower 48 (geoAlbers), Alaska and Hawaii insets.
const LOWER48 = conic([29.5, 45.5], 96, [-0.6, 38.7], SCALE, TX, TY);
const ALASKA = conic([55, 65], 154, [-2, 58.5], SCALE * 0.35, TX - 0.307 * SCALE, TY + 0.201 * SCALE);
const HAWAII = conic([8, 18], 157, [-3, 19.9], SCALE, TX - 0.205 * SCALE, TY + 0.212 * SCALE);

/** Map point of a place, rounded to 0.1. Alaska and Hawaii land in their insets. Null for a point that is not a number. */
export function projectUs(lat: number, lon: number): [number, number] | null {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const p = lat > 50 && lon < -129 ? ALASKA : lat < 23.5 && lon < -150 ? HAWAII : LOWER48;
  const [x, y] = apply(p, lon, lat);
  return [Math.round(x * 10) / 10, Math.round(y * 10) / 10];
}
