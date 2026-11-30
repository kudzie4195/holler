import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Notice } from '@/components/notice';
import { CATEGORIES } from '@/lib/signals/categories';
import { bidsEnabled } from '@/lib/signals/bid-sources';
import { DEFAULT_BID_INBOX_ADDRESS, bidInboxAddress } from '@/lib/signals/bid-inbox/flag';
import { inboxGate, inboxServiceDeps } from '@/lib/signals/bid-inbox/owner';
import { loadInbox, type DraftView, type SetAsideView, type UnreadView } from '@/lib/signals/bid-inbox/service';
import { OwnerBidsNav } from '../owner-nav';
import { QuickAddForm } from '../quick-add-form';
import { DismissForm } from './dismiss-form';

export const metadata: Metadata = {
  title: 'Bid inbox',
  robots: { index: false, follow: false },
};

const when = (iso: string) => `${iso.slice(0, 16).replace('T', ' ')} UTC`;

/**
 * Round 37: the bid inbox. Alert e-mails from local governments arrive at one address and become draft bids here. Owner only, checked on
 * the server here and again in every action; anyone else (and everyone while HOLLER_BID_INBOX_ENABLED or HOLLER_MANUAL_BIDS_ENABLED is
 * off) gets 404. Every word from an e-mail is rendered as plain text (React escapes it); nothing is published until the owner presses
 * Publish after the same preview quick add shows.
 */
