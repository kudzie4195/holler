import { isStageNote } from './stage';

/**
 * Round 19 coverage (review P2-F): a note a probation source leaves on its scan_runs row when it worked but the owner must know something
 * (a full page of rows: older rows in the window were not read). Like a stage-query note it is NOT a failure: the source-state rules, the
 * owner monitor and the health email read it as a note (isRunNote), and GET /api/admin/sources shows it as the check state `row_cap`.
 */
export const PROBATION_NOTE_PREFIX = 'probation note:';

export const isProbationNote = (e: unknown): boolean => typeof e === 'string' && e.trim().toLowerCase().startsWith(PROBATION_NOTE_PREFIX);

/**
 * Round 46: the same kind of note from a LIVE source that keeps its run notes (Adapter.keepsRunNote, socrata-nyc-hpd-heat while
 * HOLLER_NYC_HEAT_LIVE is on), so a live feed's row cap is no longer labelled "probation note". Read everywhere a probation note is.
 */
export const RUN_NOTE_PREFIX = 'run note:';

export const isLiveRunNote = (e: unknown): boolean => typeof e === 'string' && e.trim().toLowerCase().startsWith(RUN_NOTE_PREFIX);

/** The note prefix a source writes: "probation note:" on probation, "run note:" when live. */
export const notePrefixFor = (probation: boolean | undefined): string => (probation ? PROBATION_NOTE_PREFIX : RUN_NOTE_PREFIX);

/** A scan_runs.error value that is a note, not a failure: a stage-query note, a probation note or a live source's run note. */
export const isRunNote = (e: unknown): boolean => isStageNote(e) || isProbationNote(e) || isLiveRunNote(e);
