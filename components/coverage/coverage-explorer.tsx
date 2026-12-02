'use client';

import Link from 'next/link';
import { useId, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { Chip } from '../chip';
import { buttonClasses } from '../button';
import type { CoverageView, PlaceView } from '@/lib/coverage/view';
import type { FeedGroup, PlaceType } from '@/lib/coverage/model';

/**
 * Round 43: the interactive part of /coverage: the map, its filters, the place panel and the searchable list.
 *
 * Works without JavaScript: the server render has the map with every pin as a link to its row in the list, the default panel (what
 * every US ZIP gets, the free check) and the full list, which carries everything the panel shows. After hydration the pins become
 * buttons that open the panel, and the filters and the search appear (they are never rendered while they cannot work).
 * The list is the accessible equivalent of the map: every place, its status in words, what Holler reads there and a check link.
 * Every string arrives already worded (lib/coverage/view.ts), so this bundle carries no dictionary.
 * Below 640 px the table rows stack (display: block), which makes some screen readers drop table semantics, so the table, its row
 * groups, rows and cells carry their roles explicitly.
 */

const noop = () => () => {};
const onClient = () => true;
const onServer = () => false;

const W = 975;
const H = 610;
/** Map units two dots must be apart to stay distinct (San Francisco and Oakland are 3 apart). */
const MIN_GAP = 15;

/** Pin dot diameter in px: a live place grows with its local feeds. */
export function pinSize(p: Pick<PlaceView, 'type' | 'localFeeds'>): number {
  if (p.type === 'live') return Math.min(30, Math.round(12 + 3.2 * Math.sqrt(p.localFeeds)));
  return p.type === 'soon' ? 18 : 11;
}

/** Where each dot is drawn: its own point, moved just enough that no two dots sit on each other. The list keeps the true places. */
export function spreadPins(places: readonly Pick<PlaceView, 'key' | 'x' | 'y'>[]): Record<string, { x: number; y: number }> {
  const out: Record<string, { x: number; y: number }> = {};
  const placed: { x: number; y: number }[] = [];
  for (const p of places) {
    let { x, y } = p;
    for (let pass = 0; pass < 4; pass++) {
      const near = placed.find((q) => Math.hypot(q.x - x, q.y - y) < MIN_GAP);
      if (!near) break;
      const dx = x - near.x;
      const dy = y - near.y;
      const len = Math.hypot(dx, dy) || 1;
      const ux = len === 1 && dx === 0 && dy === 0 ? 1 : dx / len;
      const uy = len === 1 && dx === 0 && dy === 0 ? 0 : dy / len;
      x = near.x + ux * MIN_GAP;
      y = near.y + uy * MIN_GAP;
    }
    out[p.key] = { x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10 };
    placed.push({ x, y });
  }
  return out;
}

const DOT: Record<PlaceType, string> = {
  live: 'rounded-full bg-success border-2 border-surface shadow-soft',
  soon: 'rounded-full bg-surface border-[3px] border-warn',
  bids: 'rounded-[3px] bg-civic-mark border border-surface',
};

const PILL: Record<PlaceType, string> = {
  live: 'bg-success-soft text-success-ink',
  soon: 'bg-warn-soft text-warn-ink',
  bids: 'bg-civic text-civic-ink',
};

export function StatusPill({ type, children }: { type: PlaceType; children: string }) {
  return <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-sm font-semibold ${PILL[type]}`}>{children}</span>;
}

function LegendMark({ type }: { type: PlaceType }) {
  const size = type === 'live' ? 14 : type === 'soon' ? 14 : 10;
  return <span aria-hidden="true" className={`inline-block shrink-0 ${DOT[type]}`} style={{ width: size, height: size }} />;
}

export function CoverageExplorer({ view, shading }: { view: CoverageView; shading: { code: string; d: string }[] }) {
  const w = view.words;
  const hydrated = useSyncExternalStore(noop, onClient, onServer);
  const [layers, setLayers] = useState<Record<PlaceType, boolean>>({ live: true, soon: true, bids: true });
  const [group, setGroup] = useState<FeedGroup | 'all'>('all');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<HTMLDivElement>(null);
  const panelHeadingRef = useRef<HTMLHeadingElement>(null);
  const searchId = useId();
  const countId = useId();

  const spread = useMemo(() => spreadPins(view.places), [view.places]);
  const hasBidsOnly = view.places.some((p) => p.type === 'bids');
  const groups: (FeedGroup | 'all')[] = ['all', 'permit', 'civic', 'business', 'event', ...(view.totals.bids > 0 ? (['bid'] as const) : [])];

  const visible = (p: PlaceView) => layers[p.type] && (group === 'all' || p.type !== 'live' || p.groups.includes(group as FeedGroup));
  const q = query.trim().toLowerCase();
  const matches = (p: PlaceView) => !q || `${p.title} ${p.states.join(' ')}`.toLowerCase().includes(q);
  // Without JavaScript no filter can be changed, so everything shows.
  const pins = hydrated ? view.places.filter(visible) : view.places;
  const rows = hydrated ? view.places.filter((p) => visible(p) && matches(p)) : view.places;
  const sel = selected ? (view.places.find((p) => p.key === selected) ?? null) : null;

  /** A pointer tap on the map: the nearest visible pin whose centre is within 22 px of the tap, if any. */
  function onMapClick(e: React.MouseEvent<HTMLDivElement>) {
    const box = mapRef.current?.getBoundingClientRect();
    if (!box || box.width === 0) return;
    let best: string | null = null;
    let bestD = 22;
    for (const p of pins) {
      const at = spread[p.key] ?? { x: p.x, y: p.y };
      const d = Math.hypot(box.left + (at.x / W) * box.width - e.clientX, box.top + (at.y / H) * box.height - e.clientY);
      if (d <= bestD) {
        best = p.key;
        bestD = d;
      }
    }
    if (best) pick(best, 'pin');
  }

  function pick(key: string, from: 'pin' | 'list') {
    const next = selected === key && from === 'pin' ? null : key;
    setSelected(next);
    if (!next) return;
    if (from === 'list') {
      // From the list, take the reader to the panel: it now shows this place.
      requestAnimationFrame(() => {
        panelRef.current?.scrollIntoView({ block: 'nearest' });
        panelHeadingRef.current?.focus();
      });
    } else if (typeof window !== 'undefined' && window.matchMedia('(max-width: 63.99rem)').matches) {
      requestAnimationFrame(() => panelRef.current?.scrollIntoView({ block: 'nearest' }));
    }
  }

  return (
    <div>
      {hydrated ? (
        <div role="group" aria-label={w.filters} className="mb-4 flex flex-wrap items-center gap-2">
          <span className="mr-1 text-sm text-muted">{w.show}</span>
          <Chip selected={layers.live} onClick={() => setLayers((l) => ({ ...l, live: !l.live }))} className="gap-2">
            <LegendMark type="live" />
            {w.layerLive}
          </Chip>
          <Chip selected={layers.soon} onClick={() => setLayers((l) => ({ ...l, soon: !l.soon }))} className="gap-2">
            <LegendMark type="soon" />
            {w.layerSoon}
          </Chip>
          {hasBidsOnly ? (
            <Chip selected={layers.bids} onClick={() => setLayers((l) => ({ ...l, bids: !l.bids }))} className="gap-2">
              <LegendMark type="bids" />
              {w.legendBids}
            </Chip>
          ) : null}
          <span aria-hidden="true" className="mx-1 hidden h-7 w-px bg-line sm:inline-block" />
          <span className="mr-1 basis-full text-sm text-muted sm:basis-auto">{w.records}</span>
          {groups.map((g) => (
            <Chip key={g} selected={group === g} onClick={() => setGroup(g)}>
              {w.groups[g]}
            </Chip>
          ))}
        </div>
      ) : null}

      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <figure className="m-0 rounded-card border border-line bg-surface p-2 sm:p-3">
          {/* A tap or click anywhere on the map goes to the nearest pin within 22 px (onMapClick), so pins that sit close together on a
              phone each keep their own share of the map instead of the top one taking every tap. The pin buttons stay focusable for the
              keyboard and screen readers; the list below is the full equivalent. */}
          <div ref={mapRef} className="relative w-full" style={{ aspectRatio: `${W} / ${H}` }} onClick={hydrated ? onMapClick : undefined}>
            {/* The picture: every state from one cached file, the states with a live place shaded on top. */}
            <div
              role="img"
              aria-label={w.mapLabel}
              className="absolute inset-0"
              style={{ backgroundImage: 'url(/coverage/us-states.svg)', backgroundSize: '100% 100%', backgroundRepeat: 'no-repeat' }}
            />
            <svg viewBox={`0 0 ${W} ${H}`} className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true" focusable="false">
              {shading.map((s) => (
                <path key={s.code} d={s.d} className="fill-sage-deep stroke-surface" strokeWidth={1.1} strokeLinejoin="round" />
              ))}
            </svg>
            {/* The pins: real links (no JavaScript) or buttons, in the list's order; a smaller dot stacks above a bigger one. */}
            {pins.map((p) => {
              const at = spread[p.key] ?? { x: p.x, y: p.y };
              const size = pinSize(p);
              const style: CSSProperties = { left: `${(at.x / W) * 100}%`, top: `${(at.y / H) * 100}%`, zIndex: 40 - size };
              const dot = <span aria-hidden="true" className={`block ${DOT[p.type]} ${sel?.key === p.key ? 'ring-[3px] ring-ink ring-offset-1' : ''}`} style={{ width: size, height: size }} />;
              const cls = `absolute flex h-11 w-11 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full focus-visible:!z-50 hover:!z-50 ${hydrated ? 'pointer-events-none' : ''}`;
              return hydrated ? (
                <button
                  key={p.key}
                  type="button"
                  className={cls}
                  style={style}
                  aria-label={p.pinLabel}
                  aria-pressed={sel?.key === p.key}
                  aria-controls="coverage-panel"
                  onClick={(e) => {
                    e.stopPropagation();
                    pick(p.key, 'pin');
                  }}
                  data-place={p.key}
                >
                  {dot}
                </button>
              ) : (
                <a key={p.key} href={`#${p.key}`} className={cls} style={style} aria-label={p.pinLabel} data-place={p.key}>
                  {dot}
                </a>
              );
            })}
          </div>
          <figcaption className="flex flex-wrap gap-x-5 gap-y-1 px-1 pt-3 text-sm text-muted">
            <span className="inline-flex items-center gap-2">
              <LegendMark type="live" />
              {w.legendLive}
            </span>
            <span className="inline-flex items-center gap-2">
              <LegendMark type="soon" />
              {w.legendSoon}
            </span>
            {hasBidsOnly ? (
              <span className="inline-flex items-center gap-2">
                <LegendMark type="bids" />
                {w.legendBids}
              </span>
            ) : null}
            <span className="inline-flex items-center gap-2">
              <span aria-hidden="true" className="inline-block h-3.5 w-5 rounded-[3px] bg-sage-deep" />
              {w.legendState}
            </span>
          </figcaption>
        </figure>

        <div ref={panelRef} id="coverage-panel" className="rounded-card border border-line bg-surface p-5 lg:sticky lg:top-20">
          {/* One short announcement per pick (the place and its status), not a re-read of the whole panel. */}
          <p className="sr-only" aria-live="polite" aria-atomic="true">
            {sel ? `${sel.title}: ${sel.status}` : ''}
          </p>
          {sel ? <PlacePanel p={sel} view={view} headingRef={panelHeadingRef} onClose={() => setSelected(null)} /> : <DefaultPanel view={view} />}
        </div>
      </div>

      <section aria-labelledby="coverage-list-h" className="mt-12">
        <div className="mb-4 flex flex-wrap items-end justify-between gap-4">
          <div>
            <h2 id="coverage-list-h" className="text-3xl text-ink md:text-4xl">
              {w.listH}
            </h2>
            <p id={countId} aria-live="polite" className="mt-1 text-muted">
              {rows.length === 1 ? w.countOne : w.countMany.replace('{n}', String(rows.length))}
            </p>
          </div>
          {hydrated ? (
            <div className="flex w-full flex-col gap-1 sm:w-80">
              <label htmlFor={searchId} className="text-sm text-muted">
                {w.search}
              </label>
              <input
                id={searchId}
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={w.searchPh}
                aria-describedby={countId}
                autoComplete="off"
                className="min-h-11 w-full rounded-control border border-line-strong bg-surface px-3 text-base text-ink"
              />
            </div>
          ) : null}
        </div>
        <PlaceTable rows={rows} view={view} hydrated={hydrated} onPick={(k) => pick(k, 'list')} />
      </section>
    </div>
  );
}

