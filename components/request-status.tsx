import { Button, ButtonLink } from './button';
import { StatusBadge } from './badge';
import { BODY_TEXT, PAGE_BOX } from './grid';
import { PageHeader } from './page-header';
import { t, type Lang } from '@/lib/i18n';
import type { StatusView } from '@/lib/requests/status';
import { tradeLabelIn } from '@/lib/requests/service';

/**
 * Round 47 (HOLLER_REQUESTS_V2): the body of the resident's private status page (app/request/status/page.tsx). Server component, no
 * script: Close and Remove are plain form posts to /request/close, which answers with its own page. Works at phone width.
 */
export function RequestStatusBody({ view }: { view: StatusView }) {
  const L: Lang = view.lang;
  const place = view.city && view.state ? `${view.city}, ${view.state}` : (view.city ?? `ZIP ${view.zip}`);
  const trade = tradeLabelIn(L, view.trade);
  const n = view.replies.length;
  const home = L === 'es' ? '/es/request' : '/request';
  const action = L === 'es' ? '/request/close?lang=es' : '/request/close';
  const stateLabel = view.status === 'pending' ? t(L, 'req.status.pending') : view.status === 'open' ? t(L, 'req.status.open') : t(L, 'req.status.closed');
  const days =
    view.status === 'open' && view.daysLeft !== null
      ? view.daysLeft === 0
        ? t(L, 'req.status.last_day')
        : view.daysLeft === 1
          ? t(L, 'req.status.days_one')
          : t(L, 'req.status.days_many', { n: view.daysLeft })
      : null;
  const seen =
    view.status === 'open' && view.matched !== null
      ? view.matched === 0
        ? t(L, view.routed ? 'req.status.seen_none_routing' : 'req.status.seen_none')
        : view.matched === 1
          ? t(L, 'req.status.seen_some_one')
          : // The same bands as the form's count line (lib/requests/precount.ts countBand): never an exact number above 1.
            t(L, view.matched <= 5 ? 'req.status.seen_some_few' : 'req.status.seen_some_many')
      : null;

  return (
    <main id="main" className={`w-full flex-1 ${BODY_TEXT}`}>
      <PageHeader width="narrow" size="sm" eyebrow={t(L, 'req.status.eyebrow')} title={t(L, 'req.status.h1', { trade, place })} />
      <div className={`${PAGE_BOX} pb-20 pt-8`}>
        <div className="flex max-w-2xl flex-col gap-8 text-ink">
          <section aria-labelledby="status-state">
            <h2 id="status-state" className="h-plain text-xl">
              {t(L, 'req.status.state')}
            </h2>
            <p className="mt-2 flex flex-wrap items-center gap-3">
              <StatusBadge tone={view.status === 'open' ? 'success' : view.status === 'pending' ? 'warn' : 'neutral'}>{stateLabel}</StatusBadge>
              {days ? <span className="font-mono text-sm tabular-nums text-muted">{days}</span> : null}
            </p>
            {view.status === 'pending' ? <p className="mt-2 text-muted">{t(L, 'req.status.pending_note')}</p> : null}
            {view.status === 'closed' ? <p className="mt-2 text-muted">{t(L, 'req.status.closed_note')}</p> : null}
            {seen ? <p className="mt-2">{seen}</p> : null}
          </section>

          {view.summary ? (
            <section aria-labelledby="status-desc">
              <h2 id="status-desc" className="h-plain text-xl">
                {t(L, 'req.status.desc')}
              </h2>
              <blockquote className="mt-2 whitespace-pre-line break-words rounded-card border border-line bg-surface p-4">{view.summary}</blockquote>
            </section>
          ) : null}

          <section aria-labelledby="status-replies">
            <h2 id="status-replies" className="h-plain text-xl">
              {t(L, 'req.status.replies')}
            </h2>
            <p className="mt-2">{n === 0 ? t(L, 'req.status.replies_none') : n === 1 ? t(L, 'req.status.replies_one') : t(L, 'req.status.replies_many', { n })}</p>
            {n > 0 ? (
              <ul className="mt-3 flex flex-col divide-y divide-line rounded-card border border-line bg-surface">
                {view.replies.map((r, i) => (
                  <li key={i} className="break-words px-4 py-3">
                    {r.place ? t(L, 'req.status.reply_from_place', { name: r.name, place: r.place }) : t(L, 'req.status.reply_from', { name: r.name })}
                  </li>
                ))}
              </ul>
            ) : null}
            <p className="mt-3 text-sm text-muted">{t(L, 'req.status.replies_where')}</p>
          </section>

          {view.closeToken && view.removeToken ? (
            <section aria-labelledby="status-close" className="rounded-card border border-line bg-surface p-5">
              <h2 id="status-close" className="h-plain text-xl">
                {t(L, 'req.status.close_h')}
              </h2>
              <p className="mt-2">{t(L, 'req.status.close_p')}</p>
              <form method="post" action={action} className="mt-3">
                <input type="hidden" name="token" value={view.closeToken} />
                <Button type="submit" variant="primary" className="w-full sm:w-auto">
                  {t(L, 'req.status.close_b')}
                </Button>
              </form>
              <p className="mt-5 text-sm text-muted">{t(L, 'req.status.remove_p')}</p>
              <form method="post" action={action} className="mt-2">
                <input type="hidden" name="token" value={view.removeToken} />
                <Button type="submit" variant="secondary" size="sm" className="w-full sm:w-auto">
                  {t(L, 'req.status.remove_b')}
                </Button>
              </form>
            </section>
          ) : (
            <div>
              <ButtonLink href={home} variant="secondary">
                {t(L, 'req.status.new')}
              </ButtonLink>
            </div>
          )}
          <p className="text-sm text-muted">{t(L, 'req.status.check')}</p>
        </div>
      </div>
    </main>
  );
}
