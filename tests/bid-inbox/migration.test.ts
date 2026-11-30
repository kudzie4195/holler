import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const sql = readFileSync('supabase/migrations/0042_holler_bid_inbox.sql', 'utf8');
const code = sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');

describe('migration 0042: the bid inbox tables', () => {
  it('is additive and idempotent: only create-if-not-exists, no drop, no data change', () => {
    expect(code).not.toMatch(/\bdrop\b/i);
    expect(code).not.toMatch(/\b(delete\s+from|truncate|insert\s+into|update\s+\w)/i);
    expect(code).not.toMatch(/alter\s+table\s+\S+\s+(drop|rename|alter)/i);
    for (const m of code.matchAll(/create\s+(table|index|unique index)\s+(?!if not exists)/gi)) throw new Error(`not idempotent: ${m[0]}`);
    expect((code.match(/create table if not exists/gi) ?? []).length).toBe(2);
  });

  it('touches only holler_ objects', () => {
    const created = [...code.matchAll(/create (?:unique )?(?:table|index) if not exists (?:public\.)?([a-z_0-9]+)/gi)].map((m) => m[1]);
    expect(created.length).toBeGreaterThanOrEqual(6);
    for (const c of created) expect(c).toMatch(/^holler_/);
    expect(code).not.toMatch(/create (extension|function|trigger|policy|role|schema)/i);
  });

  it('is service role only: RLS on, no policies, every privilege revoked from public, anon and authenticated', () => {
    for (const t of ['holler_bid_inbox', 'holler_bid_inbox_events']) {
      expect(code).toContain(`alter table public.${t} enable row level security`);
      expect(code).toContain(`revoke all on table public.${t} from public, anon, authenticated`);
      expect(code).toContain(`revoke all on sequence public.${t}_id_seq from public, anon, authenticated`);
      expect(code).toMatch(new RegExp(`grant select, insert, update, delete on table public\\.${t} to service_role`));
    }
    expect(code).not.toMatch(/\bpolicy\b/i);
    expect(code).not.toMatch(/grant[^;]*\bto\s+(anon|authenticated|public)\b/i);
  });

  it('stores the sender domain only, caps the raw text, and carries the fields of the spec', () => {
    expect(code).toContain("from_address !~ '[@<> ]'");
    expect(code).toMatch(/raw_len check \(raw_text is null or char_length\(raw_text\) <= 20100\)/);
    for (const col of ['received_at', 'from_address', 'subject', 'raw_text', 'matched_government', 'family', 'parse_status', 'draft_title', 'draft_agency', 'draft_due', 'draft_url', 'draft_place', 'published_record_id', 'auth_result', 'error']) {
      expect(code).toMatch(new RegExp(`\\b${col}\\b`));
    }
    expect(code).toContain("parse_status in ('parsed', 'partial', 'unparsed', 'duplicate', 'rejected', 'info', 'rejected_by_db')");
    expect(code).toContain("auth_result in ('pass', 'fail', 'unknown')");
  });

  it('has the unique rules the app relies on and no em-dash', () => {
    expect(code).toContain('unique (email_key, item_index)');
    expect(code).toMatch(/create unique index if not exists holler_bid_inbox_dedupe_idx[\s\S]*where dedupe_key is not null and parse_status <> 'duplicate'/);
    expect(sql).not.toContain('—');
  });
});
