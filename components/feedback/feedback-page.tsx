import { buttonClasses } from '@/components/button';
import { BODY_TEXT, PAGE_BOX } from '@/components/grid';
import { Notice } from '@/components/notice';
import { FEEDBACK_ERRORS, type FeedbackError } from '@/lib/site-feedback/model';
import { FEEDBACK_API } from '@/lib/site-feedback/switch';
import type { FeedbackWords } from '@/lib/site-feedback/words';
import { FeedbackFields } from './feedback-fields';

/**
 * Round 49: the body of /feedback and /es/feedback. A plain HTML form that posts to /api/site-feedback and comes back here with ?sent=1 or
 * ?error=<code>, so it works with JavaScript off. The "Feedback" button links here; with JavaScript it opens the same form in a dialog.
 */
export function FeedbackPageBody({ words, member, page, token, sent, error }: { words: FeedbackWords; member: boolean; page: string; token: string; sent: boolean; error: string | null }) {
  const err = error && (FEEDBACK_ERRORS as readonly string[]).includes(error) ? (error as FeedbackError) : null;
  return (
    <main id="main" className={`w-full flex-1 ${BODY_TEXT}`}>
      <div className={`${PAGE_BOX} pb-20 pt-10`}>
        <div className="max-w-xl">
          <h1 className="text-4xl text-ink md:text-5xl">{words.title}</h1>
          <p className="mt-3 text-muted">{words.intro}</p>
          {sent ? (
            <div className="mt-6">
              <Notice tone="success" role="status">
                {words.thanks}
              </Notice>
            </div>
          ) : null}
          {err ? (
            <div className="mt-6">
              <Notice tone="danger" role="alert">
                {words.errors[err]}
              </Notice>
            </div>
          ) : null}
          <form method="post" action={FEEDBACK_API} className="relative mt-8 flex flex-col gap-6">
            <FeedbackFields words={words} member={member} idPrefix="fbp" page={page} token={token} />
            <div>
              <button type="submit" className={buttonClasses({ variant: 'primary', size: 'lg' })}>
                {words.send}
              </button>
            </div>
          </form>
        </div>
      </div>
    </main>
  );
}
