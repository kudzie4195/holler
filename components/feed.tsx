'use client';

import Link from 'next/link';
import { hardNavigate } from './format';
import { useEffect, useMemo, useRef, useState, useTransition } from 'react';
import { Badge, StatusBadge } from './badge';
import { Button, ButtonLink } from './button';
import { Card } from './card';
import { EmptyState } from './empty-state';
import { getRequestReplyStates, setMatchStatus } from '@/app/app/actions';
import { RequestReply, type RequestReplyState } from './request-reply';
import { CADENCE_SHORT } from '@/lib/seo/cadence';
import { t, type Lang } from '@/lib/i18n';
import { localizeTitle } from '@/lib/signals/title-i18n';
import { localizeSummary } from '@/lib/signals/summary-i18n';
import type { ContactInput } from '@/lib/contacts/types';
import { WhoToContact, WhoToContactLocked } from './feed/who-to-contact';
import { FeedbackButtons } from './feed/feedback-buttons';
import { OpportunityChip } from './feed/opportunity-chip';
import { BriefBlock } from './feed/brief-block';
import { summaryForCard } from '@/lib/signals/brief';
import type { FeedbackState } from '@/lib/feedback/types';
import type { OpportunityLabel } from '@/lib/signals/lead-rules';
import type { ShownHold } from '@/lib/signals/alert-gate';
import type { ActCard } from '@/lib/act/next-step';
import type { ActState } from '@/lib/act/outcome';
import { ActRow } from './feed/act-row';
import { ActOutcomeQuestion } from './feed/act-outcome';

export type MatchStatus = 'new' | 'saved' | 'done' | 'dismissed';

export interface FeedItem {
  /** Round 47 (HOLLER_REQUESTS_V2, decided on the server): a resident's request; the card says "Asked by a resident near you". */
  residentAsk?: boolean;
  id: number;
  status: MatchStatus;
  kind: string;
  source: string;
  title: string;
  summary: string | null;
  url: string | null;
  distance: string | null;
  place: string | null;
  ago: string;
  occurredAt: string;
  draft: string | null;
  /** Place fields of the record, for the area kit in "Who to contact". Public data. */
  city?: string | null;
  state?: string | null;
  county?: string | null;
  zip?: string | null;
  /** data.subtype of the record ('permit', '311', 'business', ...). Used for the intent label. */
  subtype?: string | null;
  /** Opportunity label for this member's trades (lib/signals/lead-rules.ts). Drives the chip and the order. Absent: no chip. */
  label?: OpportunityLabel;
  /**
   * Feed-only reason (lib/signals/alert-gate.ts, migration 0027): the card was not sent as an alert. Shown instead of the label chip
   * ("Background", "Below your minimum") with one line saying why. Absent: the label chip as before.
   */
  hold?: ShownHold | null;
  /** ISO date of a fix-by, due or response date the record publishes. Shown on Act Now cards; null shows "No deadline published". */
  deadline?: string | null;
  /** The member's trade this record is shown under (lib/signals/brief.ts tradeForRecord). Makes the "Why it matters" line trade-specific. */
  trade?: string | null;
  /** Permits: the project value the city published, in whole dollars (data.jobValue). Never for a locked member. */
  jobValue?: number | null;
  /** data.permitStage and data.permitStageAt of a permit (stage update). */
  permitStage?: string | null;
  permitStageAt?: string | null;
  /** Round 33: the hail size (inches) and gust (mph) an NWS alert names, for the alert line (brief.ts alertLineFor). Null while the switch is off. */
  alertHailIn?: number | null;
  alertGustMph?: number | null;
  /** Id of the signal behind this match. Feedback is saved per signal; without it the feedback buttons are not shown. */
  signalId?: number;
  /** This member's saved feedback answer for the signal, if any. */
  feedback?: FeedbackState | null;
  /** One short AI line on why this record may matter to the member's trade (lib/ai notesFor). Checked when written. Never for a locked account. */
  aiNote?: string | null;
  /**
   * Set when the record's position is a stand-in (lib/signals/approx-location.ts): "In Cobb County. The county's feed has a street
   * address but no map point, so no distance is shown." Shown on the card in place of a distance.
   */
  approxNote?: string | null;
  /** Open city bids only: "Buyer: X. Due Dec 10, 2026, 19 days left." Worked out on the server. Never says the member can win or bid. */
  bidLine?: string | null;
  /** NYC no-heat cards: data.managerName / data.managerRole (company names only, checked again when the card is built). Never for a locked account. */
  managerName?: string | null;
  managerRole?: string | null;
  /**
   * Organisations and sites the record names, loaded on the server for this member only (never for a locked account).
   * Absent for records without contacts and always absent for a locked member.
   */
  contacts?: ContactInput[];
  /**
   * Storm cards only (round 18, unit LISTS): the address list near this hail or wind-damage report, when it has at least one address. The
   * line text is written on the server in the member's language ("12 permitted addresses near this hail report"). Never for a locked member.
   */
  listLink?: { href: string; text: string; open: string } | null;
  /**
   * Round 44 (HOLLER_ACT_ON_CARD): the card's next step (built on the server, lib/act/next-step.ts; null for a card with none) and the
   * member's answer to "How did it go?". Set only while the switch is on; never for a locked member.
   */
  act?: { card: ActCard | null; outcome: ActState | null };
}

