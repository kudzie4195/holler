// Round 47 review D1-P2-6: vitest cannot run the 0047 SQL guards (tests/requests/fake-db.ts imitates them), so this pins the parts of the
// guard bodies that the reviewer's SQL mutants S1 to S3 removed. The real behaviour is checked on a scratch Postgres 16 by
// scripts/r47-sql-guard-check.sh (run in the r47 gates; log sql-guard-check.log).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const sql = readFileSync('supabase/migrations/0047_holler_requests_v2.sql', 'utf8');
function fnBody(name: string): string {
  const start = sql.indexOf(`create or replace function public.${name}()`);
  expect(start, name).toBeGreaterThan(-1);
  const open = sql.indexOf('$$', start);
  const close = sql.indexOf('$$;', open + 2);
  return sql.slice(open, close).replace(/\s+/g, ' ').toLowerCase();
}

describe('0047 reply guards', () => {
  const replies = fnBody('holler_request_replies_guard');
  const invites = fnBody('holler_request_invites_reply_guard');

  it('S1: the member reply guard counts invite replies under the parent row lock', () => {
    expect(replies).toMatch(/from public\.holler_requests r where r\.id = new\.request_id for update/);
    expect(replies).toMatch(/from public\.holler_request_invites i where i\.request_id = new\.request_id and i\.replied_at is not null/);
    expect(replies.indexOf('for update')).toBeLessThan(replies.indexOf('holler_request_invites'));
    expect(replies).toMatch(/if v_count >= 5 then raise exception 'holler_request_reply_cap'/);
  });

  it('S2 and S3: the invite guard locks the parent row, checks it is open, and counts both kinds (not itself)', () => {
    expect(invites).toMatch(/if new\.replied_at is null or old\.replied_at is not null then return new;/);
    expect(invites).toMatch(/from public\.holler_requests r where r\.id = new\.request_id for update/);
    expect(invites).toMatch(/v_status is distinct from 'open' or v_expires is null or v_expires <= now\(\) then raise exception 'holler_request_not_open'/);
    expect(invites).toMatch(/from public\.holler_request_replies x where x\.request_id = new\.request_id/);
    expect(invites).toMatch(/i\.replied_at is not null and i\.id <> new\.id/);
    expect(invites).toMatch(/if v_count >= 5 then raise exception 'holler_request_reply_cap'/);
  });

  it('the trigger fires before an update of replied_at; execute is revoked from the public roles', () => {
    expect(sql).toMatch(/create trigger holler_request_invites_reply_guard\s+before update of replied_at on public\.holler_request_invites\s+for each row execute function public\.holler_request_invites_reply_guard\(\);/);
    expect(sql).toMatch(/revoke all on function public\.holler_request_invites_reply_guard\(\) from public, anon, authenticated;/);
    expect(sql).toMatch(/revoke all on function public\.holler_request_replies_guard\(\) from public, anon, authenticated;/);
  });
});
