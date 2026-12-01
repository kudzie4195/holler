/* eslint-disable @typescript-eslint/no-explicit-any */
// An in-memory stand-in for the Supabase admin client (PostgREST filters applied at read and write time) for the round 38 tests.
// Supports exactly the calls lib/trial-wait and the routes make: select / insert / upsert / update / delete with eq, in, is, gt, gte, lt, or,
// order, limit, maybeSingle and select-after-update, plus auth.admin.getUserById / updateUserById.

type Row = Record<string, any>;
export interface FakeWorld {
  tables: Record<string, Row[]>;
  users: Record<string, { email: string | null; app_metadata: Record<string, any> }>;
  /** Count of write calls per table, to prove "no write". */
  writes: Record<string, number>;
  /** Make the next calls on this table fail: { table, op } -> error. */
  fail: { table: string; op: 'select' | 'insert' | 'upsert' | 'update' | 'delete'; code?: string; message?: string }[];
  authFail: boolean;
  /** Column defaults a real table fills in (a nullable column that is not sent reads back as null, not undefined). */
  defaults: Record<string, Row>;
}

export function newWorld(): FakeWorld {
  return {
    tables: {}, users: {}, writes: {}, fail: [], authFail: false,
    defaults: { holler_trial_waiting: { cell: null, welcome_sent_at: null, started_at: null, live_sent_at: null, waiting_since: '2026-12-01T00:00:00.000Z' } },
  };
}

function cmp(a: any, b: any): number {
  const na = Date.parse(a);
  const nb = Date.parse(b);
  if (Number.isFinite(na) && Number.isFinite(nb) && typeof a === 'string' && typeof b === 'string') return na - nb;
  return a < b ? -1 : a > b ? 1 : 0;
}

function leaf(expr: string): (r: Row) => boolean {
  const m = /^([a-z_]+)\.(is|eq|gte|gt|lt)\.(.*)$/.exec(expr);
  if (!m) throw new Error(`fake-db: cannot parse filter ${expr}`);
  const [, col, op, val] = m;
  return (r) => {
    const v = r[col] ?? null;
    if (op === 'is') return val === 'null' ? v === null : String(v) === val;
    if (op === 'eq') return String(v) === val;
    if (v === null) return false;
    if (op === 'gte') return cmp(v, val) >= 0;
    if (op === 'gt') return cmp(v, val) > 0;
    return cmp(v, val) < 0;
  };
}

function splitTop(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of s) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

function orTest(s: string): (r: Row) => boolean {
  const parts = splitTop(s).map((p) => {
    const a = /^and\((.*)\)$/.exec(p);
    if (a) {
      const subs = splitTop(a[1]).map(leaf);
      return (r: Row) => subs.every((f) => f(r));
    }
    return leaf(p);
  });
  return (r) => parts.some((f) => f(r));
}

