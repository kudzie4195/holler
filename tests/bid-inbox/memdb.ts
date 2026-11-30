/* eslint-disable @typescript-eslint/no-explicit-any */
// In-memory stand-in for the slice of the Supabase query builder the bid inbox uses (insert, select with counts, update with select,
// delete, eq, neq, in, gte, not is null, order, limit, range). It applies the migration's column defaults and its unique rules
// (holler_bid_inbox_email_item_key, holler_bid_inbox_dedupe_idx) AND every CHECK constraint, NOT NULL and the text rules Postgres applies
// (no NUL, no lone surrogate), so the app is exercised against the same refusals the real table gives (review P1-2: the old double
// enforced only the unique rules, so a 932-character link and a 304-character domain went unnoticed).
type Row = Record<string, any>;

export class MemDb {
  tables: Record<string, Row[]> = {};
  private seq: Record<string, number> = {};
  failOn: Record<string, string> = {};
  now: () => Date = () => new Date();
  calls: string[] = [];
  /** Runs once before the next insert into any table: another request writing between this one's read and write. */
  beforeInsert: (() => void) | null = null;
  /** A test-only refusal: any row for which this returns an error is refused with it (the whole statement fails, as in Postgres). */
  refuseWhen: ((row: Row) => { code: string; message: string } | null) | null = null;

  from(table: string) {
    this.tables[table] ??= [];
    return new Q(this, table);
  }
  nextId(t: string) {
    this.seq[t] = (this.seq[t] ?? 0) + 1;
    return this.seq[t];
  }
}

const len = (v: unknown) => (typeof v === 'string' ? [...v].length : 0);
// Postgres refuses NUL in text and a lone surrogate in text (here: any string field of a row).
const BAD_TEXT = /\u0000|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

/** The constraints of migration 0042. Returns the PostgREST-style error, or null. */
export function inboxViolation(table: string, r: Row): { code: string; message: string } | null {
  for (const [k, v] of Object.entries(r)) if (typeof v === 'string' && BAD_TEXT.test(v)) return { code: '22P05', message: `unsupported Unicode escape sequence in column "${k}"` };
  const check = (name: string) => ({ code: '23514', message: `new row for relation "${table}" violates check constraint "${name}"` });
  if (table === 'holler_bid_inbox') {
    if (r.email_key == null) return { code: '23502', message: 'null value in column "email_key" violates not-null constraint' };
    if (r.parse_status == null) return { code: '23502', message: 'null value in column "parse_status" violates not-null constraint' };
    if (!['parsed', 'partial', 'unparsed', 'duplicate', 'rejected', 'info', 'rejected_by_db'].includes(r.parse_status)) return check('holler_bid_inbox_parse_status_check');
    if (!['pass', 'fail', 'unknown'].includes(r.auth_result ?? 'unknown')) return check('holler_bid_inbox_auth_result_check');
    if (!['new', 'published', 'dismissed'].includes(r.state ?? 'new')) return check('holler_bid_inbox_state_check');
    if (!['matched', 'ambiguous', 'unmatched'].includes(r.match_status ?? 'unmatched')) return check('holler_bid_inbox_match_status_check');
    if (r.from_address != null && (/[@<> ]/.test(r.from_address) || len(r.from_address) > 255)) return check('holler_bid_inbox_from_domain_only');
    if (r.raw_text != null && len(r.raw_text) > 20100) return check('holler_bid_inbox_raw_len');
    if (r.subject != null && len(r.subject) > 320) return check('holler_bid_inbox_subject_len');
    if (r.error != null && len(r.error) > 1200) return check('holler_bid_inbox_error_len');
    if (len(r.draft_title) > 300 || len(r.draft_agency) > 200 || len(r.draft_due) > 40 || len(r.draft_url) > 600 || len(r.draft_place) > 80 || len(r.draft_solicitation) > 80) return check('holler_bid_inbox_draft_len');
  } else if (table === 'holler_bid_inbox_events') {
    if (!['bad_signature', 'too_big', 'rate_limited', 'bad_json', 'fetch_failed', 'db_failed', 'not_configured', 'bad_event'].includes(r.kind)) return check('holler_bid_inbox_events_kind_check');
    if (r.detail != null && len(r.detail) > 200) return check('holler_bid_inbox_events_detail_len');
  }
  return null;
}

const INBOX_DEFAULTS = (db: MemDb): Row => ({ received_at: db.now().toISOString(), item_index: 0, match_status: 'unmatched', auth_result: 'unknown', state: 'new', published_record_id: null, duplicate_of: null, dedupe_key: null });

class Q implements PromiseLike<any> {
  private op: 'select' | 'insert' | 'upsert' | 'update' | 'delete' = 'select';
  private conflictCols: string[] = [];
  private filters: Array<(r: Row) => boolean> = [];
  private orders: Array<{ c: string; asc: boolean }> = [];
  private lim: number | null = null;
  private from_ = 0;
  private to_ = 999;
  private payload: any = null;
  private count = false;
  private head = false;
  private ret = false;
  private cols = '*';
  constructor(private db: MemDb, private table: string) {}

