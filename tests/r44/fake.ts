/* eslint-disable @typescript-eslint/no-explicit-any */
// Round 44: a small in-memory stand-in for the Supabase query builder with PostgREST upsert semantics (merge on conflict unless
// ignoreDuplicates), filters, order, range, limit, maybeSingle, update ... select, and an optional error per table (a missing table).
type Row = Record<string, any>;

export function makeFake(tables: Record<string, Row[]>, opts: { users?: Record<string, string>; fail?: Record<string, { code: string; message: string }> } = {}) {
  const writes: Array<{ table: string; op: string; payload: any; filters?: string[] }> = [];
  /** Every read: "table | columns | filters", in call order. */
  const reads: string[] = [];
  const db: any = {
    tables,
    writes,
    reads,
    auth: { admin: { getUserById: async (id: string) => ({ data: { user: opts.users?.[id] ? { email: opts.users[id] } : null }, error: null }) } },
    from(table: string) {
      const rows = (tables[table] ??= []);
      const filters: Array<(r: Row) => boolean> = [];
      const names: string[] = [];
      let mode: 'select' | 'update' | 'upsert' | 'delete' = 'select';
      let patch: Row = {};
      const out: Row[] = [];
      let lim = Infinity;
      let offset = 0;
      let single = false;
      const orders: Array<{ col: string; asc: boolean }> = [];
      const fail = opts.fail?.[table];
      let cols = '';
      const run = () => {
        if (mode === 'select') reads.push(`${table} | ${cols} | ${names.join(' ')}`);
        if (fail) return { data: null, error: fail };
        if (mode === 'update') {
          const hit = rows.filter((r) => filters.every((f) => f(r)));
          hit.forEach((r) => Object.assign(r, patch));
          writes.push({ table, op: 'update', payload: patch, filters: names });
          return { data: hit.map((r) => ({ ...r })), error: null };
        }
        if (mode === 'upsert') return { data: out, error: null };
        if (mode === 'delete') {
          const hit = rows.filter((r) => filters.every((f) => f(r)));
          for (const r of hit) rows.splice(rows.indexOf(r), 1);
          writes.push({ table, op: 'delete', payload: null, filters: names });
          return { data: null, error: null };
        }
        let res = rows.filter((r) => filters.every((f) => f(r)));
        if (orders.length)
          res = [...res].sort((a, b) => {
            for (const o of orders) {
              const d = (a[o.col] < b[o.col] ? -1 : a[o.col] > b[o.col] ? 1 : 0) * (o.asc ? 1 : -1);
              if (d) return d;
            }
            return 0;
          });
        res = res.slice(offset, offset + lim);
        if (single) return { data: res[0] ? { ...res[0] } : null, error: null };
        return { data: res.map((r) => ({ ...r })), error: null };
      };
      const q: any = {
        select: (c?: string) => (mode === 'select' && typeof c === 'string' ? (cols = c) : null, q),
        eq: (c: string, v: any) => (names.push(`${c}=${v}`), filters.push((r) => r[c] === v), q),
        in: (c: string, v: any[]) => (names.push(`${c} in ${JSON.stringify(v)}`), filters.push((r) => v.includes(r[c])), q),
        is: (c: string, v: any) => (names.push(`${c} is ${v}`), filters.push((r) => (v === null ? r[c] == null : r[c] === v)), q),
        not: (c: string, _op: string, v: any) => (filters.push((r) => (v === null ? r[c] != null : r[c] !== v)), q),
        lte: (c: string, v: any) => (names.push(`${c}<=${v}`), filters.push((r) => r[c] != null && r[c] <= v), q),
        gte: (c: string, v: any) => (names.push(`${c}>=${v}`), filters.push((r) => r[c] != null && r[c] >= v), q),
        order: (c: string, o: { ascending: boolean }) => (names.push(`order ${c} ${o?.ascending === false ? 'desc' : 'asc'}`), orders.push({ col: c, asc: o?.ascending !== false }), q),
        limit: (n: number) => (names.push(`limit ${n}`), (lim = n), q),
        range: (from: number, to: number) => (names.push(`range ${from}-${to}`), (offset = from), (lim = to - from + 1), q),
        maybeSingle: () => ((single = true), q),
        update: (p: Row) => ((mode = 'update'), (patch = p), q),
        delete: () => ((mode = 'delete'), q),
        upsert: (p: Row | Row[], o: { onConflict?: string; ignoreDuplicates?: boolean } = {}) => {
          mode = 'upsert';
          const list = Array.isArray(p) ? p : [p];
          writes.push({ table, op: o.ignoreDuplicates ? 'upsert-ignore' : 'upsert', payload: list });
          if (fail) return q;
          const keys = (o.onConflict ?? '').split(',').filter(Boolean);
          for (const row of list) {
            const dup = keys.length > 0 ? rows.find((r) => keys.every((k) => r[k] === row[k])) : undefined;
            if (dup) {
              if (!o.ignoreDuplicates) Object.assign(dup, row);
              continue;
            }
            rows.push({ ...row });
            out.push({ ...row });
          }
          return q;
        },
        then: (res: (v: any) => any, rej?: (e: any) => any) => Promise.resolve(run()).then(res, rej),
      };
      return q;
    },
  };
  return db;
}

export const MISSING = { code: '42P01', message: 'relation "public.holler_act_outcomes" does not exist' };
