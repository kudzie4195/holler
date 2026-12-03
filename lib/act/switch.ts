import { switchOn } from '@/lib/build-switches';

/**
 * Round 44: HOLLER_ACT_ON_CARD, acting on a card (lib/act). Off unless 1, true, on or yes (any case). Server only: read at call time by the
 * feed page, the server actions, the notify and moat crons and the routes under app/api/act. No browser code reads it: the feed page decides
 * and passes the answer to the client as a prop (no INLINED_SWITCHES entry needed).
 */
export function actOnCardEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return switchOn(env.HOLLER_ACT_ON_CARD);
}
