import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";

/**
 * The pre-flight for the first live cleanup: a full-row archive, one proven reinsert, and no delete without an archive.
 *
 * archive_expired_jobs (20261106l) moves expired rows out of public.jobs with `DELETE ... RETURNING` inside one
 * statement, then INSERTs them into public.jobs_archive. Three things follow from that shape, and all three are the
 * conditions the first live cleanup has to meet, so they are asserted here against a real Postgres rather than argued:
 *
 * 1. Every column of jobs is carried. jobs_archive is created with LIKE jobs, so it mirrors the table as it was at
 *    creation, and the INSERT is positional (`SELECT m.*, description_text, now()`). A column added to jobs later
 *    makes that INSERT a column-count mismatch.
 * 2. A row can be put back. The archive is a copy, not a tombstone: reinserting from it restores the identity columns.
 * 3. When the archive fails, nothing is deleted. The DELETE and the INSERT are one statement, so a failed INSERT rolls
 *    the DELETE back with it - which is why the function's fail-open WARNING reports zero archived and leaves the rows
 *    in place. That is the property the live cleanup depends on, and it is the one a schema change would test.
 */
const MIGRATION = readFileSync("supabase/migrations/20261106l_job_archival.sql", "utf8");

const SCHEMA = `
-- the roles the migration's revoke/grant name; a bare Postgres has none of them
create role anon;
create role authenticated;
create role service_role;
create table public.jobs (
  id uuid primary key default gen_random_uuid(),
  company text not null,
  title text not null,
  location text not null,
  country text,
  country_code text,
  remote boolean default false,
  is_remote boolean default false,
  remote_scope text,
  job_type text,
  category text,
  role_category text,
  top_keywords text[] default '{}'::text[],
  salary_text text,
  salary_min numeric,
  salary_max numeric,
  salary_period text,
  currency text default 'USD',
  description text,
  skills text[],
  apply_url text,
  logo_url text,
  source text,
  source_type text,
  source_job_id text,
  source_id text,
  source_url text,
  source_priority smallint default 2,
  dedupe_hash text,
  verified boolean default false,
  posted_at timestamptz default now(),
  discovered_at timestamptz default now(),
  expires_at timestamptz,
  first_seen_at timestamptz default now(),
  last_seen_at timestamptz default now(),
  is_active boolean default true,
  status text default 'active',
  created_at timestamptz default now()
);
create table public.job_descriptions (job_id uuid primary key, description_text text);
`;

const COLUMNS = `id, company, title, location, source, source_id, source_job_id, dedupe_hash, skills, salary_min,
  posted_at, last_seen_at, is_active, status`;

async function seed(db: PGlite) {
  await db.exec(`
    insert into public.jobs (id, company, title, location, source, source_type, source_id, source_job_id,
      dedupe_hash, skills, salary_min, salary_text, posted_at, last_seen_at, is_active, status)
    values ('11111111-1111-1111-1111-111111111111', 'Acme', 'Engineer', 'Bengaluru', 'greenhouse', 'ats',
      'acme', 'gh-1', 'hash-abc', array['react','sql'], 120000, '$120k',
      now() - interval '200 days', now() - interval '100 days', false, 'expired');
    insert into public.job_descriptions (job_id, description_text)
    values ('11111111-1111-1111-1111-111111111111', 'The full posting body.');
  `);
}

describe("archive_expired_jobs, before a live cleanup deletes anything", () => {
  it("archives the full row, carries the description, and reinserts with its identity intact", async () => {
    const db = new PGlite();
    await db.exec(SCHEMA);
    await db.exec(MIGRATION);
    await seed(db);

    // 1. Every column of jobs is in the archive (plus the two the archive adds).
    const cols = await db.query<{ table_name: string; column_name: string }>(
      `select table_name, column_name from information_schema.columns
        where table_schema='public' and table_name in ('jobs','jobs_archive')`
    );
    const jobs = new Set(cols.rows.filter((r) => r.table_name === "jobs").map((r) => r.column_name));
    const archived = new Set(cols.rows.filter((r) => r.table_name === "jobs_archive").map((r) => r.column_name));
    for (const c of jobs) expect(archived.has(c)).toBe(true);
    expect([...archived].filter((c) => !jobs.has(c)).sort()).toEqual(["archived_at", "description_text"]);

    // 2. The row moves, and every value moves with it.
    const run = await db.query<{ rows_matched: number; rows_archived: number }>(
      `select rows_matched, rows_archived from public.archive_expired_jobs(false, interval '90 days')`
    );
    expect(Number(run.rows[0].rows_matched)).toBe(1);
    expect(Number(run.rows[0].rows_archived)).toBe(1);
    expect((await db.query(`select id from public.jobs`)).rows).toHaveLength(0);
    const archivedRow = await db.query<any>(`select ${COLUMNS}, description_text from public.jobs_archive`);
    expect(archivedRow.rows).toHaveLength(1);
    expect(archivedRow.rows[0]).toMatchObject({
      company: "Acme",
      title: "Engineer",
      source: "greenhouse",
      source_id: "acme",
      source_job_id: "gh-1",
      dedupe_hash: "hash-abc",
      skills: ["react", "sql"],
      status: "expired",
      description_text: "The full posting body.",
    });

    // 3. One proven reinsert: the archive restores the identity, not just the text.
    await db.exec(`insert into public.jobs (${COLUMNS}) select ${COLUMNS} from public.jobs_archive`);
    const back = await db.query<any>(`select ${COLUMNS} from public.jobs`);
    expect(back.rows).toHaveLength(1);
    expect(back.rows[0]).toMatchObject({
      id: "11111111-1111-1111-1111-111111111111",
      source: "greenhouse",
      source_id: "acme",
      source_job_id: "gh-1",
      dedupe_hash: "hash-abc",
    });
    await db.close();
  });

  it("deletes nothing when the archive cannot take the row (a column added after the archive was created)", async () => {
    const db = new PGlite();
    await db.exec(SCHEMA);
    await db.exec(MIGRATION);
    await seed(db);
    // A column added to jobs after jobs_archive was created: the positional INSERT no longer matches.
    await db.exec(`alter table public.jobs add column closed_at timestamptz`);

    const run = await db.query<{ rows_matched: number; rows_archived: number }>(
      `select rows_matched, rows_archived from public.archive_expired_jobs(false, interval '90 days')`
    );
    // The function fails open: it reports nothing archived...
    expect(Number(run.rows[0].rows_archived)).toBe(0);
    // ...and the DELETE that rode in the same statement is rolled back with it, so the row is still there. This is
    // the property a live cleanup depends on: no delete without an archive.
    const left = await db.query<{ id: string }>(`select id from public.jobs`);
    expect(left.rows).toHaveLength(1);
    expect((await db.query(`select id from public.jobs_archive`)).rows).toHaveLength(0);
    await db.close();
  });
});
