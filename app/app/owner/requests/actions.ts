'use server';

import { expireRequestPages } from '@/lib/requests/cache';
import { requestOwnerGate } from '@/lib/requests/owner-gate';
import type { OwnerResult } from '@/lib/requests/owner';

/**
 * Owner-only server actions for the request queue (round 47). Each asks the owner gate (HOLLER_REQUEST_ROUTING on and the signed-in id
 * equals HOLLER_OWNER_USER_ID) before it builds a database client or reads anything; anyone else gets "Not found." and nothing happens.
 */
export type OwnerActionState = (OwnerResult & { n: number }) | null;

const str = (v: FormDataEntryValue | null): string => (typeof v === 'string' ? v : '');
const NOT_FOUND = { ok: false as const, error: 'Not found.' };
const FAILED = { ok: false as const, error: 'Something went wrong. Nothing may have changed. Reload the page.' };

async function deps() {
  return (await import('@/lib/requests/deps')).requestDeps();
}

export async function markHandledAction(prev: OwnerActionState, form: FormData): Promise<OwnerActionState> {
  const n = (prev?.n ?? 0) + 1;
  if (!(await requestOwnerGate()).ok) return { ...NOT_FOUND, n };
  try {
    const { markHandled } = await import('@/lib/requests/owner');
    return { ...(await markHandled(await deps(), str(form.get('id')), str(form.get('note')).slice(0, 2000))), n };
  } catch {
    return { ...FAILED, n };
  }
}

export async function closeNoMatchAction(prev: OwnerActionState, form: FormData): Promise<OwnerActionState> {
  const n = (prev?.n ?? 0) + 1;
  if (!(await requestOwnerGate()).ok) return { ...NOT_FOUND, n };
  try {
    const { closeNoMatch } = await import('@/lib/requests/owner');
    const res = await closeNoMatch(await deps(), str(form.get('id')));
    if (res.ok) expireRequestPages();
    return { ...res, n };
  } catch {
    return { ...FAILED, n };
  }
}

export async function inviteAction(prev: OwnerActionState, form: FormData): Promise<OwnerActionState> {
  const n = (prev?.n ?? 0) + 1;
  if (!(await requestOwnerGate()).ok) return { ...NOT_FOUND, n };
  try {
    const { inviteBusiness } = await import('@/lib/requests/owner');
    return {
      ...(await inviteBusiness(await deps(), {
        id: str(form.get('id')),
        email: str(form.get('email')).slice(0, 300),
        name: str(form.get('name')).slice(0, 200),
        place: str(form.get('place')).slice(0, 200),
        lang: str(form.get('lang')),
        confirmed: str(form.get('confirm')) === 'on',
      })),
      n,
    };
  } catch {
    return { ...FAILED, n };
  }
}
