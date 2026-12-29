import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";

/**
 * The 29 Dec migration is additive and idempotent, and it deliberately does NOT build the index.
 *
 * The index is the part that would lock the hottest table in the schema for the length of a build over every row, so it
 * is a separate CONCURRENTLY statement the owner runs in a quiet window. A file that quietly built it as part of a
 * single-statement apply would take that lock every time it ran - so this cell asserts the file leaves it alone, which is
 * the kind of absence a review cannot see.
 */
const SQL = readFileSync("supabase/migrations/20261229a_skills_canonical_and_profile_last_seen.sql", "utf8");

const SCHEMA = `
create table public.jobs (id uuid primary key default gen_random_uuid(), title text);
create table public.profiles (user_id uuid primary key, full_name text);
`;

describe("20261229a: skills_canonical and profiles.last_seen_at", () => {
  it("adds both columns, and running it twice changes nothing", async () => {
    const db = new PGlite();
    await db.exec(SCHEMA);
    await db.exec(SQL);
    const cols = async () =>
      (
        await db.query<{ table_name: string; column_name: string }>(
          `select table_name, column_name from information_schema.columns
            where table_schema='public' and column_name in ('skills_canonical','last_seen_at')`
        )
      ).rows
        .map((r) => `${r.table_name}.${r.column_name}`)
        .sort();
    expect(await cols()).toEqual(["jobs.skills_canonical", "profiles.last_seen_at"]);

    // Idempotent: a second apply is a no-op, not an error.
    await db.exec(SQL);
    expect(await cols()).toEqual(["jobs.skills_canonical", "profiles.last_seen_at"]);
    await db.close();
  });

  it("does not create the GIN index itself", async () => {
    const db = new PGlite();
    await db.exec(SCHEMA);
    await db.exec(SQL);
    const idx = await db.query<{ indexname: string }>(
      `select indexname from pg_indexes where schemaname='public' and tablename='jobs' and indexname='jobs_skills_canonical_gin'`
    );
    expect(idx.rows).toHaveLength(0);
    // And the statement the file asks the owner to run does work on its own.
    await db.exec(`create index if not exists jobs_skills_canonical_gin on public.jobs using gin (skills_canonical)`);
    const after = await db.query<{ indexname: string }>(
      `select indexname from pg_indexes where schemaname='public' and tablename='jobs' and indexname='jobs_skills_canonical_gin'`
    );
    expect(after.rows).toHaveLength(1);
    await db.close();
  });
});
