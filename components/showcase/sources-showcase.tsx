import { Ledger } from '@/components/page-header';
import type { ShowcaseStatus } from '@/lib/showcase/model';
import type { MarketView } from '@/lib/showcase/view';

/**
 * Round 49: "What Holler reads here" (behind HOLLER_SOURCES_SHOWCASE). Server components, no JavaScript: plain lists with the status in
 * words (never colour alone) and each source's own public link. The full block sits on /coverage under each launch market; the compact one
 * on the city pages and the /check answer of those markets. Every word comes from lib/showcase/view.ts.
 */

const BADGE: Record<ShowcaseStatus, string> = {
  reading: 'border-ink text-ink',
  testing: 'border-line-strong text-ink',
  paused: 'border-line-strong text-muted',
  next: 'border-dashed border-line-strong text-muted',
};

function Badge({ status, label }: { status: ShowcaseStatus; label: string }) {
  return (
    <span data-status={status} className={`inline-flex shrink-0 items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold ${BADGE[status]}`}>
      {label}
    </span>
  );
}

function Rows({ rows, sourceWord }: { rows: MarketView['groups'][number]['rows']; sourceWord: string }) {
  return (
    <Ledger className="mt-3">
      {rows.map((r) => (
        <li key={r.id} data-source={r.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-3">
          <span className="min-w-0">
            <span className="font-medium text-ink">{r.name}</span>
            {r.href ? (
              <>
                {' '}
                <a href={r.href} target="_blank" rel="noopener" className="text-sm text-muted underline underline-offset-2">
                  {sourceWord}
                </a>
              </>
            ) : null}
            {r.records ? <span className="block text-sm text-muted">{r.records}</span> : null}
          </span>
          <span className="flex items-baseline gap-2">
            <Badge status={r.status} label={r.statusLabel} />
            {r.late ? <span className="text-xs text-muted">{r.late}</span> : null}
          </span>
        </li>
      ))}
    </Ledger>
  );
}

function Legend({ view }: { view: MarketView }) {
  return (
    <dl className="mt-4 grid gap-2 text-sm sm:grid-cols-2">
      {view.legend.map((l) => (
        <div key={l.status} className="flex items-baseline gap-2">
          <dt>
            <Badge status={l.status} label={l.label} />
          </dt>
          <dd className="text-muted">{l.meaning}</dd>
        </div>
      ))}
    </dl>
  );
}

function Attributions({ view }: { view: MarketView }) {
  return view.attributions.length ? (
    <div className="mt-4 text-sm text-muted">
      {view.attributions.map((a) => (
        <p key={a}>{a}</p>
      ))}
    </div>
  ) : null;
}

/** The full block for one market (/coverage). */
export function MarketSources({ view, asOf }: { view: MarketView; asOf?: string | null }) {
  return (
    <section id={view.anchor} aria-labelledby={`${view.anchor}-h`} className="scroll-mt-24">
      <h2 id={`${view.anchor}-h`} className="text-3xl text-ink md:text-4xl">
        {view.heading}
      </h2>
      <p className="mt-2 max-w-3xl text-muted">{view.lead}</p>
      {asOf ? <p className="mt-1 text-sm text-muted">{asOf}</p> : null}
      {view.empty ? (
        <p className="mt-4 text-ink">{view.empty}</p>
      ) : (
        <>
          <Legend view={view} />
          <div className="mt-6 flex flex-col gap-8">
            {view.groups.map((g) => (
              <div key={g.group} data-group={g.group}>
                <h3 className="text-xl font-semibold text-ink">{g.title}</h3>
                {g.trades ? <p className="mt-1 text-sm text-muted">{g.trades}</p> : null}
                <Rows rows={g.rows} sourceWord={view.sourceWord} />
              </div>
            ))}
          </div>
        </>
      )}
      <Attributions view={view} />
    </section>
  );
}

/** The compact block (city pages, /check): kinds and sources with their status, no trades. */
export function MarketSourcesCompact({ view, more, headingId }: { view: MarketView; more?: { href: string; label: string } | null; headingId: string }) {
  return (
    <section aria-labelledby={headingId} data-showcase={view.market}>
      <h2 id={headingId} className="text-3xl text-ink md:text-4xl">
        {view.headingShort}
      </h2>
      {view.empty ? (
        <p className="mt-2 text-ink">{view.empty}</p>
      ) : (
        <>
          <p className="mt-2 text-muted">{view.leadCompact}</p>
          <div className="mt-4 flex flex-col gap-5">
            {view.groups.map((g) => (
              <div key={g.group} data-group={g.group}>
                <h3 className="font-semibold text-ink">{g.title}</h3>
                <Rows rows={g.rows} sourceWord={view.sourceWord} />
              </div>
            ))}
          </div>
          <Legend view={view} />
        </>
      )}
      <Attributions view={view} />
      {more ? (
        <p className="mt-4">
          <a href={more.href} className="font-medium text-ink underline underline-offset-2">
            {more.label}
          </a>
        </p>
      ) : null}
    </section>
  );
}
