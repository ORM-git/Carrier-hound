/**
 * The ingest stamp as the DATABASE runs it, not as the TypeScript mirror describes it.
 *
 * jobFunctionStamp.test.ts pins the rule offline; this file applies the two migrations to a real PostgreSQL (PGlite)
 * and inserts rows through the trigger. The difference matters: the bug this pair of migrations fixes was invisible to
 * the TypeScript mirror and to a function-in-isolation test, because it lived in one comparison inside the plpgsql body
 * (NEW.source_type against a list of source NAMES). Nothing but an insert through the trigger could have caught it.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";

const MIGRATIONS = path.join(process.cwd(), "supabase/migrations");
const SQL = [
  "20261224a_job_function_stamp_trigger.sql",
  "20261224b_job_function_stamp_guard_reads_source.sql",
  // 27 Dec 2026: the chain's last word. a and b are applied in production and their bodies cannot be edited, so the
  // corrected guard is re-asserted in its own file. Applying all three from zero is what a rebuild does, and this
  // list is the only place that order is written down.
  "20261227k_job_function_stamp_guard_supersedes.sql",
].map((f) => fs.readFileSync(path.join(MIGRATIONS, f), "utf8"));

let pg: PGlite;

beforeAll(async () => {
  pg = new PGlite();
  // The two columns the trigger reads and the three it writes, plus the map it looks a title up in. The real jobs
  // table is far wider; this is the shape the trigger depends on and nothing else.
  await pg.exec(`
    -- The Supabase roles the migrations revoke from; PGlite ships a bare PostgreSQL.
    create role anon; create role authenticated; create role service_role;
    create table public.jobs (
      id serial primary key,
      title text,
      source text,
      source_type text,
      job_function_category text,
      job_function_section text,
      job_function_source text
    );
    create table public.job_function_title_map (
      title_key text primary key,
      category text,
      section text
    );
    insert into public.job_function_title_map (title_key, category, section)
      values ('software engineer', 'Software/Internet/AI', 'Backend Engineering');
  `);
  for (const sql of SQL) await pg.exec(sql);
}, 60_000);

afterAll(async () => { await pg?.close(); });

async function control(enabled: boolean, sources: string[]) {
  await pg.query(
    "update public.job_function_stamp_control set enabled = $1, source_types = $2, updated_at = now() where id",
    [enabled, sources],
  );
}

async function insertJob(title: string, source: string, sourceType: string) {
  const r = await pg.query<{ job_function_category: string | null; job_function_section: string | null; job_function_source: string | null }>(
    `insert into public.jobs (title, source, source_type) values ($1, $2, $3)
     returning job_function_category, job_function_section, job_function_source`,
    [title, source, sourceType],
  );
  return r.rows[0];
}

describe("the job-function stamp, through the trigger", () => {
  it("stamps an allowlisted source whose title is in the map", async () => {
    await control(true, ["greenhouse"]);
    const row = await insertJob("Software Engineer", "greenhouse", "ats");
    expect(row.job_function_category).toBe("Software/Internet/AI");
    expect(row.job_function_section).toBe("Backend Engineering");
    expect(row.job_function_source).toBe("rules:jobright-2026-12-18.v1+ingest");
  });

  it("reads jobs.source, not jobs.source_type - the 24 Dec bug", async () => {
    // The control row holds source names. Before 20261224b the guard compared NEW.source_type ('ats') against this
    // list, so every row returned untouched and nothing stamped, in every source. A row whose SOURCE TYPE is the
    // allowlisted string and whose source is not must not stamp; a row whose source is allowlisted must stamp even
    // though its source_type is 'ats'.
    await control(true, ["greenhouse"]);
    const byType = await insertJob("Software Engineer", "oracle", "greenhouse");
    expect(byType.job_function_category).toBeNull();
    const bySource = await insertJob("Software Engineer", "greenhouse", "ats");
    expect(bySource.job_function_category).toBe("Software/Internet/AI");
  });

  it("stamps nothing when the control row is disabled", async () => {
    await control(false, ["greenhouse"]);
    const row = await insertJob("Software Engineer", "greenhouse", "ats");
    expect(row.job_function_category).toBeNull();
  });

  it("stamps nothing for a source that is not in the list", async () => {
    await control(true, ["greenhouse", "lever"]);
    const row = await insertJob("Software Engineer", "oracle", "ats");
    expect(row.job_function_category).toBeNull();
  });

  it("stamps nothing for a title the map does not carry", async () => {
    await control(true, ["greenhouse"]);
    const row = await insertJob("Chief Vibes Officer", "greenhouse", "ats");
    expect(row.job_function_category).toBeNull();
  });

  it("never overwrites a category that is already there", async () => {
    await control(true, ["greenhouse"]);
    const r = await pg.query<{ job_function_category: string }>(
      `insert into public.jobs (title, source, source_type, job_function_category)
       values ('Software Engineer', 'greenhouse', 'ats', 'Sales') returning job_function_category`,
    );
    expect(r.rows[0].job_function_category).toBe("Sales");
  });
});

/**
 * The chain's terminal state, not just the pair's behaviour (27 Dec 2026).
 *
 * 20261224a creates the function with the broken comparison and 20261224b replaces it. Both are applied in
 * production, so neither body can be edited; a rebuild that stops between them would carry the bug. This file is
 * applied last, and these cells pin that the definition a rebuild ends with is the one production runs, and that the
 * table comment no longer names the taxonomy the trigger must not compare against.
 */