type Filter = 'all' | 'ask' | 'signals';

/** The match id an alert email links to (`/app#card-<match id>`, lib/email/templates.ts digestAction), or null for any other hash. */
export function cardIdFromHash(hash: string): number | null {
  const m = /^#card-(\d{1,15})$/.exec(hash);
  if (!m) return null;
  const id = Number(m[1]);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

/** What the browser needs to act on an email's deep link. Injected, so the test can drive it without a DOM. */
export interface CardLinkEnv {
  hash: () => string;
  /** Tick "Show done and dismissed": the card was closed, so the feed hides it until then. */
  showClosed: () => void;
  scrollTo: (id: number) => void;
  /** The card id the email named when it is not among the loaded cards (null clears the notice). */
  setMissing: (id: number | null) => void;
  nextFrame: (fn: () => void) => void;
}

/**
 * The feed's answer to `/app#card-<match id>` (round 24, review P1-2). /app streams its list behind a Suspense boundary, so the browser's
 * own jump to the anchor usually runs before the card exists (the reviewer's probe: 0 of 10 loads at 50 to 300 ms). This handler runs
 * whenever the list it is given changes, until it has found the card once:
 *  - card in the list: a closed card first ticks "show closed"; then, two frames later (after React has painted it), it is scrolled to;
 *  - card not in the list (older than the newest 100, or a request that has closed and left the feed): the notice says so, and the
 *    handler keeps listening, so a list that arrives later and does hold the card still scrolls to it;
 *  - no card hash: nothing, ever.
 */
export function createCardLinkHandler(env: CardLinkEnv): (items: readonly Pick<FeedItem, 'id' | 'status'>[]) => void {
  let done = false;
  return (items) => {
    if (done) return;
    const id = cardIdFromHash(env.hash());
    if (id === null) {
      done = true;
      return;
    }
    const hit = items.find((i) => i.id === id);
    if (!hit) {
      env.setMissing(id);
      return;
    }
    done = true;
    env.setMissing(null);
    if (hit.status === 'done' || hit.status === 'dismissed') env.showClosed();
    env.nextFrame(() => env.nextFrame(() => env.scrollTo(id)));
  };
}

/** Source id of resident requests made on Holler (/request). Matches lib/requests/constants.ts REQUEST_SOURCE. */
export const REQUEST_SOURCE = 'holler-request';

export function Feed({
  items: initial,
  cityPage,
  firstRun = false,
  lang = 'en',
  actOn = false,
}: {
  items: FeedItem[];
  cityPage: { href: string; label: string } | null;
  /** New account: the feed was filled from the last two weeks, so say so. */
  firstRun?: boolean;
  /** The member's language (profile.language). Defaults to English. */
  lang?: Lang;
  /** Round 44: HOLLER_ACT_ON_CARD, decided on the server (app/app/page.tsx). Off: the card is exactly what it was. */
  actOn?: boolean;
}) {
  const [items, setItems] = useState(initial);
  const [filter, setFilter] = useState<Filter>('all');
  const [showClosed, setShowClosed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [, startTransition] = useTransition();
  const [replyStates, setReplyStates] = useState<Record<number, RequestReplyState>>({});
  // Round 44: a card the member just marked Done stays in view (until the next load) so it can ask "How did it go?". Off: always empty.
  const [justDone, setJustDone] = useState<ReadonlySet<number>>(() => new Set());
  // Round 24 (review P1-2): the card an alert email links to (#card-<match id>). Runs on the list as it arrives, never on the server.
  const [missingCard, setMissingCard] = useState<number | null>(null);
  const cardLink = useRef<ReturnType<typeof createCardLinkHandler> | null>(null);
  useEffect(() => {
    cardLink.current ??= createCardLinkHandler({
      hash: () => window.location.hash,
      showClosed: () => setShowClosed(true),
      scrollTo: (id) => document.getElementById(`card-${id}`)?.scrollIntoView({ block: 'start' }),
      setMissing: setMissingCard,
      // A frame, or 60 ms when the browser draws no frame (a background tab, a headless check): whichever comes first, once.
      nextFrame: (fn) => {
        let ran = false;
        const once = () => {
          if (!ran) {
            ran = true;
            fn();
          }
        };
        requestAnimationFrame(once);
        setTimeout(once, 60);
      },
    });
    cardLink.current(initial);
  }, [initial]);

  // Resident requests: ask the server which ones this business already answered (or that are closed). page.tsx does not pass this.
  const requestIds = initial.filter((i) => i.source === REQUEST_SOURCE).map((i) => i.id);
  const requestKey = requestIds.join(',');
  useEffect(() => {
    if (!requestKey) return;
    let alive = true;
    getRequestReplyStates(requestKey.split(',').map(Number))
      .then((states) => {
        if (alive) setReplyStates((cur) => ({ ...states, ...cur }));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [requestKey]);

  function markReplied(id: number) {
    setReplyStates((cur) => ({ ...cur, [id]: 'replied' }));
  }

  const open = items.filter((i) => i.status === 'new' || i.status === 'saved' || (actOn && i.status === 'done' && justDone.has(i.id)));
  const closedCount = items.length - open.length;
  const pool = showClosed ? items : open;
  const counts = {
    all: pool.length,
    ask: pool.filter((i) => i.kind === 'ask').length,
    signals: pool.filter((i) => i.kind !== 'ask').length,
  };
  const visible = useMemo(
    () => pool.filter((i) => (filter === 'all' ? true : filter === 'ask' ? i.kind === 'ask' : i.kind !== 'ask')),
    [pool, filter],
  );

  function update(id: number, status: MatchStatus) {
    const prev = items;
    setError(null);
    setItems((cur) => cur.map((i) => (i.id === id ? { ...i, status } : i)));
    if (actOn && status === 'done') setJustDone((cur) => new Set(cur).add(id));
    startTransition(async () => {
      const res = await setMatchStatus(id, status).catch(() => ({ ok: false }));
      if (!res.ok) {
        setItems(prev);
        setError(t(lang, 'card.save_error'));
      }
    });
  }

  function setDraft(id: number, draft: string) {
    setItems((cur) => cur.map((i) => (i.id === id ? { ...i, draft } : i)));
  }

  // One plain sentence at the top of the feed when the email's card is not in this list (the "show closed" box stays where it is).
  const missingNotice =
    missingCard !== null ? (
      <p role="status" className="mb-4 text-sm text-ink" data-testid="card-link-missing">
        {t(lang, 'card.link_missing')}
      </p>
    ) : null;

  if (items.length === 0) {
    return (
      <>
      {missingNotice}
      <EmptyState
        title={t(lang, 'card.empty.title')}
        action={
          cityPage ? (
            <ButtonLink href={cityPage.href} variant="secondary">
              {t(lang, 'card.empty.see_city', { city: cityPage.label })}
            </ButtonLink>
          ) : undefined
        }
      >
        <p>
          {lang === 'en' ? CADENCE_SHORT : t(lang, 'cadence.short')} {t(lang, 'card.empty.body')}
        </p>
      </EmptyState>
      </>
    );
  }

  const tabs: { id: Filter; label: string }[] = [
    { id: 'all', label: t(lang, 'card.filter.all') },
    { id: 'ask', label: t(lang, 'card.filter.ask') },
    { id: 'signals', label: t(lang, 'card.filter.signals') },
  ];

  return (
    <div>
      {/* The notice shares the first-run slot, so the children after it keep their place (and their React ids) when there is none. */}
      {firstRun || missingNotice ? (
        <>
          {missingNotice}
          {firstRun ? (
            <p className="mb-4 text-muted">
              {t(lang, 'card.first_run')}
            </p>
          ) : null}
        </>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div role="group" aria-label={t(lang, 'card.filter.aria')} className="flex flex-wrap gap-2">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              aria-pressed={filter === tab.id}
              onClick={() => setFilter(tab.id)}
              className={`inline-flex min-h-11 items-center gap-2 rounded-control border px-4 text-sm font-medium transition-colors ${
                filter === tab.id ? 'border-brand bg-brand text-on-brand hover:bg-brand-raised' : 'border-line-strong bg-surface text-ink hover:border-ink hover:bg-sand'
              }`}
            >
              {tab.label}
              <span className="font-mono text-xs tabular-nums opacity-80">{counts[tab.id]}</span>
            </button>
          ))}
        </div>
        {closedCount > 0 ? (
          <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm text-muted">
            <input
              type="checkbox"
              checked={showClosed}
              onChange={(e) => setShowClosed(e.target.checked)}
              className="h-4 w-4 accent-brand"
            />
            {t(lang, 'card.show_closed', { n: closedCount })}
          </label>
        ) : null}
      </div>

      <p role="alert" className="mt-3 text-sm font-medium text-danger empty:hidden">
        {error}
      </p>

      {visible.length === 0 ? (
        <div className="mt-6">
          <EmptyState title={filter === 'ask' ? t(lang, 'card.none_asking') : filter === 'signals' ? t(lang, 'card.no_signals') : t(lang, 'card.caught_up')}>
            <p>{t(lang, 'card.new_matches')}</p>
          </EmptyState>
        </div>
      ) : (
        <ul className="mt-6 flex flex-col gap-4">
          {visible.map((item) => (
            // The anchor the alert email links to (round 23): /app#card-<match id> (holler_matches.id, the same id the email's action
            // carries) opens the feed at this card. scroll-mt keeps the card clear of the sticky header once the feed scrolls to it.
            <li key={item.id} id={`card-${item.id}`} className="scroll-mt-24">
              <MatchCard
                item={item}
                onStatus={update}
                onDraft={setDraft}
                replyState={replyStates[item.id]}
                onReplied={markReplied}
                lang={lang}
                {...(actOn ? { actOn: true } : {})}
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function MatchCard({
  item,
  onStatus,
  onDraft,
  replyState,
  onReplied,
  lang,
  actOn = false,
}: {
  lang: Lang;
  item: FeedItem;
  onStatus: (id: number, status: MatchStatus) => void;
  onDraft: (id: number, draft: string) => void;
  replyState?: RequestReplyState;
  onReplied?: (id: number) => void;
  actOn?: boolean;
}) {
  if (actOn) return <ActMatchCard item={item} onStatus={onStatus} onDraft={onDraft} replyState={replyState} onReplied={onReplied} lang={lang} />;
  const closed = item.status === 'done' || item.status === 'dismissed';
  // A resident request has no outside source page and is answered through Holler, so it gets Reply instead of the source link and draft.
  const isRequest = item.source === REQUEST_SOURCE;
  // A permit prints its value once: the brief's "Job value on the permit" line, so the summary's "$N job value" part is left out here (display only).
  const cardSummary = localizeSummary(summaryForCard({ source: item.source, kind: item.kind, subtype: item.subtype, title: item.title, summary: item.summary, jobValue: item.jobValue }), lang, item.source) ?? null;
  return (
    <Card as="article" className={closed ? 'opacity-70' : ''}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted">
        <Badge kind={item.kind} label={item.subtype === 'bid' ? t(lang, 'bid.label') : undefined} lang={lang} />
        <time dateTime={item.occurredAt} className="font-mono text-xs tabular-nums">
          {item.ago}
        </time>
        {item.approxNote ? null : item.distance ? (
          <>
            <span aria-hidden="true">·</span>
            <span className="font-mono text-xs tabular-nums">{item.distance}</span>
          </>
        ) : item.place ? (
          <>
            <span aria-hidden="true">·</span>
            <span>{item.place}</span>
          </>
        ) : null}
        {item.status === 'saved' ? <StatusBadge tone="brand">{t(lang, 'card.saved')}</StatusBadge> : null}
        {item.status === 'done' ? <StatusBadge tone="success">{t(lang, 'card.done')}</StatusBadge> : null}
        {item.status === 'dismissed' ? <StatusBadge>{t(lang, 'card.dismissed')}</StatusBadge> : null}
      </div>

      {/* Round 47: the resident label shares the approx-note slot, so a card without it has exactly the tree it had (useId unchanged). */}
      {item.residentAsk ? (
        <>
          {item.approxNote ? <p className="mt-2 text-sm text-muted" data-testid="approx-note">{item.approxNote}</p> : null}
          <p className="mt-2 text-sm font-semibold text-brand-text" data-testid="resident-ask">
            {t(lang, 'req.card.label')}
          </p>
        </>
      ) : item.approxNote ? (
        <p className="mt-2 text-sm text-muted" data-testid="approx-note">{item.approxNote}</p>
      ) : null}
      {/* The old intent block ("Might need work ...") is gone: the brief's Source and What is uncertain lines carry it. */}
      <OpportunityChip label={item.label} deadline={item.deadline} lang={lang} hold={item.hold} isLicense={item.subtype === 'business'} />
      {item.bidLine ? <p className="mt-1 text-sm font-medium text-ink" data-testid="bid-line">{item.bidLine}</p> : null}
      {item.aiNote ? (
        <p className="mt-1 break-words text-sm text-ink">
          <span className="font-semibold">{`${t(lang, 'brief.h.note')}: `}</span>
          {item.aiNote}
        </p>
      ) : null}
      <h2 className="h-plain mt-2 text-lg leading-snug text-ink">{localizeTitle(item.title, lang, item.source)}</h2>
      {cardSummary ? <p className="mt-1 line-clamp-2 text-muted">{cardSummary}</p> : null}

      <BriefBlock item={item} lang={lang} />

      {item.listLink ? (
        <p className="mt-3 text-sm text-ink" data-testid="list-link">
          {item.listLink.text}.{' '}
          <Link href={item.listLink.href} className="font-semibold text-brand-text underline">
            {item.listLink.open}
          </Link>
        </p>
      ) : null}

      {isRequest ? null : <WhoToContact item={item} contacts={item.contacts} lang={lang} />}

      <div className="mt-4 flex flex-wrap gap-2">
        {isRequest ? (
          <RequestReply matchId={item.id} state={replyState} onReplied={(id) => onReplied?.(id)} lang={lang} />
        ) : item.kind === 'ask' ? (
          <DraftControls item={item} onDraft={onDraft} lang={lang} />
        ) : null}
        {item.status === 'new' ? (
          <>
            <Button size="sm" variant="ghost" onClick={() => onStatus(item.id, 'saved')}>{t(lang, 'card.save')}</Button>
            <Button size="sm" variant="ghost" onClick={() => onStatus(item.id, 'done')}>{t(lang, 'card.mark_done')}</Button>
            <Button size="sm" variant="ghost" onClick={() => onStatus(item.id, 'dismissed')}>{t(lang, 'card.dismiss')}</Button>
          </>
        ) : null}
        {item.status === 'saved' ? (
          <>
            <Button size="sm" variant="ghost" onClick={() => onStatus(item.id, 'done')}>{t(lang, 'card.mark_done')}</Button>
            <Button size="sm" variant="ghost" onClick={() => onStatus(item.id, 'dismissed')}>{t(lang, 'card.dismiss')}</Button>
            <Button size="sm" variant="ghost" onClick={() => onStatus(item.id, 'new')}>{t(lang, 'card.unsave')}</Button>
          </>
        ) : null}
        {closed ? (
          <Button size="sm" variant="ghost" onClick={() => onStatus(item.id, 'new')}>{t(lang, 'card.move_back')}</Button>
        ) : null}
      </div>

      {/* key: a fresh draft from "Redraft reply" replaces whatever was edited. */}
      {item.kind === 'ask' && !isRequest && item.draft ? <DraftPanel key={item.draft} item={item} lang={lang} /> : null}

      {typeof item.signalId === 'number' ? <FeedbackButtons signalId={item.signalId} initial={item.feedback ?? null} lang={lang} /> : null}
    </Card>
  );
}

/**
 * Round 44 (HOLLER_ACT_ON_CARD): the card with three states ("I'm on it" = saved, "Not for me" = dismissed, "Done"), one next step per card
 * kind (ActRow) and, on a Done card, "How did it go?" in place of "Was this helpful?". Everything else on the card is as MatchCard draws it.
 * People asking keep the Draft reply flow; resident requests keep Reply.
 */
export function ActMatchCard({
  item,
  onStatus,
  onDraft,
  replyState,
  onReplied,
  lang,
}: {
  lang: Lang;
  item: FeedItem;
  onStatus: (id: number, status: MatchStatus) => void;
  onDraft: (id: number, draft: string) => void;
  replyState?: RequestReplyState;
  onReplied?: (id: number) => void;
}) {
  const closed = item.status === 'done' || item.status === 'dismissed';
  const isRequest = item.source === REQUEST_SOURCE;
  const cardSummary = localizeSummary(summaryForCard({ source: item.source, kind: item.kind, subtype: item.subtype, title: item.title, summary: item.summary, jobValue: item.jobValue }), lang, item.source) ?? null;
  const act = item.act?.card ?? null;
  // A storm card whose main button is already its address list does not print the list line again.
  const listShown = item.listLink && !(act?.primary && act.primary.href === item.listLink.href);
  return (
    <Card as="article" className={closed ? 'opacity-70' : ''}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted">
        <Badge kind={item.kind} label={item.subtype === 'bid' ? t(lang, 'bid.label') : undefined} lang={lang} />
        <time dateTime={item.occurredAt} className="font-mono text-xs tabular-nums">
          {item.ago}
        </time>
        {item.approxNote ? null : item.distance ? (
          <>
            <span aria-hidden="true">·</span>
            <span className="font-mono text-xs tabular-nums">{item.distance}</span>
          </>
        ) : item.place ? (
          <>
            <span aria-hidden="true">·</span>
            <span>{item.place}</span>
          </>
        ) : null}
        {item.status === 'saved' ? <StatusBadge tone="brand">{t(lang, 'act.badge.on_it')}</StatusBadge> : null}
        {item.status === 'done' ? <StatusBadge tone="success">{t(lang, 'act.badge.done')}</StatusBadge> : null}
        {item.status === 'dismissed' ? <StatusBadge>{t(lang, 'act.badge.not_for_me')}</StatusBadge> : null}
      </div>

      {/* Round 47: the resident label shares the approx-note slot, so a card without it has exactly the tree it had (useId unchanged). */}
      {item.residentAsk ? (
        <>
          {item.approxNote ? <p className="mt-2 text-sm text-muted" data-testid="approx-note">{item.approxNote}</p> : null}
          <p className="mt-2 text-sm font-semibold text-brand-text" data-testid="resident-ask">
            {t(lang, 'req.card.label')}
          </p>
        </>
      ) : item.approxNote ? (
        <p className="mt-2 text-sm text-muted" data-testid="approx-note">{item.approxNote}</p>
      ) : null}
      <OpportunityChip label={item.label} deadline={item.deadline} lang={lang} hold={item.hold} isLicense={item.subtype === 'business'} />
      {item.bidLine ? <p className="mt-1 text-sm font-medium text-ink" data-testid="bid-line">{item.bidLine}</p> : null}
      {item.aiNote ? (
        <p className="mt-1 break-words text-sm text-ink">
          <span className="font-semibold">{`${t(lang, 'brief.h.note')}: `}</span>
          {item.aiNote}
        </p>
      ) : null}
      <h2 className="h-plain mt-2 text-lg leading-snug text-ink">{localizeTitle(item.title, lang, item.source)}</h2>
      {cardSummary ? <p className="mt-1 line-clamp-2 text-muted">{cardSummary}</p> : null}

      <BriefBlock item={item} lang={lang} hideNext={!!act} />
      {act && !closed ? <ActRow matchId={item.id} card={act} lang={lang} /> : null}

      {listShown && item.listLink ? (
        <p className="mt-3 text-sm text-ink" data-testid="list-link">
          {item.listLink.text}.{' '}
          <Link href={item.listLink.href} className="font-semibold text-brand-text underline">
            {item.listLink.open}
          </Link>
        </p>
      ) : null}

      {isRequest ? null : <WhoToContact item={item} contacts={item.contacts} lang={lang} />}

      <div className="mt-4 flex flex-wrap gap-2">
        {isRequest ? (
          <RequestReply matchId={item.id} state={replyState} onReplied={(id) => onReplied?.(id)} lang={lang} />
        ) : item.kind === 'ask' ? (
          <DraftControls item={item} onDraft={onDraft} lang={lang} />
        ) : null}
        {item.status === 'new' ? (
          <>
            <Button size="sm" variant="secondary" onClick={() => onStatus(item.id, 'saved')}>{t(lang, 'act.on_it')}</Button>
            <Button size="sm" variant="ghost" onClick={() => onStatus(item.id, 'dismissed')}>{t(lang, 'act.not_for_me')}</Button>
          </>
        ) : null}
        {item.status === 'saved' ? (
          <>
            <Button size="sm" variant="secondary" onClick={() => onStatus(item.id, 'done')}>{t(lang, 'act.done')}</Button>
            <Button size="sm" variant="ghost" onClick={() => onStatus(item.id, 'dismissed')}>{t(lang, 'act.not_for_me')}</Button>
          </>
        ) : null}
        {closed ? (
          <Button size="sm" variant="ghost" onClick={() => onStatus(item.id, 'new')}>{t(lang, 'card.move_back')}</Button>
        ) : null}
      </div>

      {item.kind === 'ask' && !isRequest && item.draft ? <DraftPanel key={item.draft} item={item} lang={lang} /> : null}

      {item.status === 'done' ? <ActOutcomeQuestion matchId={item.id} initial={item.act?.outcome ?? null} lang={lang} /> : null}
    </Card>
  );
}

/** "Draft reply" button. The draft text itself renders in DraftPanel below the actions. */
function DraftControls({ item, onDraft, lang }: { item: FeedItem; onDraft: (id: number, draft: string) => void; lang: Lang }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run() {
    setPending(true);
    setError(null);
    try {
      const res = await fetch('/api/draft', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ matchId: item.id }),
      });
      if (res.status === 401) {
        hardNavigate('/login');
        return;
      }
      const body = (await res.json().catch(() => ({}))) as { draft?: string; message?: unknown };
      if (res.ok && body.draft) {
        onDraft(item.id, body.draft);
      } else if (res.status === 400 || res.status === 404) {
        setError(t(lang, 'card.draft_err.not_ask'));
      } else if ((res.status === 403 || res.status === 429 || res.status === 503) && typeof body.message === 'string') {
        setError(body.message);
      } else {
        setError(t(lang, 'card.draft_err.generic'));
      }
    } catch {
      setError(t(lang, 'card.draft_err.network'));
    }
    setPending(false);
  }

  return (
    <>
      <Button size="sm" variant="primary" onClick={run} disabled={pending}>
        {pending ? t(lang, 'card.writing') : item.draft ? t(lang, 'card.redraft') : t(lang, 'card.draft')}
      </Button>
      <p role="alert" className="w-full text-sm text-danger empty:hidden">
        {error}
      </p>
    </>
  );
}

function DraftPanel({ item, lang }: { item: FeedItem; lang: Lang }) {
  const [text, setText] = useState(item.draft ?? '');
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="mt-4 rounded-card border border-line bg-background p-4">
      <label htmlFor={`draft-${item.id}`} className="text-sm font-semibold text-ink">
        {t(lang, 'card.draft_panel')}
      </label>
      <textarea
        id={`draft-${item.id}`}
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={4}
        className="mt-2 w-full resize-y rounded-control border border-line-strong bg-surface p-3 text-base text-ink hover:border-ink"
      />
      <div className="mt-2 flex items-center gap-3">
        <Button size="sm" variant="secondary" onClick={copy}>
          {copied ? t(lang, 'card.copied') : t(lang, 'card.copy')}
        </Button>
        <span role="status" className="text-sm text-muted">
          {copied ? t(lang, 'card.copied_status') : t(lang, 'card.never_posts')}
        </span>
      </div>
    </div>
  );
}

/** Paywall view: placeholders only. The server sends masked text, so nothing real sits behind the blur. */
export function LockedFeed({ items, children, lang = 'en' }: { items: FeedItem[]; children: React.ReactNode; lang?: Lang }) {
  return (
    <div className="relative min-h-[30rem]">
      <ul aria-hidden="true" inert className="pointer-events-none flex select-none flex-col gap-4 blur-[6px]">
        {items.slice(0, 4).map((item) => (
          <li key={item.id}>
            <Card as="article">
              <div className="flex flex-wrap items-center gap-2 text-sm text-muted">
                <Badge kind={item.kind} label={item.subtype === 'bid' ? t(lang, 'bid.label') : undefined} lang={lang} />
                <span className="font-mono text-xs">{item.ago}</span>
                {item.distance ? <span className="font-mono text-xs">{item.distance}</span> : null}
              </div>
              <h2 className="h-plain mt-3 text-lg leading-snug">{localizeTitle(item.title, lang, item.source)}</h2>
              <p className="mt-1 text-muted">{localizeSummary(item.summary, lang, item.source)}</p>
              <WhoToContactLocked item={item} lang={lang} />
            </Card>
          </li>
        ))}
      </ul>
      <div className="absolute inset-x-0 top-6 mx-auto w-full max-w-md px-1 sm:top-10">{children}</div>
    </div>
  );
}
