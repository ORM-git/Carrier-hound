// Row 401: production has the view job_enrichment_queue, scripts/enrich-worker.ts reads it, and no migration made it.
import { afterEach, beforeEach, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";

const read = (file: string) => fs.readFileSync(path.join(process.cwd(), "supabase", file), "utf8");
const migrations = fs.readdirSync(path.join(process.cwd(), "supabase/migrations")).sort();
/** The file that makes the view, found by content, so this fails and does not crash where there is none. */
const capture = () => migrations.map((f) => read(`migrations/${f}`)).filter((sql) => /CREATE VIEW public\.job_enrichment_queue/i.test(sql)).join("\n");
const BODY = "x".repeat(200);
let pg: PGlite;

beforeEach(async () => {
  pg = new PGlite({ extensions: { pgcrypto } });
  // The default grants are the ones Supabase gives to every new table and view in public.
  await pg.exec(`create role anon; create role authenticated; create role service_role;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    create table jobs (id uuid primary key default gen_random_uuid(), description text, first_seen_at timestamptz, salary_min numeric,
      experience_years_min int, experience_years_max int, seniority_level text, is_active boolean default true);
    create table job_descriptions (job_id uuid, description_text text);
    insert into jobs (description, seniority_level) values ('${BODY}', 'senior'), ('too short', null);`);
});
afterEach(async () => { await pg.close(); });

it("a database with the live columns gets the queue the worker reads, closed to readers", async () => {
  await pg.exec(capture());
  const { rows } = await pg.query("select body_text, missing_count from job_enrichment_queue");
  expect(rows).toEqual([{ body_text: BODY, missing_count: 2 }]);
  const open = await pg.query("select 1 from unnest(array['anon','authenticated']) r, unnest(array['job_enrichment','job_enrichment_queue']) t where has_table_privilege(r, t, 'select')");
  expect(open.rows).toEqual([]);
  await pg.exec(`insert into job_enrichment (job_id, body_hash, prompt_version, model, status) select job_id, encode(sha256(convert_to(body_text, 'UTF8')), 'hex'), 'v', 'm', 'ok' from job_enrichment_queue`);
  expect((await pg.query("select * from job_enrichment_queue")).rows, "a finished job leaves the queue").toEqual([]);
});

// Main's 20261116b installs pgcrypto in public. CREATE EXTENSION IF NOT EXISTS ... WITH SCHEMA extensions then does nothing.
it.each(["public", "extensions", "Odd schema"])("pgcrypto already in %s: the view is made and its body check works", async (schema) => {
  await pg.exec(`create schema if not exists "${schema}"; create extension pgcrypto with schema "${schema}"`);
  await pg.exec(capture());
  await pg.exec(`insert into job_enrichment (job_id, body_hash, prompt_version, model, status) select job_id, encode(sha256(convert_to(body_text, 'UTF8')), 'hex'), 'v', 'm', 'ok' from job_enrichment_queue`);
  expect((await pg.query("select * from job_enrichment_queue")).rows, "the body has not changed").toEqual([]);
  await pg.exec("update jobs set description = description || 'y'");
  expect((await pg.query("select * from job_enrichment_queue")).rows, "the body has changed").toHaveLength(1);
});

it("without the live-only columns the file still applies, and leaves the view out", async () => {
  await pg.exec("alter table jobs drop column seniority_level");
  await pg.exec(capture());
  const { rows } = await pg.query("select to_regclass('job_enrichment') is not null as t, to_regclass('job_enrichment_queue') is not null as v");
  expect(rows).toEqual([{ t: true, v: false }]);
});

it("where the view is already there, its definition is not touched", async () => {
  await pg.exec("create view job_enrichment_queue as select id as job_id from jobs");
  await pg.exec(capture());
  await pg.exec(capture());
  const { rows } = await pg.query<{ d: string }>("select pg_get_viewdef('job_enrichment_queue'::regclass) d");
  expect(rows[0].d).toContain("id AS job_id");
});

it("the query names each side of a difference", async () => {
  await pg.exec(capture());
  await pg.exec("create view made_by_hand as select id from jobs; create view job_pool_canary as select 1 as n; create view worldwide_company_counts as select 1 as n");
  const { rows } = await pg.query<any>(read("scripts/view-reconciliation.sql"));
  const of = Object.fromEntries(rows.map((r) => [r.view, r]));
  expect(Object.fromEntries(rows.map((r) => [r.view, r.verdict]))).toEqual({
    job_enrichment_queue: "ok",
    job_pool_canary: "APPLIED: set it to live in the list",
    job_pool_top_places: "ok: not applied yet",
    job_postings_public: "ok: not applied yet",
    jobs_duplicate_roles: "MISSING IN PRODUCTION",
    // Both arrived with 20261230c (#4244), as live views. The map is asserted exactly, so a new view has to be named
    // here - and until this line was added, every src-touching card behind #4244 wore this red as its own (30 Dec 2026).
    job_promotion_gap: "MISSING IN PRODUCTION",
    jobs_feed_public: "MISSING IN PRODUCTION",
    jobs_public: "MISSING IN PRODUCTION",
    made_by_hand: "NOT IN THE REPOSITORY",
    worldwide_company_counts: "DIFFERENT KIND",
  });
  expect(of.job_enrichment_queue.clients).toBeNull();
  expect(of.made_by_hand).toMatchObject({ clients: expect.stringContaining("anon DELETE"), definition: expect.stringContaining("FROM jobs") });
});