function DefaultPanel({ view }: { view: CoverageView }) {
  const w = view.words;
  return (
    <div>
      <h2 className="text-2xl text-ink">{w.pick}</h2>
      <p className="mt-2 text-muted">{w.pickBody}</p>
      <h3 className="mt-5 text-sm text-muted">{w.everywhere}</h3>
      <ul className="mt-1 list-disc pl-5">
        <li>{w.nws}</li>
        <li>{w.spc}</li>
      </ul>
      <Link href={w.checkHref} className={buttonClasses({ variant: 'primary', full: true, className: 'mt-5' })}>
        {w.ctaCheck}
      </Link>
    </div>
  );
}

function PlacePanel({ p, view, headingRef, onClose }: { p: PlaceView; view: CoverageView; headingRef: React.RefObject<HTMLHeadingElement | null>; onClose: () => void }) {
  const w = view.words;
  return (
    <div>
      <h2 ref={headingRef} tabIndex={-1} className="text-3xl text-ink">
        {p.title}
      </h2>
      <p className="mt-2">
        <StatusPill type={p.type}>{p.status}</StatusPill>
      </p>
      {p.body ? <p className="mt-3 text-muted">{p.body}</p> : null}
      {p.reads.length ? (
        <>
          <h3 className="mt-5 text-sm text-muted">{w.readsH}</h3>
          <ReadsList p={p} view={view} />
        </>
      ) : null}
      {p.type === 'live' ? (
        <>
          <h3 className="mt-5 text-sm text-muted">{w.tradesH}</h3>
          <p className="mt-1">{p.liveTrades.length ? p.liveTrades.join(', ') : w.tradesNone}</p>
          {p.limitedLine ? <p className="mt-1 text-sm text-muted">{p.limitedLine}</p> : null}
          <p className="mt-3 text-sm text-muted">{w.plus}</p>
        </>
      ) : null}
      <Link href={p.checkHref} className={buttonClasses({ variant: 'primary', full: true, className: 'mt-5' })}>
        {p.checkLabel}
      </Link>
      {p.cityHref && p.cityLabel ? (
        <p className="mt-3">
          <Link href={p.cityHref} hrefLang={view.lang === 'es' ? 'en' : undefined} className="inline-flex min-h-11 items-center underline">
            {p.cityLabel}
          </Link>
        </p>
      ) : null}
      <button type="button" onClick={onClose} className={buttonClasses({ variant: 'ghost', size: 'md', className: 'mt-1 -ml-5 underline' })}>
        {w.close}
      </button>
    </div>
  );
}

