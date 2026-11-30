'use client';

import { useActionState } from 'react';
import { Button } from '@/components/button';
import { dismissInboxAction, type DismissState } from './actions';

/** One "Dismiss" button per draft: marks it dismissed (it stays in the counts, leaves the list on the next load). Owner only, checked on the server. */
export function DismissForm({ id, title }: { id: number; title: string }) {
  const [state, action, pending] = useActionState<DismissState, FormData>(dismissInboxAction, null);
  if (state?.ok) return <span className="text-sm font-medium text-success-ink">Dismissed</span>;
  return (
    <form action={action} className="flex flex-col items-start gap-1">
      <input type="hidden" name="inboxId" value={id} />
      <Button type="submit" size="sm" variant="secondary" disabled={pending} aria-label={`Dismiss ${title}`}>
        {pending ? 'Dismissing...' : 'Dismiss'}
      </Button>
      {state && !state.ok ? (
        <span role="alert" className="text-sm text-danger">
          {state.error}
        </span>
      ) : null}
    </form>
  );
}
