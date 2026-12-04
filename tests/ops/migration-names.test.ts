// Round 49 review P0-1: a later migration must never silently replace a function or a trigger that an earlier migration created. 0048 once
// reused holler_profiles_delete_feedback (0009's account-deletion trigger for holler_signal_feedback), so running it would have stopped
// Settings > Delete account from deleting a member's alert feedback. Every intended redefinition is listed below, with the files that
// define it, so a new one is a decision someone wrote down, never an accident.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const DIR = 'supabase/migrations';

/** kind:name -> the migration numbers allowed to define it, in order. The first is the original; the others replace it on purpose. */
const INTENDED: Readonly<Record<string, readonly string[]>> = {
  // The updated_at helper, hardened in 0002 (search_path).
  'function:holler_set_updated_at': ['0001', '0002'],
  // The billing guard and the trial stamp, widened each time the plans or the trial changed (0019 plans, 0028 and 0038 trial length).
  'function:holler_profiles_billing_guard': ['0004', '0019', '0028', '0038'],
  'function:holler_profiles_trial_from_stamp': ['0003', '0019', '0028', '0038'],
  'function:holler_trial_db_check': ['0028', '0038'],
  // Round 47: the reply guard also counts invite replies.
  'function:holler_request_replies_guard': ['0005', '0047'],
};

/** Every create (or create or replace) of a function or trigger, comments removed: kind:name -> migration numbers in file order. */
function definitions(files: { name: string; sql: string }[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const f of files) {
    const sql = f.sql.replace(/--[^\n]*/g, '');
    const re = /create\s+(?:or\s+replace\s+)?(function|trigger)\s+(?:if\s+not\s+exists\s+)?(?:public\.)?"?([a-z0-9_]+)/gi;
    for (const m of sql.matchAll(re)) {
      const key = `${m[1].toLowerCase()}:${m[2].toLowerCase()}`;
      const num = f.name.slice(0, 4);
      const list = out.get(key) ?? [];
      if (!list.includes(num)) list.push(num);
      out.set(key, list);
    }
  }
  return out;
}

function load(): { name: string; sql: string }[] {
  return readdirSync(DIR)
    .filter((n) => n.endsWith('.sql'))
    .sort()
    .map((name) => ({ name, sql: readFileSync(join(DIR, name), 'utf8') }));
}

describe('migration function and trigger names', () => {
  it('no migration redefines a function or trigger an earlier one created, unless it is listed as intended', () => {
    const clashes = [...definitions(load())]
      .filter(([, files]) => files.length > 1)
      .filter(([key, files]) => JSON.stringify(INTENDED[key] ?? []) !== JSON.stringify(files))
      .map(([key, files]) => `${key} in ${files.join(', ')}`);
    expect(clashes).toEqual([]);
  });
  it('every listed redefinition still exists as listed (the list cannot go stale)', () => {
    const defs = definitions(load());
    for (const [key, files] of Object.entries(INTENDED)) expect(defs.get(key), key).toEqual(files);
  });
  it('catches the 0048 mistake: a later file that reuses 0009 holler_profiles_delete_feedback fails', () => {
    const files = load().filter((f) => f.name.startsWith('0009'));
    files.push({ name: '0099_bad.sql', sql: 'create or replace function public.holler_profiles_delete_feedback() returns trigger as $$ begin return old; end $$ language plpgsql;\ncreate trigger holler_profiles_delete_feedback after delete on public.holler_profiles for each row execute function public.holler_profiles_delete_feedback();' });
    const defs = definitions(files);
    expect(defs.get('function:holler_profiles_delete_feedback')).toEqual(['0009', '0099']);
    expect(defs.get('trigger:holler_profiles_delete_feedback')).toEqual(['0009', '0099']);
  });
  it('0048 uses its own names', () => {
    const sql = readFileSync(join(DIR, '0048_holler_feedback.sql'), 'utf8').replace(/--[^\n]*/g, '');
    expect(sql).toContain('create or replace function public.holler_profiles_delete_site_feedback()');
    expect(sql).toContain('create trigger holler_profiles_delete_site_feedback');
    expect(sql).not.toMatch(/holler_profiles_delete_feedback\b/);
  });
});