/** The panel's list: each kind, then each area with its public source link (a 44 px target). */
export function ReadsList({ p, view }: { p: PlaceView; view: CoverageView }) {
  const w = view.words;
  return (
    <ul className="mt-1 flex flex-col gap-2">
      {p.reads.map((r) => (
        <li key={r.kind}>
          <span className="font-medium">{r.label}</span>
          <ul className="flex flex-col">
            {r.areas.map((a, i) => (
              <li key={`${a.area}-${i}`} className="flex min-h-11 flex-wrap items-center gap-x-2">
                {a.area ? <span>{a.area}</span> : null}
                {a.href ? (
                  <a href={a.href} target="_blank" rel="noopener" className="inline-flex min-h-11 items-center underline">
                    {w.source}
                  </a>
                ) : null}
                {a.behind ? <span className="text-sm text-warn-ink">({w.behind})</span> : null}
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}

/** The list's words: "Building permits (Atlanta, Cobb County, DeKalb County); Code violations (DeKalb County)". */
export function readsText(p: PlaceView): string {
  if (!p.reads.length) return p.readsLine;
  return p.reads
    .map((r) => {
      const areas = r.areas.map((a) => a.area).filter(Boolean);
      return areas.length ? `${r.label} (${areas.join(', ')})` : r.label;
    })
    .join('; ');
}

function PlaceTable({ rows, view, hydrated, onPick }: { rows: PlaceView[]; view: CoverageView; hydrated: boolean; onPick: (key: string) => void }) {
  const w = view.words;
  const td = 'block px-4 py-1 sm:table-cell sm:py-3 sm:align-top max-sm:before:mr-2 max-sm:before:text-sm max-sm:before:text-muted max-sm:before:content-[attr(data-l)]';
  return (
    <div className="overflow-hidden rounded-card border border-line bg-surface">
      <table role="table" className="w-full border-collapse text-left text-[0.9375rem] max-sm:block">
        <thead role="rowgroup" className="max-sm:sr-only">
          <tr role="row" className="border-b border-line text-sm text-muted">
            <th scope="col" role="columnheader" className="px-4 py-3 font-medium">{w.colPlace}</th>
            <th scope="col" role="columnheader" className="px-4 py-3 font-medium">{w.colStatus}</th>
            <th scope="col" role="columnheader" className="px-4 py-3 font-medium">{w.colReads}</th>
            <th scope="col" role="columnheader" className="px-4 py-3 font-medium">{w.colTrades}</th>
            <th scope="col" role="columnheader" className="px-4 py-3 font-medium">{w.colCheck}</th>
          </tr>
        </thead>
        <tbody role="rowgroup" className="max-sm:block">
          {rows.length === 0 ? (
            <tr role="row">
              <td role="cell" colSpan={5} className="px-4 py-6 text-muted">
                {w.empty}
              </td>
            </tr>
          ) : (
            rows.map((p) => (
              <tr key={p.key} id={p.key} role="row" className="block scroll-mt-24 border-b border-line py-2 last:border-b-0 sm:table-row sm:py-0">
                <th scope="row" role="rowheader" className="block px-4 py-1 text-left font-semibold sm:table-cell sm:py-3 sm:align-top">
                  {hydrated ? (
                    <button
                      type="button"
                      onClick={() => onPick(p.key)}
                      aria-label={w.showOnMap.replace('{place}', p.title)}
                      className="-mx-1 inline-flex min-h-11 items-center rounded px-1 text-left underline decoration-line-strong underline-offset-4 hover:decoration-ink"
                    >
                      {p.title}
                    </button>
                  ) : (
                    <span className="inline-flex min-h-11 items-center">{p.title}</span>
                  )}
                </th>
                <td role="cell" data-l={`${w.colStatus}:`} className={td}>
                  <StatusPill type={p.type}>{p.status}</StatusPill>
                </td>
                <td role="cell" data-l={`${w.colReads}:`} className={td}>
                  {readsText(p)}
                  {p.reads.some((r) => r.areas.some((a) => a.behind)) ? <span className="block text-sm text-warn-ink">({w.behind})</span> : null}
                </td>
                <td role="cell" data-l={`${w.colTrades}:`} className={td}>
                  {p.type === 'live' && p.liveTrades.length ? p.liveTrades.join(', ') : w.none}
                  {p.limitedLine ? <span className="block text-sm text-muted">{p.limitedLine}</span> : null}
                </td>
                <td role="cell" data-l="" className={`${td} max-sm:before:hidden`}>
                  <Link href={p.checkHref} className="inline-flex min-h-11 items-center font-medium underline">
                    {p.checkLabel}
                  </Link>
                  {p.cityHref && p.cityLabel ? (
                    <Link href={p.cityHref} hrefLang={view.lang === 'es' ? 'en' : undefined} className="flex min-h-11 items-center underline">
                      {p.cityLabel}
                    </Link>
                  ) : null}
                </td>
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}
