import { HOLLER_REQUEST_SOURCE } from '@/lib/signals/request-visibility';

/**
 * Round 47 (HOLLER_REQUESTS_V2): a resident's request sorts first, in the feed and in the alert email. A stable move: the order inside
 * the requests and inside everything else is kept. The caps (5 replies a request, 10 a day per business) are untouched; this only orders.
 */
export function residentFirst<T>(rows: readonly T[], sourceOf: (row: T) => string | null | undefined): T[] {
  const asks: T[] = [];
  const rest: T[] = [];
  for (const r of rows) (sourceOf(r) === HOLLER_REQUEST_SOURCE ? asks : rest).push(r);
  return asks.length === 0 ? [...rows] : [...asks, ...rest];
}