export default async function OwnerBidInboxPage() {
  const gate = await inboxGate();
  if (!gate.ok) notFound();
  const trades = CATEGORIES.map((c) => ({ id: c.id, label: c.label }));
  const loaded = await loadInbox(inboxServiceDeps());
  const address = bidInboxAddress() ?? DEFAULT_BID_INBOX_ADDRESS;
  return (
    <div>
      <h1 className="font-display text-3xl font-semibold text-ink">Bid inbox</h1>
      <p className="mt-2 text-muted">
        Alert e-mails from the governments you signed up with, sent to <span className="font-mono">{address}</span>. Each bid found in one is a draft
        here. Nothing is published until you press Publish, after the same preview Quick add shows.
      </p>
      <OwnerBidsNav current="inbox" />
      {!bidsEnabled() ? (
        <div className="mt-6">
          <Notice tone="warn" role="status">
            HOLLER_BIDS_ENABLED is off, so no bid reaches a member and publishing is refused. Turn it on first.
          </Notice>
        </div>
      ) : null}
      {!loaded.ok ? (
        <div className="mt-6">
          <Notice tone="danger" role="alert">
            {loaded.error}
          </Notice>
        </div>
      ) : (
        <>
          <section className="mt-8" aria-labelledby="inbox-counts">
            <h2 id="inbox-counts" className="font-display text-xl font-semibold text-ink">
              Counts
            </h2>
            <dl className="mt-2 grid grid-cols-2 gap-x-6 gap-y-1 text-sm sm:grid-cols-4" data-testid="inbox-counts">
              {(
                [
                  ['Ready (parsed)', loaded.view.counts.byStatus.parsed],
                  ['Need a check (partial)', loaded.view.counts.byStatus.partial],
                  ['Unreadable (unparsed)', loaded.view.counts.byStatus.unparsed],
                  ['Refused by the database', loaded.view.counts.byStatus.rejected_by_db],
                  ['Duplicates', loaded.view.counts.byStatus.duplicate],
                  ['Rejected', loaded.view.counts.byStatus.rejected],
                  ['Info (award, cancellation, results)', loaded.view.counts.byStatus.info],
                  ['No known government', loaded.view.counts.unmatched],
                  ['Published', loaded.view.counts.published],
                  ['Dismissed', loaded.view.counts.dismissed],
                ] as const
              ).map(([label, n]) => (
                <div key={label} className="flex justify-between gap-3 border-b border-line py-1">
                  <dt className="text-muted">{label}</dt>
                  <dd className="font-semibold text-ink">{n}</dd>
                </div>
              ))}
            </dl>
          </section>
          <section className="mt-10" aria-labelledby="inbox-drafts">
            <h2 id="inbox-drafts" className="font-display text-xl font-semibold text-ink">
              Drafts, newest first
            </h2>
            {loaded.view.drafts.length === 0 ? (
              <p className="mt-3 text-sm text-muted">No drafts waiting.</p>
            ) : (
              <ul className="mt-3 flex flex-col divide-y divide-line rounded-card border border-line bg-surface">
                {loaded.view.drafts.map((d) => (
                  <DraftItem key={d.id} d={d} trades={trades} />
                ))}
              </ul>
            )}
          </section>
          <section className="mt-10" aria-labelledby="inbox-aside">
            <h2 id="inbox-aside" className="font-display text-xl font-semibold text-ink">
              Rejected and info items
            </h2>
            <p className="mt-1 text-sm text-muted">
              Not drafts. A rule refused them (the reason is written on each), or they read as an award, a cancellation or results. If one is a real open bid, add it on the Quick add page.
            </p>
            {loaded.view.setAside.length === 0 ? (
              <p className="mt-3 text-sm text-muted">None.</p>
            ) : (
              <ul className="mt-3 flex flex-col divide-y divide-line rounded-card border border-line bg-surface">
                {loaded.view.setAside.map((u) => (
                  <SetAsideItem key={u.id} u={u} />
                ))}
              </ul>
            )}
          </section>
          <section className="mt-10" aria-labelledby="inbox-unread">
            <h2 id="inbox-unread" className="font-display text-xl font-semibold text-ink">
              E-mails that could not be read
            </h2>
            <p className="mt-1 text-sm text-muted">The parsers found no bid link or closing date. The stored text is all there is; add the bid on the Quick add page if it is one.</p>
            {loaded.view.unread.length === 0 ? (
              <p className="mt-3 text-sm text-muted">None.</p>
            ) : (
              <ul className="mt-3 flex flex-col divide-y divide-line rounded-card border border-line bg-surface">
                {loaded.view.unread.map((u) => (
                  <UnreadItem key={u.id} u={u} />
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}

function DraftItem({ d, trades }: { d: DraftView; trades: Array<{ id: string; label: string }> }) {
  const label = d.fields.title || '(no title read)';
  return (
    <li className="px-4 py-3 text-sm" data-testid="inbox-draft">
      <details>
        <summary className="cursor-pointer">
          <span className="font-semibold text-ink">{label}</span>
          <span className="text-muted">
            {' '}
            | {d.government ?? 'No known government'}
            {d.matchStatus === 'ambiguous' ? ' (check which one)' : ''} | {d.fields.dueDate ? `due ${d.fields.dueDate}` : 'no due date read'} | {d.status === 'parsed' ? 'ready' : 'needs check'} | {when(d.receivedAt)}
          </span>
        </summary>
        <p className="mt-2 text-muted">
          From {d.fromDomain ?? 'unknown sender'}, subject: {d.subject ?? '(none)'}. Read by the {d.family ?? 'generic'} parser.
        </p>
        <p className="mt-1 text-muted" data-testid="draft-auth">
          Sender check (SPF, DKIM, DMARC): {d.auth === 'pass' ? 'passed' : d.auth === 'fail' ? 'FAILED' : 'not available'}.
        </p>
        {d.note ? (
          <p className="mt-1 font-medium text-warn-ink" data-testid="draft-note">
            {d.status === 'partial' ? 'Needs check: ' : ''}
            {d.note}
          </p>
        ) : null}
        <p className="mt-2 text-ink">Edit anything below, press Preview (nothing is saved), then Publish.</p>
        <QuickAddForm trades={trades} inboxId={d.id} initial={d.fields} />
      </details>
      <div className="mt-3">
        <DismissForm id={d.id} title={label} />
      </div>
    </li>
  );
}

function SetAsideItem({ u }: { u: SetAsideView }) {
  return (
    <li className="px-4 py-3 text-sm" data-testid="inbox-aside">
      <details>
        <summary className="cursor-pointer">
          <span className="font-semibold text-ink">{u.title || u.subject || '(no title)'}</span>
          <span className="text-muted">
            {' '}
            | {u.kind === 'info' ? 'info' : 'rejected'} | {u.government ?? 'No known government'} | {u.fromDomain ?? 'unknown sender'} | {when(u.receivedAt)}
          </span>
        </summary>
        <p className="mt-2 font-medium text-warn-ink" data-testid="aside-reason">
          {u.note ?? 'No reason stored.'}
        </p>
        {u.url ? <p className="mt-1 break-all text-muted">Link read: {u.url}</p> : null}
        <pre className="mt-2 max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-control border border-line bg-sand p-3 font-mono text-xs text-ink">{u.text ?? '(the text is kept on the first item of its e-mail)'}</pre>
      </details>
      <div className="mt-3">
        <DismissForm id={u.id} title={u.title || u.subject || 'item'} />
      </div>
    </li>
  );
}

function UnreadItem({ u }: { u: UnreadView }) {
  return (
    <li className="px-4 py-3 text-sm" data-testid="inbox-unread">
      <details>
        <summary className="cursor-pointer">
          <span className="font-semibold text-ink">{u.subject || '(no subject)'}</span>
          <span className="text-muted">
            {' '}
            | {u.government ?? 'No known government'} | {u.fromDomain ?? 'unknown sender'} | {when(u.receivedAt)}
          </span>
        </summary>
        {u.note ? <p className="mt-2 text-muted">{u.note}</p> : null}
        <pre className="mt-2 max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-control border border-line bg-sand p-3 font-mono text-xs text-ink">{u.text ?? '(no text stored)'}</pre>
      </details>
      <div className="mt-3">
        <DismissForm id={u.id} title={u.subject || 'unreadable e-mail'} />
      </div>
    </li>
  );
}
