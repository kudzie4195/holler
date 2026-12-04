import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { createAdminClient } from '@/lib/supabase/admin';
import { requestOwnerGate } from '@/lib/requests/owner-gate';
import { listQueue, type QueueItem } from '@/lib/requests/owner';
import { loadSuggestions, type Suggestion } from '@/lib/requests/suggest';
import { MAX_INVITES_PER_DAY, MAX_INVITES_PER_REQUEST, SUGGEST_DAYS, SUGGEST_RADIUS_MI } from '@/lib/requests/constants';
import { requestInvitesEnabled } from '@/lib/requests/v2-switch';
import { HandledForm, InviteForm, NoMatchForm } from './forms';

export const metadata: Metadata = {
  title: 'Request queue',
  robots: { index: false, follow: false },
};

const DAY = 86_400_000;

function age(iso: string | null, now: number): string {
  if (!iso) return 'unknown age';
  const d = Math.floor((now - Date.parse(iso)) / DAY);
  if (!Number.isFinite(d) || d <= 0) return 'today';
  return d === 1 ? '1 day ago' : `${d} days ago`;
}
function placeOf(q: Pick<QueueItem, 'city' | 'state' | 'zip'>): string {
  return `${[q.city, q.state].filter(Boolean).join(', ') || 'Unknown city'} (ZIP ${q.zip})`;
}

/**
 * Round 47 (HOLLER_REQUEST_ROUTING): resident requests that went live and matched no member. Owner only: the proxy and this page both
 * check HOLLER_OWNER_USER_ID. Shows the trade, the place, the filtered description (never the raw text, never the resident's email) and
 * its age, plus businesses from Holler's own permit records nearby to consider inviting. English only (no member sees this page).
 */
export default async function OwnerRequestsPage() {
  const gate = await requestOwnerGate();
  if (!gate.ok) notFound();
  const db = createAdminClient();
  const now = new Date();
  const queue = await listQueue(db, now);
  const invitesOn = requestInvitesEnabled();
  const suggestions = new Map<string, Suggestion[]>();
  if (queue) {
    const open = queue.waiting.filter((q) => q.open).slice(0, 15);
    const found = await Promise.all(open.map((q) => loadSuggestions(db, { lat: q.lat, lon: q.lon }, q.trade, now)));
    open.forEach((q, i) => suggestions.set(q.id, found[i]));
  }
  return (
    <div>
      <h1 className="font-display text-3xl font-semibold text-ink">Requests no business got</h1>
      <p className="mt-2 max-w-3xl text-muted">
        These went live and matched no member. Mark one handled with a note, close it as no match (the resident gets an honest email), or
        {invitesOn ? ` invite a business by email (at most ${MAX_INVITES_PER_REQUEST} per request, ${MAX_INVITES_PER_DAY} a day).` : ' turn on HOLLER_REQUEST_INVITES to invite a business by email.'}
      </p>
      {!queue ? (
        <p role="alert" className="mt-6 text-danger">
          The queue could not be read. Has migration 0047 been run?
        </p>
      ) : queue.waiting.length === 0 ? (
        <p className="mt-6 rounded-card border border-line bg-surface p-5 text-ink">Nothing is waiting. Every confirmed request reached at least one member.</p>
      ) : (
        <ul className="mt-6 flex flex-col gap-6">
          {queue.waiting.map((q) => (
            <li key={q.id} className="rounded-card border border-line bg-surface p-5">
              <h2 className="text-xl font-semibold text-ink">
                {q.tradeLabel} in {placeOf(q)}
              </h2>
              <p className="mt-1 text-sm text-muted">
                Confirmed {age(q.confirmedAt, now.getTime())}. {q.open ? 'Open.' : 'No longer open (closed or past 14 days).'} Invites sent: {q.invites}
                {q.inviteReplies > 0 ? `, ${q.inviteReplies} replied` : ''}.
              </p>
              <blockquote className="mt-3 whitespace-pre-line break-words rounded-card border border-line bg-background p-3 text-ink">
                {q.summary ?? '(no description, or it was deleted when the request ended)'}
              </blockquote>
              {q.open ? (
                <section className="mt-4" aria-label="Suggested businesses">
                  <h3 className="font-semibold text-ink">Businesses on nearby permits</h3>
                  <p className="text-sm text-muted">
                    Contractor names on building permits in this trade within {SUGGEST_RADIUS_MI} miles, last {SUGGEST_DAYS} days. Newest permit first, then most permits.
                    Business names only. Find each one&apos;s own business email before you invite it.
                  </p>
                  {(suggestions.get(q.id) ?? []).length === 0 ? (
                    <p className="mt-2 text-sm text-ink">No contractor names on permits in this trade nearby.</p>
                  ) : (
                    <table className="mt-2 w-full text-left text-sm">
                      <thead>
                        <tr className="border-b border-line text-muted">
                          <th className="py-1 pr-3 font-medium">Business</th>
                          <th className="py-1 pr-3 font-medium">Place</th>
                          <th className="py-1 pr-3 font-medium">Permits</th>
                          <th className="py-1 font-medium">Newest</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(suggestions.get(q.id) ?? []).map((s) => (
                          <tr key={s.name} className="border-b border-line">
                            <td className="py-1 pr-3 text-ink">{s.name}</td>
                            <td className="py-1 pr-3">{s.place ?? ''}</td>
                            <td className="py-1 pr-3 font-mono tabular-nums">{s.permits}</td>
                            <td className="py-1 font-mono tabular-nums">{s.newest.slice(0, 10)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </section>
              ) : null}
              <div className="mt-5 grid gap-6 md:grid-cols-2">
                <HandledForm id={q.id} />
                <NoMatchForm id={q.id} />
              </div>
              {invitesOn && q.open && q.invites < MAX_INVITES_PER_REQUEST ? (
                <details className="mt-5">
                  <summary className="cursor-pointer font-semibold text-ink">Invite a business</summary>
                  <div className="mt-3 max-w-xl">
                    <InviteForm id={q.id} />
                  </div>
                </details>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {queue && queue.done.length > 0 ? (
        <section className="mt-12" aria-labelledby="queue-done">
          <h2 id="queue-done" className="font-display text-xl font-semibold text-ink">
            Done in the last 30 days
          </h2>
          <ul className="mt-3 flex flex-col divide-y divide-line rounded-card border border-line bg-surface">
            {queue.done.map((q) => (
              <li key={q.id} className="px-4 py-3 text-sm">
                <p className="text-ink">
                  {q.tradeLabel} in {placeOf(q)}: {q.routeState === 'no_match' ? 'closed as no match' : 'handled'}
                </p>
                {q.routeNote ? <p className="break-words text-muted">{q.routeNote}</p> : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
