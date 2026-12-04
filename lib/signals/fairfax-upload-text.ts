/** Round 48: the Fairfax upload's limits and refusal words, client-safe (no import), for the owner page's form. */

/** Biggest file accepted (characters): the weekly export is a few hundred rows. */
export const FAIRFAX_MAX_CHARS = 900_000;
/** Most data rows read from one file. */
export const FAIRFAX_MAX_ROWS = 5000;

/** Plain words for a refusal, shown on the owner page. */
export const FAIRFAX_ERROR_TEXT = {
  empty: 'The file is empty.',
  too_big: 'The file is too big (more than 900,000 characters). Export one week at a time.',
  too_many_rows: `The file has more than ${FAIRFAX_MAX_ROWS} rows. Export one week at a time.`,
  not_csv: 'This does not look like a CSV export: it needs a header row and at least one row of permits.',
  bad_quotes: 'The quotes in this file are broken (a quoted cell never closes, or text follows a closing quote), so its rows cannot be read safely. Export the file again.',
  missing_columns: 'This is not the expected Fairfax permit export. These columns are missing:',
} as const;
