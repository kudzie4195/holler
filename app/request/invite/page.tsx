import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { Button, ButtonLink } from '@/components/button';
import { Field, controlClasses } from '@/components/field';
import { Footer } from '@/components/footer';
import { FooterEs } from '@/components/es/footer';
import { BODY_TEXT, PAGE_BOX } from '@/components/grid';
import { Input } from '@/components/input';
import { PageHeader } from '@/components/page-header';
import { TopNav } from '@/components/top-nav';
import { TopNavEs } from '@/components/es/top-nav';
import { t, type Lang } from '@/lib/i18n';
import { REPLY_MAX, REPLY_MIN } from '@/lib/requests/constants';
import { loadInvite } from '@/lib/requests/invite-reply';
import { requestInvitesEnabled } from '@/lib/requests/v2-switch';
import { createAdminClient } from '@/lib/supabase/admin';

/**
 * /request/invite?token=... (round 47, HOLLER_REQUEST_INVITES): an invited business replies once, without an account. Opening the page
 * only reads (email scanners open links); the form posts to /api/requests/invite-reply, which claims the single use. No script needed.
 * noindex, Referrer-Policy no-referrer (TOKEN_PAGE_PATHS). Off: 404.
 */
export const metadata: Metadata = {
  title: 'Reply to a request | Responder a una solicitud',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default function InvitePage(props: PageProps<'/request/invite'>) {
  if (!requestInvitesEnabled()) notFound();
  return (
    <Suspense fallback={<main id="main" className={`w-full flex-1 ${BODY_TEXT}`}><div className={`${PAGE_BOX} py-16`} role="status" aria-live="polite"><div className="h-8 w-2/3 max-w-md animate-pulse rounded bg-line" /></div></main>}>
      <InviteContent searchParams={props.searchParams} />
    </Suspense>
  );
}

function Shell({ lang, children }: { lang: Lang; children: React.ReactNode }) {
  return (
    <>
      {lang === 'es' ? <TopNavEs /> : <TopNav />}
      <main id="main" className={`w-full flex-1 ${BODY_TEXT}`}>{children}</main>
      {lang === 'es' ? <FooterEs /> : <Footer />}
    </>
  );
}

function Message({ lang, title, body, join = false }: { lang: Lang; title: string; body: string; join?: boolean }) {
  return (
    <Shell lang={lang}>
      <div className={`${PAGE_BOX} py-16`}>
        <div className="max-w-2xl text-ink">
          <h1 className="text-4xl">{title}</h1>
          <p className="mt-3 text-muted">{body}</p>
          {join ? (
            <div className="mt-6">
              <ButtonLink href={lang === 'es' ? '/es/signup' : '/signup'} variant="secondary">
                {t(lang, 'req.invp.join')}
              </ButtonLink>
            </div>
          ) : null}
        </div>
      </div>
    </Shell>
  );
}

async function InviteContent({ searchParams }: Pick<PageProps<'/request/invite'>, 'searchParams'>) {
  const q = await searchParams;
  const token = typeof q.token === 'string' ? q.token.trim() : '';
  const hint: Lang = q.lang === 'es' ? 'es' : 'en';
  let view: Awaited<ReturnType<typeof loadInvite>>;
  try {
    view = await loadInvite(createAdminClient(), token);
  } catch {
    view = 'error';
  }
  if (view === 'invalid') return <Message lang={hint} title={t(hint, 'req.link.inactive_t')} body={t(hint, 'req.invp.used_p')} />;
  if (view === 'error') return <Message lang={hint} title={t(hint, 'req.link.error_t')} body={t(hint, 'req.status.error')} />;
  const L = view.lang;
  if (view.state === 'used') return <Message lang={L} title={t(L, 'req.invp.used_t')} body={t(L, 'req.invp.used_p')} join />;
  if (view.state === 'closed') return <Message lang={L} title={t(L, 'req.invp.closed_t')} body={t(L, 'req.invp.closed_p')} join />;
  if (view.state === 'full') return <Message lang={L} title={t(L, 'req.invp.full_t')} body={t(L, 'req.invp.full_p')} join />;
  return (
    <Shell lang={L}>
      <PageHeader width="narrow" size="sm" eyebrow={t(L, 'req.invp.eyebrow')} title={t(L, 'req.invp.h1', { trade: view.tradeLabel, place: view.place })} lead={<p>{t(L, 'req.invp.intro')}</p>} />
      <div className={`${PAGE_BOX} pb-20 pt-8`}>
        <div className="flex max-w-2xl flex-col gap-6 text-ink">
          {view.summary ? (
            <section aria-labelledby="invite-desc">
              <h2 id="invite-desc" className="h-plain text-lg">
                {t(L, 'req.invp.desc')}
              </h2>
              <blockquote className="mt-2 whitespace-pre-line break-words rounded-card border border-line bg-surface p-4">{view.summary}</blockquote>
            </section>
          ) : null}
          <form method="post" action="/api/requests/invite-reply" className="flex flex-col gap-5 rounded-card border border-line bg-surface p-5">
            <input type="hidden" name="token" value={token} />
            {/* The name the resident sees is the one the owner entered; it is shown here and cannot be changed (review P2-4). */}
            <div>
              <p className="text-sm font-semibold text-ink">{t(L, 'req.invp.name')}</p>
              <p className="mt-1 break-words text-ink">{view.businessName}</p>
            </div>
            <Input id="invite-email" name="email" type="email" label={t(L, 'req.invp.email')} hint={t(L, 'req.invp.email_hint')} required maxLength={254} autoComplete="email" />
            <Field id="invite-message" label={t(L, 'req.invp.message')} hint={t(L, 'req.invp.message_hint')}>
              <textarea
                id="invite-message"
                name="message"
                required
                minLength={REPLY_MIN}
                maxLength={REPLY_MAX}
                rows={6}
                aria-describedby="invite-message-hint"
                className={`${controlClasses} resize-y py-3`}
              />
            </Field>
            <div>
              <Button type="submit" size="lg" className="w-full sm:w-auto">
                {t(L, 'req.invp.send')}
              </Button>
            </div>
          </form>
          <p className="text-sm text-muted">{t(L, 'req.status.check')}</p>
        </div>
      </div>
    </Shell>
  );
}
