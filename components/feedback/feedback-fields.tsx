import { controlClasses } from '@/components/field';
import type { FeedbackWords } from '@/lib/site-feedback/words';

/**
 * Round 49: the feedback form's fields, shared by the /feedback page (plain server HTML, posts without JavaScript) and the dialog
 * (components/feedback/feedback-widget.tsx). No hooks, so both can render it. Every question is optional. `member`: signed in, so no email
 * field (the answer is linked to the account). `idPrefix` keeps the ids unique when the dialog and the page are on one screen.
 */
export function FeedbackFields({ words, member, idPrefix, page, token }: { words: FeedbackWords; member: boolean; idPrefix: string; page: string; token: string | null }) {
  const id = (n: string) => `${idPrefix}-${n}`;
  const label = 'text-sm font-semibold text-ink';
  const hint = 'text-sm text-muted';
  return (
    <>
      <input type="hidden" name="lang" value={words.lang} />
      <input type="hidden" name="page" value={page} />
      {token ? <input type="hidden" name="t" value={token} /> : null}
      {/* Left empty by people (hidden from sight and from screen readers); a bot that fills it is thanked and nothing is stored. */}
      <div aria-hidden="true" className="absolute -left-[9999px] h-px w-px overflow-hidden">
        <label htmlFor={id('website')}>Website</label>
        <input id={id('website')} name="website" type="text" tabIndex={-1} autoComplete="off" defaultValue="" />
      </div>

      <div className="flex flex-col gap-1.5">
        <label htmlFor={id('trade')} className={label}>
          {words.trade}
        </label>
        <select id={id('trade')} name="missing_trade" defaultValue="" className={controlClasses}>
          <option value="">{words.tradeNone}</option>
          {words.tradeGroups.map((g, i) =>
            g.label ? (
              <optgroup key={g.label} label={g.label}>
                {g.options.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.label}
                  </option>
                ))}
              </optgroup>
            ) : (
              g.options.map((o) => (
                <option key={`${i}-${o.id}`} value={o.id}>
                  {o.label}
                </option>
              ))
            ),
          )}
          <option value="other">{words.tradeOther}</option>
        </select>
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={id('other')} className={label}>
          {words.tradeOtherLabel}
        </label>
        <input id={id('other')} name="missing_trade_other" type="text" maxLength={words.max.other} className={controlClasses} />
      </div>

      <fieldset className="flex flex-col gap-2">
        <legend className={`${label} mb-1.5`}>{words.app}</legend>
        {words.apps.map((a) => (
          <label key={a.id} className="flex min-h-11 items-center gap-3 text-ink">
            <input type="radio" name="app_choice" value={a.id} className="size-5 accent-[var(--color-brand)]" />
            {a.label}
          </label>
        ))}
      </fieldset>

      <div className="flex flex-col gap-1.5">
        <label htmlFor={id('place')} className={label}>
          {words.place}
        </label>
        <input id={id('place')} name="place" type="text" maxLength={words.max.place} autoComplete="postal-code" aria-describedby={id('place-hint')} className={controlClasses} />
        <p id={id('place-hint')} className={hint}>
          {words.placeHint}
        </p>
      </div>

      <div className="flex flex-col gap-1.5">
        <label htmlFor={id('message')} className={label}>
          {words.message}
        </label>
        <textarea id={id('message')} name="message" rows={4} maxLength={words.max.message} aria-describedby={id('message-hint')} className={`${controlClasses} py-2`} />
        <p id={id('message-hint')} className={hint}>
          {words.messageHint}
        </p>
      </div>

      {member ? (
        <p className={hint}>{words.memberNote}</p>
      ) : (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={id('email')} className={label}>
            {words.email}
          </label>
          <input id={id('email')} name="email" type="email" maxLength={words.max.email} autoComplete="email" aria-describedby={id('email-hint')} className={controlClasses} />
          <p id={id('email-hint')} className={hint}>
            {words.emailHint}
          </p>
        </div>
      )}
      <p className="text-xs text-muted">{words.privacy}</p>
    </>
  );
}