export function adminOf(w: FakeWorld): any {
  const table = (name: string): Row[] => (w.tables[name] ??= []);
  const failFor = (name: string, op: string) => w.fail.find((f) => f.table === name && f.op === op);
  return {
    auth: {
      admin: {
        getUserById: async (id: string) => {
          if (w.authFail) return { data: null, error: { message: 'auth down' } };
          const u = w.users[id];
          return u ? { data: { user: { id, email: u.email, app_metadata: { ...u.app_metadata } } }, error: null } : { data: null, error: { message: 'not found' } };
        },
        updateUserById: async (id: string, p: { app_metadata?: Record<string, any> }) => {
          if (w.authFail) return { error: { message: 'auth down' } };
          const u = w.users[id];
          if (!u) return { error: { message: 'not found' } };
          Object.assign(u.app_metadata, p.app_metadata ?? {});
          w.writes.auth = (w.writes.auth ?? 0) + 1;
          return { error: null };
        },
      },
    },
    from: (name: string) => {
      let op: 'select' | 'insert' | 'upsert' | 'update' | 'delete' = 'select';
      let payload: any = null;
      let upsertOpts: any = null;
      let selectAfter = false;
      const tests: ((r: Row) => boolean)[] = [];
      let orderBy: { col: string; asc: boolean } | null = null;
      let lim = Infinity;
      let off = 0;
      let single = false;
      const q: any = {
        select: () => {
          if (op !== 'select') selectAfter = true;
          return q;
        },
        insert: (p: any) => ((op = 'insert'), (payload = p), q),
        upsert: (p: any, o: any) => ((op = 'upsert'), (payload = p), (upsertOpts = o), q),
        update: (p: any) => ((op = 'update'), (payload = p), q),
        delete: () => ((op = 'delete'), q),
        eq: (k: string, v: any) => (tests.push((r) => String(r[k] ?? null) === String(v)), q),
        in: (k: string, vs: any[]) => (tests.push((r) => vs.includes(r[k])), q),
        is: (k: string, v: any) => (tests.push((r) => (r[k] ?? null) === v), q),
        gt: (k: string, v: any) => (tests.push((r) => r[k] != null && cmp(r[k], v) > 0), q),
        gte: (k: string, v: any) => (tests.push((r) => r[k] != null && cmp(r[k], v) >= 0), q),
        lt: (k: string, v: any) => (tests.push((r) => r[k] != null && cmp(r[k], v) < 0), q),
        or: (s: string) => (tests.push(orTest(s)), q),
        order: (col: string, o: { ascending?: boolean } = {}) => ((orderBy = { col, asc: o.ascending !== false }), q),
        limit: (n: number) => ((lim = n), q),
        range: (a: number, b: number) => ((off = a), (lim = b - a + 1), q),
        maybeSingle: () => ((single = true), q),
        then: (res: (v: any) => any, rej?: (e: any) => any) => {
          const f = failFor(name, op);
          if (f) return Promise.resolve({ data: null, error: { code: f.code ?? 'XX000', message: f.message ?? 'fail' } }).then(res, rej);
          const rows = table(name);
          let result: any = { data: null, error: null };
          if (op === 'select') {
            let hit = rows.filter((r) => tests.every((t) => t(r)));
            if (orderBy) hit = [...hit].sort((a, b) => (orderBy!.asc ? 1 : -1) * cmp(a[orderBy!.col], b[orderBy!.col]));
            hit = hit.slice(off, off + lim).map((r) => ({ ...r }));
            result = { data: single ? (hit[0] ?? null) : hit, error: null };
          } else {
            w.writes[name] = (w.writes[name] ?? 0) + 1;
            if (op === 'insert') {
              for (const p of Array.isArray(payload) ? payload : [payload]) rows.push({ ...(w.defaults[name] ?? {}), ...p });
              result = { data: null, error: null };
            } else if (op === 'upsert') {
              const key = String(upsertOpts?.onConflict ?? 'user_id').split(',');
              for (const p of Array.isArray(payload) ? payload : [payload]) {
                const i = rows.findIndex((r) => key.every((k) => r[k] === p[k]));
                if (i >= 0) {
                  if (!upsertOpts?.ignoreDuplicates) Object.assign(rows[i], p);
                } else rows.push({ ...(w.defaults[name] ?? {}), ...p });
              }
              result = { data: null, error: null };
            } else if (op === 'update') {
              const hit = rows.filter((r) => tests.every((t) => t(r)));
              for (const r of hit) Object.assign(r, payload);
              result = { data: selectAfter ? hit.map((r) => ({ ...r })) : null, error: null };
            } else {
              const keep = rows.filter((r) => !tests.every((t) => t(r)));
              w.tables[name] = keep;
              result = { data: null, error: null };
            }
          }
          return Promise.resolve(result).then(res, rej);
        },
      };
      return q;
    },
  };
}

export const DAY = 86_400_000;
export const iso = (ms: number) => new Date(ms).toISOString();
