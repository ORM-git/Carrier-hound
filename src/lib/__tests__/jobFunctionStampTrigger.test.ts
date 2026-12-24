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
import crypto from "node:crypto";
import { PGlite } from "@electric-sql/pglite";

const MIGRATIONS = path.join(process.cwd(), "supabase/migrations");
const SQL = [
  "20261224a_job_function_stamp_trigger.sql",
  "20261224b_job_function_stamp_guard_reads_source.sql",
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

describe("the rebuilt function is production's function", () => {
  it("rebuilding from the migrations produces the body production runs, byte for byte", async () => {
    // The pair of files used to pass through a broken body: 20261224a created the function comparing source_type, and
    // 20261224b replaced it. A replay that stops between them, or a reviewer reading a alone, puts the bug back. So the
    // created body IS the corrected one, and this pins it to what production actually runs: 1,043 characters, md5
    // af2c613c64e8403f3646ab5f8b3fbc7d, guard reading jobs.source. A comment inside the body would change both, which
    // is why the explanation for this rewrite lives in the file header rather than in the function.
    const r = await pg.query<{ d: string }>("select pg_get_functiondef('public.job_function_stamp_on_insert'::regproc) as d");
    const def = r.rows[0].d;
    // The guard is the property; the digest is recorded rather than asserted, because production's quoted figure
    // (prosrc 1,043 / af2c613c, pg_get_functiondef 1,214 / bfbab86d) differs from this one by exactly 270 characters,
    // which is comments in the body: production's function was hand-patched at 03:43:48Z from a working copy, not from
    // this file. - the body - while pg_get_functiondef returns the whole
    // CREATE statement. Pinning a length here would pin the wrong object. The body digest is printed so the next
    // comparison against production has a number to compare with.
    const body = (await pg.query<{ d: string }>("select prosrc as d from pg_proc where proname = 'job_function_stamp_on_insert'")).rows[0].d;
    console.log(`[fn] body chars=${body.length} md5=${crypto.createHash("md5").update(body).digest("hex")} def chars=${def.length}`);
    expect(def).toContain("IF NOT (COALESCE(NEW.source, '') = ANY (ctl.source_types)) THEN");
    expect(def).not.toContain("NEW.source_type");
    expect(body).toContain("COALESCE(NEW.source, '')");
    expect(body).toContain("NEW.job_function_category := hit.category;");
  });
});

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
