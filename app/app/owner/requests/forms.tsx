'use client';

import { useActionState, useId } from 'react';
import { Button } from '@/components/button';
import { controlClasses } from '@/components/field';
import { Input } from '@/components/input';
import { closeNoMatchAction, inviteAction, markHandledAction, type OwnerActionState } from './actions';

/** Round 47: the owner's three actions on one queued request. Owner only, checked on the server in every action. English only. */

function Result({ state }: { state: OwnerActionState }) {
  if (!state) return null;
  return state.ok ? (
    <p role="status" className="text-sm font-medium text-success-ink">
      {state.message}
    </p>
  ) : (
    <p role="alert" className="text-sm font-medium text-danger">
      {state.error}
    </p>
  );
}

export function HandledForm({ id }: { id: string }) {
  const [state, action, pending] = useActionState<OwnerActionState, FormData>(markHandledAction, null);
  const noteId = useId();
  if (state?.ok) return <Result state={state} />;
  return (
    <form action={action} className="flex flex-col gap-2">
      <input type="hidden" name="id" value={id} />
      <label htmlFor={noteId} className="text-sm font-semibold text-ink">
        Note (only you see it, up to 500 characters)
      </label>
      <textarea id={noteId} name="note" rows={2} maxLength={500} className={`${controlClasses} resize-y py-2`} />
      <div>
        <Button type="submit" size="sm" variant="secondary" disabled={pending}>
          {pending ? 'Saving...' : 'Mark handled'}
        </Button>
      </div>
      <Result state={state} />
    </form>
  );
}

export function NoMatchForm({ id }: { id: string }) {
  const [state, action, pending] = useActionState<OwnerActionState, FormData>(closeNoMatchAction, null);
  if (state?.ok) return <Result state={state} />;
  return (
    <form action={action} className="flex flex-col gap-2">
      <input type="hidden" name="id" value={id} />
      <p className="text-sm text-muted">Emails the resident that no business was found, then closes it. Their email address and description are deleted.</p>
      <div>
        <Button type="submit" size="sm" variant="secondary" disabled={pending}>
          {pending ? 'Closing...' : 'Close as no match'}
        </Button>
      </div>
      <Result state={state} />
    </form>
  );
}

export function InviteForm({ id, name = '', place = '' }: { id: string; name?: string; place?: string }) {
  const [state, action, pending] = useActionState<OwnerActionState, FormData>(inviteAction, null);
  const base = useId();
  return (
    <form action={action} key={state?.ok ? `sent-${state.n}` : 'form'} className="flex flex-col gap-3">
      <input type="hidden" name="id" value={id} />
      <Input id={`${base}-name`} name="name" label="Business name" required maxLength={80} defaultValue={name} />
      <Input id={`${base}-place`} name="place" label="Business city (optional)" maxLength={80} defaultValue={place} />
      <Input id={`${base}-email`} name="email" type="email" label="Business email" required maxLength={254} hint="A business address you found on its own site. Never a person's private address." />
      <label htmlFor={`${base}-lang`} className="text-sm font-semibold text-ink">
        Email language
      </label>
      <select id={`${base}-lang`} name="lang" defaultValue="en" className={controlClasses}>
        <option value="en">English</option>
        <option value="es">Español</option>
      </select>
      <label className="flex min-h-11 items-start gap-3 text-sm text-ink">
        <input type="checkbox" name="confirm" required className="mt-0.5 h-5 w-5 shrink-0 accent-brand" />
        <span>Send one email to this business. Holler never emails this address again for this request.</span>
      </label>
      <div>
        <Button type="submit" size="sm" disabled={pending}>
          {pending ? 'Sending...' : 'Invite this business'}
        </Button>
      </div>
      <Result state={state} />
    </form>
  );
}
