import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";

/**
 * The 27 Dec cursor migration, run against a real Postgres (PGlite) rather than read: the guard, the CREATE OR
 * REPLACE, the DROP of the six-argument overload and the two-phase walk itself.
 *
 * The minimal schema below is only what the function reads. It is not the production table: it exists so the SQL is
 * exercised, not so it proves the production shape.
 */
const SQL = readFileSync("supabase/migrations/20261227a_job_expiry_candidates_cursor.sql", "utf8");

const setup = `
-- the roles the migration's revoke/grant name; a bare Postgres has neither
create role anon;
create role authenticated;
create role service_role;
create table public.jobs (
  id uuid primary key default gen_random_uuid(),
  title text, company text, source text, source_id text, source_type text,
  last_seen_at timestamptz, posted_at timestamptz, expires_at timestamptz,
  is_active boolean default true
);
create table public.job_board_seen (source_id text, seen_at timestamptz);
`;

describe("20261227a: the expiry cursor", () => {
  it("creates the nine-argument function, drops the six, and walks both phases", async () => {
    const db = new PGlite();
    await db.exec(setup);
    // three rows with no last_seen_at, then four dated ones, all past expires_at so all are candidates
    await db.exec(`
      insert into public.jobs (id, title, source_id, source_type, last_seen_at, expires_at) values
        ('00000000-0000-0000-0000-000000000001', 'n1', 'b1', 'direct', null, now() - interval '1 day'),
        ('00000000-0000-0000-0000-000000000002', 'n2', 'b1', 'direct', null, now() - interval '1 day'),
        ('00000000-0000-0000-0000-000000000003', 'n3', 'b1', 'direct', null, now() - interval '1 day');
      insert into public.jobs (id, title, source_id, source_type, last_seen_at, expires_at) values
        ('00000000-0000-0000-0000-000000000004', 'd1', 'b1', 'direct', now() - interval '10 day', now() - interval '1 day'),
        ('00000000-0000-0000-0000-000000000005', 'd2', 'b1', 'direct', now() - interval '9 day', now() - interval '1 day'),
        ('00000000-0000-0000-0000-000000000006', 'd3', 'b1', 'direct', now() - interval '8 day', now() - interval '1 day'),
        ('00000000-0000-0000-0000-000000000007', 'd4', 'b1', 'direct', now() - interval '7 day', now() - interval '1 day');
    `);
    await db.exec(SQL);

    const call = (args: Record<string, unknown>) => db.query<{ id: string; title: string }>(
      `select id, title from public.job_expiry_candidates($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [new Date().toISOString(), new Date().toISOString(), new Date().toISOString(), new Date(0).toISOString(), true, args.limit, args.nullsDone ?? false, args.afterSeen ?? null, args.afterId ?? null]
    );

    const p1 = await call({ limit: 2 });
    expect(p1.rows.map((r) => r.title)).toEqual(["n1", "n2"]);
    const p2 = await call({ limit: 2, afterId: p1.rows[1].id });
    expect(p2.rows.map((r) => r.title)).toEqual(["n3"]);
    const p3 = await call({ limit: 2, nullsDone: true });
    expect(p3.rows.map((r) => r.title)).toEqual(["d1", "d2"]);
    const last = p3.rows[1];
    const seen = await db.query<{ last_seen_at: string }>(`select last_seen_at from public.jobs where id = $1`, [last.id]);
    const p4 = await call({ limit: 2, nullsDone: true, afterSeen: seen.rows[0].last_seen_at, afterId: last.id });
    expect(p4.rows.map((r) => r.title)).toEqual(["d3", "d4"]);

    // one function, not two
    const fns = await db.query<{ n: number }>(`select count(*)::int as n from pg_proc where proname = 'job_expiry_candidates'`);
    expect(fns.rows[0].n).toBe(1);
    // and the six-argument call still resolves, through the defaults
    const six = await db.query<{ title: string }>(
      `select title from public.job_expiry_candidates($1,$2,$3,$4,$5,$6)`,
      [new Date().toISOString(), new Date().toISOString(), new Date().toISOString(), new Date(0).toISOString(), true, 10]
    );
    expect(six.rows.length).toBe(3); // the null block first, exactly as before the cursor
    await db.close();
  });
});
