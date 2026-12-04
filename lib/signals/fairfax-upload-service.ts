import { parseFairfaxCsv, FAIRFAX_SOURCE, type FairfaxResult } from './fairfax-upload';
import { SAMPLE_CAP, SamplesMissingError, storeSourceSamples } from './samples';
import { r48SwitchOn, R48_FLAGS } from './r48-switches';
import type { Db } from './store';

/**
 * Round 48: the owner's Fairfax CSV upload, gate first (the same owner rule as the hand-added bid pages: HOLLER_MANUAL_BIDS_ENABLED and
 * the signed-in user id equal to HOLLER_OWNER_USER_ID, read on the server), then HOLLER_FAIRFAX_UPLOAD_ENABLED. "check" reads the file and
 * writes nothing; "save" stores every kept record in holler_source_samples (ON PROBATION: never a member card), in chunks of SAMPLE_CAP.
 * The database client is built only after the gate. Dependencies are passed in, so tests run it without a server.
 */

export interface FairfaxDeps {
  gate: () => Promise<{ ok: boolean }>;
  db: () => Db;
  now: () => Date;
  switchOn?: () => boolean;
}

export type FairfaxOutcome =
  | { ok: false; error: 'not_found' | 'samples_missing' | 'db_failed' }
  | { ok: false; error: Exclude<FairfaxResult, { ok: true }>['error']; missing?: string[] }
  | {
      ok: true;
      saved: number | null;
      rows: number;
      kept: number;
      duplicates: number;
      noTrade: number;
      unreadable: number;
      building: number;
      /** First few records as the owner will see them in the samples (title and summary only). */
      preview: Array<{ id: string; title: string; summary: string | null; trades: string[] }>;
    };

export const fairfaxUploadOn = () => r48SwitchOn(R48_FLAGS.fairfaxUpload);

export async function runFairfaxUpload(deps: FairfaxDeps, text: string, intent: 'check' | 'save'): Promise<FairfaxOutcome> {
  if (!(deps.switchOn ?? fairfaxUploadOn)()) return { ok: false, error: 'not_found' };
  const gate = await deps.gate();
  if (!gate.ok) return { ok: false, error: 'not_found' };
  const r = parseFairfaxCsv(text);
  if (!r.ok) return r;
  const base = {
    ok: true as const,
    rows: r.rows,
    kept: r.kept,
    duplicates: r.duplicates,
    noTrade: r.noTrade,
    unreadable: r.unreadable,
    building: r.building,
    preview: r.items.slice(0, 10).map((it) => ({ id: it.externalId, title: it.title, summary: it.summary ?? null, trades: it.categories })),
  };
  if (intent === 'check') return { ...base, saved: null };
  try {
    const db = deps.db();
    let saved = 0;
    for (let i = 0; i < r.items.length; i += SAMPLE_CAP) saved += await storeSourceSamples(db, FAIRFAX_SOURCE, r.items.slice(i, i + SAMPLE_CAP), deps.now());
    return { ...base, saved };
  } catch (e) {
    return { ok: false, error: e instanceof SamplesMissingError ? 'samples_missing' : 'db_failed' };
  }
}