  select(cols?: string, o?: { count?: string; head?: boolean }) {
    if (this.op !== 'select') this.ret = true;
    else this.cols = cols ?? '*';
    if (o?.count) this.count = true;
    if (o?.head) this.head = true;
    return this;
  }
  insert(rows: Row | Row[]) { this.op = 'insert'; this.payload = Array.isArray(rows) ? rows : [rows]; return this; }
  upsert(rows: Row | Row[], o: { onConflict?: string } = {}) { this.op = 'upsert'; this.payload = Array.isArray(rows) ? rows : [rows]; this.conflictCols = (o.onConflict ?? 'id').split(',').map((x) => x.trim()); return this; }
  is(c: string, v: any) { this.filters.push((r) => (v === null ? r[c] == null : r[c] === v)); return this; }
  update(p: Row) { this.op = 'update'; this.payload = p; return this; }
  delete() { this.op = 'delete'; return this; }
  eq(c: string, v: any) { this.filters.push((r) => r[c] === v); return this; }
  neq(c: string, v: any) { this.filters.push((r) => r[c] !== v); return this; }
  in(c: string, vs: any[]) { this.filters.push((r) => vs.includes(r[c])); return this; }
  gte(c: string, v: any) { this.filters.push((r) => r[c] != null && r[c] >= v); return this; }
  gt(c: string, v: any) { this.filters.push((r) => r[c] != null && r[c] > v); return this; }
  not(c: string, op: string, v: any) { this.filters.push((r) => (op === 'is' && v === null ? r[c] != null : r[c] !== v)); return this; }
  order(c: string, o: { ascending?: boolean } = {}) { this.orders.push({ c, asc: o.ascending !== false }); return this; }
  limit(n: number) { this.lim = n; return this; }
  range(a: number, b: number) { this.from_ = a; this.to_ = b; return this; }
  then<A = any, B = never>(f?: ((v: any) => A | PromiseLike<A>) | null, r?: ((e: any) => B | PromiseLike<B>) | null) {
    return Promise.resolve(this.run()).then(f, r);
  }

  private pick(r: Row): Row {
    if (this.cols === '*' || this.cols.includes(':')) return { ...r };
    const out: Row = {};
    for (const c of this.cols.split(',').map((x) => x.trim())) out[c] = r[c];
    return out;
  }

  private run() {
    const t = this.db.tables[this.table];
    this.db.calls.push(`${this.table}.${this.op}`);
    const failure = this.db.failOn[`${this.table}.${this.op}`];
    if (failure) return { data: null, error: { message: failure }, count: null };
    const match = () => t.filter((r) => this.filters.every((f) => f(r)));
    if (this.op === 'select') {
      let rows = match();
      for (const { c, asc } of [...this.orders].reverse()) rows = [...rows].sort((a, b) => (a[c] === b[c] ? 0 : (a[c] > b[c] ? 1 : -1) * (asc ? 1 : -1)));
      const total = rows.length;
      rows = rows.slice(this.from_, this.to_ + 1);
      if (this.lim !== null) rows = rows.slice(0, this.lim);
      return { data: this.head ? null : rows.map((r) => this.pick(r)), error: null, count: this.count ? total : null };
    }
    if (this.op === 'insert') {
      const hook = this.db.beforeInsert;
      this.db.beforeInsert = null;
      hook?.();
      const added: Row[] = [];
      for (const p of this.payload as Row[]) {
        const row: Row = this.table === 'holler_bid_inbox' ? { ...INBOX_DEFAULTS(this.db), ...p } : { at: this.db.now().toISOString(), ...p };
        const bad = inboxViolation(this.table, row) ?? this.db.refuseWhen?.(row) ?? null;
        if (bad) return { data: null, error: bad };
        if (this.table === 'holler_bid_inbox') {
          if (t.concat(added).some((x) => x.email_key === row.email_key && x.item_index === row.item_index)) return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "holler_bid_inbox_email_item_key"' } };
          if (row.dedupe_key && row.parse_status !== 'duplicate' && t.concat(added).some((x) => x.dedupe_key === row.dedupe_key && x.parse_status !== 'duplicate')) {
            return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "holler_bid_inbox_dedupe_idx"' } };
          }
        }
        added.push({ id: this.db.nextId(this.table), ...row });
      }
      t.push(...added);
      return { data: this.ret ? added : null, error: null };
    }
    if (this.op === 'upsert') {
      // One statement: all rows are checked first, then each replaces the row with the same conflict columns or is added.
      const staged: Row[] = [];
      for (const p of this.payload as Row[]) {
        const row: Row = this.table === 'holler_bid_inbox' ? { ...INBOX_DEFAULTS(this.db), ...p } : { at: this.db.now().toISOString(), ...p };
        const bad = inboxViolation(this.table, row) ?? this.db.refuseWhen?.(row) ?? null;
        if (bad) return { data: null, error: bad };
        if (this.table === 'holler_bid_inbox' && row.dedupe_key && row.parse_status !== 'duplicate' && t.some((x) => x.dedupe_key === row.dedupe_key && x.parse_status !== 'duplicate' && !this.conflictCols.every((c) => x[c] === row[c]))) {
          return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "holler_bid_inbox_dedupe_idx"' } };
        }
        staged.push(row);
      }
      for (const row of staged) {
        const have = t.find((x) => this.conflictCols.every((c) => x[c] === row[c]));
        if (have) Object.assign(have, row, { id: have.id });
        else t.push({ id: this.db.nextId(this.table), ...row });
      }
      return { data: null, error: null };
    }
    if (this.op === 'update') {
      const m = match();
      for (const r of m) {
        const bad = inboxViolation(this.table, { ...r, ...this.payload });
        if (bad) return { data: null, error: bad };
      }
      for (const r of m) Object.assign(r, this.payload);
      return { data: this.ret ? m.map((r) => ({ ...r })) : null, error: null };
    }
    const m = new Set(match());
    this.db.tables[this.table] = t.filter((r) => !m.has(r));
    return { data: null, error: null };
  }
}
