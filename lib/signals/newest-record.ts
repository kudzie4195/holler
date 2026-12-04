import { PROBATION_NOTE_PREFIX } from './probation-note';

/**
 * Round 37: a quiet probation source says WHY it is quiet. A scan_runs row with fetched 0 and no error cannot tell a feed with nothing new
 * from a feed that stopped publishing, or a query that matches nothing. So when a probation source's query returns no rows at all, ONE more
 * tiny request reads the newest date in the layer or dataset and the run leaves a probation note (shown as a Watch line by the owner email
 * and by GET /api/admin/sources, never as a failure):
 *   "probation note: arcgis-x: no rows in the last 14 days; the newest record in the layer is 2026-09-30"   (upstream stale)
 *   "probation note: arcgis-x: no rows in the last 14 days; the newest record in the layer is 2026-11-26"   (quiet window or a query that is too narrow)
 * The request names one date column and asks for one row; no value but a date is read, and only the day is kept. Probation sources only,
 * and only when time is left in the source's 12 s (callers check).
 */

/** Time left in a probation source's run below which the newest-record read is not made. */
export const NEWEST_MIN_LEFT_MS = 3_000;

/** The one-line note. `newest` is an ISO date or datetime, or null when it could not be read, or 'none' when the layer holds no record. */
export function quietNote(id: string, days: number, kind: 'layer' | 'dataset', newest: string | null | 'none', probeDays?: number): string {
  const day = newest && newest !== 'none' ? newest.slice(0, 10) : null;
  // Round 46: a bounded newest-record read (SocrataDataset.newestProbeDays) that found nothing says how far it looked.
  const tail = newest === 'none' && probeDays ? `the ${kind} holds no record in the last ${probeDays} days` : newest === 'none' ? `the ${kind} holds no record` : day && /^\d{4}-\d{2}-\d{2}$/.test(day) ? `the newest record in the ${kind} is ${day}` : `the newest record in the ${kind} could not be read`;
  return `${PROBATION_NOTE_PREFIX} ${id}: no rows in the last ${days} days; ${tail}`;
}

/** A probation note for "rows came back but none was kept". `why` is a few words from the adapter's own counts. */
export function keptNote(id: string, text: string): string {
  return `${PROBATION_NOTE_PREFIX} ${id}: ${text}`;
}
