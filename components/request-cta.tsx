import type { ReactNode } from 'react';
import { ButtonLink } from './button';
import { PAGE_BOX } from './grid';
import { t, type Lang } from '@/lib/i18n';

/**
 * Round 47 (HOLLER_REQUESTS_V2): "Need this done? Ask local businesses" on trade, city and home pages. Links to /request (or
 * /es/request) with the trade and the ZIP in the query string; the form reads them in the browser. The pages render it only while the
 * switch is on, so with it off their markup is unchanged. Server component, no script.
 */
export function requestHref(lang: Lang, q: { trade?: string | null; zip?: string | null }): string {
  const p = new URLSearchParams();
  if (q.trade) p.set('trade', q.trade);
  if (q.zip && /^\d{5}$/.test(q.zip)) p.set('zip', q.zip);
  const qs = p.toString();
  return `${lang === 'es' ? '/es/request' : '/request'}${qs ? `?${qs}` : ''}`;
}

export function RequestCta({
  lang = 'en',
  trade = null,
  tradeLabel = null,
  zip = null,
  boxed = false,
}: {
  lang?: Lang;
  /** A request trade id (lib/requests/trades.ts), or null for no trade. */
  trade?: string | null;
  tradeLabel?: string | null;
  zip?: string | null;
  /** Home pages: its own full-width band with the page gutter. */
  boxed?: boolean;
}) {
  const title = trade && tradeLabel ? t(lang, 'req.cta.title_trade', { trade: tradeLabel.toLowerCase() }) : t(lang, 'req.cta.title');
  const inner = (
    <section aria-labelledby="request-cta-title" className="rounded-card border border-line bg-surface p-5 text-ink md:p-7">
      <h2 id="request-cta-title" className="h-plain text-2xl md:text-3xl">
        {title}
      </h2>
      <p className="mt-2 max-w-2xl text-muted">{t(lang, 'req.cta.body')}</p>
      <div className="mt-4">
        <ButtonLink href={requestHref(lang, { trade, zip })} variant="primary">
          {t(lang, 'req.cta.button')}
        </ButtonLink>
      </div>
    </section>
  );
  return boxed ? <div className={`${PAGE_BOX} py-12`}>{inner}</div> : inner;
}

/**
 * Puts `extra` right before `node` in the SAME child slot, or returns `node` itself when there is none. Used so a page with the switch off
 * has exactly the tree it had (no extra null child, which would shift React's useId values of every later sibling).
 */
export function withBefore(extra: ReactNode | null, node: ReactNode): ReactNode {
  return extra ? (
    <>
      {extra}
      {node}
    </>
  ) : (
    node
  );
}
