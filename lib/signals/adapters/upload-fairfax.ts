import type { Adapter, AdapterContext, SignalInput } from '@/lib/signals/types';
import { R48_FLAGS, r48Reader } from '@/lib/signals/r48-switches';
import { PROBATION_NOTE_PREFIX } from '@/lib/signals/probation-note';
import { FAIRFAX_MAX_ROWS, FAIRFAX_PORTAL, FAIRFAX_SOURCE } from '@/lib/signals/fairfax-upload';

/**
 * Round 48: the source of the owner's weekly Fairfax County permit CSV (lib/signals/fairfax-upload.ts, page /app/owner/fairfax). Nothing is
 * requested from any host: the rows arrive by upload. While HOLLER_FAIRFAX_UPLOAD_ENABLED is on, each scan reads back the records the owner
 * uploaded in the last UPLOAD_WINDOW_DAYS days (holler_source_samples, service role) and returns them, so the source has a health row,
 * a newest record and a scan run like every probation source, and the health email lists it under probation. On probation the scan
 * stores them as samples again (a duplicate is ignored), so nothing changes. At promotion (remove `probation: true`) the same read puts
 * them in holler_signals. A week with no upload reads as "no rows in the last 8 days" in the health report.
 */

export const UPLOAD_WINDOW_DAYS = 8;
/** Review P2: one upload may hold FAIRFAX_MAX_ROWS rows, so the read-back pages through all of them. */
const PAGE = 1000;
export const READ_LIMIT = FAIRFAX_MAX_ROWS;

type Db = NonNullable<AdapterContext['db']>;

export async function readUploadedFairfax(db: Db, now: Date): Promise<{ rows: SignalInput[]; error?: string }> {
  const since = new Date(now.getTime() - UPLOAD_WINDOW_DAYS * 86_400_000).toISOString();
  const rows: SignalInput[] = [];
  for (let from = 0; from < READ_LIMIT; from += PAGE) {
    const { data, error } = await db
      .from('holler_source_samples')
      .select('row')
      .eq('source', FAIRFAX_SOURCE)
      .gte('fetched_at', since)
      .order('fetched_at', { ascending: false })
      .order('external_id', { ascending: true })
      .range(from, Math.min(from + PAGE, READ_LIMIT) - 1);
    if (error) return { rows: [], error: error.message };
    const page = (data ?? []) as Array<{ row: unknown }>;
    for (const r of page) {
      const s = r.row;
      if (s && typeof s === 'object' && (s as SignalInput).source === FAIRFAX_SOURCE) rows.push(s as SignalInput);
    }
    if (page.length < PAGE) break;
  }
  return { rows };
}

export function buildFairfaxUploadAdapter(): Adapter {
  return {
    id: FAIRFAX_SOURCE,
    label: 'Fairfax County permit portal: weekly permit export',
    kind: 'permit',
    cadenceMinutes: 1440,
    probation: true,
    access: 'owner-upload',
    sourceUrl: FAIRFAX_PORTAL,
    enabled: r48Reader(R48_FLAGS.fairfaxUpload),
    flag: R48_FLAGS.fairfaxUpload,
    async fetch(ctx: AdapterContext): Promise<SignalInput[]> {
      const now = ctx.now ?? new Date();
      if (!ctx.db) {
        ctx.log(`${PROBATION_NOTE_PREFIX} ${FAIRFAX_SOURCE}: rows come from the owner's upload; nothing to read on a dry run`);
        return [];
      }
      try {
        const got = await readUploadedFairfax(ctx.db, now);
        if (got.error) {
          ctx.log(`error: ${FAIRFAX_SOURCE}: could not read the uploaded rows (${got.error.slice(0, 120)})`);
          return [];
        }
        if (got.rows.length === 0) ctx.log(`${PROBATION_NOTE_PREFIX} ${FAIRFAX_SOURCE}: no rows in the last ${UPLOAD_WINDOW_DAYS} days; no upload this week`);
        return got.rows;
      } catch (e) {
        ctx.log(`error: ${FAIRFAX_SOURCE}: ${e instanceof Error ? e.message : String(e)}`);
        return [];
      }
    },
  };
}

export const adapters: Adapter[] = [buildFairfaxUploadAdapter()];
