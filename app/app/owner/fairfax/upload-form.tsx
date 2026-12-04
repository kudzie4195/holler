'use client';

import { useActionState, useState } from 'react';
import { Button } from '@/components/button';
import { Notice } from '@/components/notice';
import { FAIRFAX_ERROR_TEXT, FAIRFAX_MAX_CHARS } from '@/lib/signals/fairfax-upload-text';
import { fairfaxUploadAction, type FairfaxState } from './actions';

const OTHER_ERRORS: Record<string, string> = {
  not_found: 'Not found.',
  samples_missing: 'The samples table is missing: apply migration 0032 first.',
  db_failed: 'Saving failed. Nothing was half saved; try again.',
};

function errorText(s: Extract<NonNullable<FairfaxState>, { ok: false }>): string {
  const base = (FAIRFAX_ERROR_TEXT as Record<string, string>)[s.error] ?? OTHER_ERRORS[s.error] ?? 'Something went wrong.';
  const missing = 'missing' in s && s.missing?.length ? ` ${s.missing.join('; ')}.` : '';
  return `${base}${missing}`;
}

export function FairfaxForm() {
  const [state, action, pending] = useActionState<FairfaxState, FormData>(fairfaxUploadAction, null);
  const [text, setText] = useState('');
  const [fileName, setFileName] = useState('');
  const [readError, setReadError] = useState<string | null>(null);

  async function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    setReadError(null);
    const f = e.target.files?.[0];
    if (!f) return;
    setFileName(f.name);
    if (f.size > FAIRFAX_MAX_CHARS) {
      setText('');
      setReadError(FAIRFAX_ERROR_TEXT.too_big);
      return;
    }
    try {
      setText(await f.text());
    } catch {
      setText('');
      setReadError('That file could not be read.');
    }
  }

  return (
    <form action={action} className="mt-8 flex flex-col gap-5">
      <div className="flex flex-col gap-1.5">
        <label htmlFor="fairfax-file" className="text-sm font-semibold text-ink">
          Weekly permit export (CSV)
        </label>
        <input id="fairfax-file" type="file" accept=".csv,text/csv" onChange={onFile} className="text-sm" />
        {fileName ? <p className="text-sm text-muted">{fileName}</p> : null}
      </div>
      <input type="hidden" name="csv" value={text} />
      {readError ? (
        <Notice tone="danger" role="alert">
          {readError}
        </Notice>
      ) : null}
      <div className="flex flex-wrap gap-3">
        <Button type="submit" name="intent" value="check" variant="secondary" disabled={pending || !text}>
          {pending ? 'Working...' : 'Check file'}
        </Button>
        <Button type="submit" name="intent" value="save" disabled={pending || !text}>
          Save to samples
        </Button>
      </div>
      {state && !state.ok ? (
        <Notice tone="danger" role="alert">
          {errorText(state)}
        </Notice>
      ) : null}
      {state && state.ok ? (
        <div aria-live="polite">
          <Notice tone={state.saved === null ? 'info' : 'success'} role="status">
            {state.saved === null ? 'Check only: nothing has been saved. ' : `Saved ${state.saved} new sample${state.saved === 1 ? '' : 's'} (a permit already saved is not saved twice). `}
            {state.rows} rows read: {state.kept} kept ({state.building} building permits with an exact address), {state.duplicates} repeated
            permit numbers, {state.noTrade} with no trade Holler serves, {state.unreadable} without a readable permit number or date.
          </Notice>
          {state.preview.length ? (
            <div className="mt-4 overflow-x-auto">
              <table className="w-full border-collapse text-left text-sm">
                <caption className="sr-only">First records from the file</caption>
                <thead>
                  <tr className="border-b border-line">
                    <th scope="col" className="py-2 pr-3">Permit</th>
                    <th scope="col" className="py-2 pr-3">Title</th>
                    <th scope="col" className="py-2 pr-3">Summary</th>
                    <th scope="col" className="py-2 pr-3">Trades</th>
                  </tr>
                </thead>
                <tbody>
                  {state.preview.map((r) => (
                    <tr key={r.id} className="border-b border-line align-top">
                      <td className="py-2 pr-3 font-mono">{r.id}</td>
                      <td className="py-2 pr-3">{r.title}</td>
                      <td className="py-2 pr-3">{r.summary ?? ''}</td>
                      <td className="py-2 pr-3">{r.trades.join(', ')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </div>
      ) : null}
    </form>
  );
}