describe("the last migration in the chain leaves the corrected function", () => {
  it("the function the database holds reads NEW.source and never NEW.source_type", async () => {
    const r = await pg.query<{ def: string }>(
      "select pg_get_functiondef(p.oid) as def from pg_proc p where p.proname = 'job_function_stamp_on_insert'",
    );
    const def = r.rows[0].def;
    expect(def).toContain("NEW.source");
    expect(def).not.toContain("NEW.source_type");
  });

  it("the stored body is byte-identical to production's, so a rebuild cannot diverge silently", async () => {
    // Production, measured 27 Dec 2026: prosrc length 1043, md5 af2c613c64e8403f3646ab5f8b3fbc7d. A comment inside
    // the body changes both figures, which is why the explanation for the guard lives above the CREATE OR REPLACE
    // rather than inside it. This cell is the reason a later edit cannot quietly put it back.
    const r = await pg.query<{ len: number; digest: string }>(
      "select length(prosrc)::int as len, md5(prosrc) as digest from pg_proc where proname = 'job_function_stamp_on_insert'",
    );
    expect(r.rows[0].len).toBe(1043);
    expect(r.rows[0].digest).toBe("af2c613c64e8403f3646ab5f8b3fbc7d");
  });

  it("the control table's comment names jobs.SOURCE, not jobs.source_type", async () => {
    const r = await pg.query<{ obj_description: string | null }>(
      "select obj_description('public.job_function_stamp_control'::regclass) as obj_description",
    );
    const comment = r.rows[0].obj_description ?? "";
    expect(comment).toContain("jobs.SOURCE values");
    expect(comment).not.toContain("allowlist of jobs.source_type values");
  });
});

/** Row 373: the switch was turned on by hand, so a rebuilt database came up with the stamp off. */
describe("the switch a rebuilt database comes up with", () => {
  const AS_LIVE = fs.readFileSync(path.join(MIGRATIONS, "20270102a_job_function_stamp_control_as_live.sql"), "utf8");
  const state = async () => (await pg.query("select enabled, source_types from public.job_function_stamp_control")).rows;

  it("is on for the 43 sources production carries", async () => {
    await control(false, []); // what 20261224a seeds
    await pg.exec(AS_LIVE);
    // Production carries 43 source types (read 2 Jan 2027). The file writes that state, so this cell expects it
    // exactly: a shorter list here is the failure the card was opened for - a rebuilt database 42 sources short.
    expect(await state()).toEqual([{ enabled: true, source_types: ["amazon_jobs", "arbeitnow", "ashby", "bamboohr", "breezy", "careerplug", "careerspage", "comeet", "eightfold", "embeddedjson", "gem", "greenhouse", "greenhouse-board", "htmllist", "icims", "indeed", "jazzhr", "jsonapi", "jsonld", "keka", "kula", "lever", "linkedin", "manatal", "microsoft_careers", "naukri", "oracle", "paylocity", "personio", "pinpoint", "recruitee", "remoteok", "remotive", "rippling", "smartrecruiters", "softgarden", "successfactors", "teamtailor", "weworkremotely", "workable", "workday", "wpjobs", "zoho_recruit"] }]);
    expect((await insertJob("Software Engineer", "greenhouse", "ats")).job_function_category).toBe("Software/Internet/AI");
  });

  it.each([
    [true, ["greenhouse", "lever"]],
    [true, []],
    [false, ["greenhouse"]],
  ])("is left alone where someone has set it: %s %j", async (enabled, sources) => {
    await control(enabled, sources);
    await pg.exec(AS_LIVE);
    expect(await state()).toEqual([{ enabled, source_types: sources }]);
  });
});
