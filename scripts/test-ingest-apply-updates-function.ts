/**
 * scripts/test-ingest-apply-updates-function.ts
 *
 * The function the one-call path needs, run for real: docs/proposed/20261224b_jobs_apply_updates_one_call.NOT_APPLIED.sql
 * in an in-process Postgres (PGlite). A cell that only read the SQL could not answer the question that matters here,
 * which is what the function writes when the payload does not carry a field, and what it does when a row names a key
 * it cannot write.
 *
 * The cases, and the failure each one exists to stop:
 *
 *   1. a row that carries thirteen writable columns plus last_seen_at writes all of them, and leaves every column it
 *      does not name untouched. A fixed SET list stopped writing the thirteen silently.
 *   2. a row that carries a column with an explicit null writes that null (the deployed per-row behaviour), rather
 *      than treating it as absent.
 *   3. the same payload carrying two different key shapes applies both rows: the grouping is by key set, not by row.
 *   4. a key that is not a writable column raises. This is the only reason a payload change and a function change
 *      cannot diverge silently, so it has its own cell.
 *   5. a row with no last_seen_at raises, and nothing is written: the guard key is not optional.
 *   6. a stamp that is not newer changes nothing.
 *   7. the body lands for a row that applied, a shorter body is refused by the function itself, and an absent body
 *      writes nothing at all.
 *   8. scoring_inputs lands when the payload carries it and the stored value survives when it does not.
 *
 * Run: npx tsx scripts/test-ingest-apply-updates-function.ts
 */
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

const FILE = "docs/proposed/20261224b_jobs_apply_updates_one_call.NOT_APPLIED.sql";
const sql = readFileSync(FILE, "utf8");
const fn = sql.slice(sql.indexOf("create or replace function"), sql.indexOf("REVOKE ALL ON FUNCTION"));
assert.ok(fn.includes("j.last_seen_at < r.last_seen_at"), "the guard compares the caller's last_seen_at");
assert.ok(!fn.includes("i.seen_at"), "no reference to a stamp key the caller does not send");
assert.ok(fn.includes("and not (k = any (c_extras))"), "the extras are stripped from the key set");
assert.ok(fn.includes("names column(s) that are not writable"), "the loud raise on an unknown key survives");
assert.ok(
  fn.includes("length(excluded.description_text) > length(coalesce(public.job_descriptions.description_text, ''))"),
  "the body fence is in the function, not only in the caller"
);
assert.ok(fn.includes("and i.scoring_inputs is not null"), "an absent scoring_inputs writes nothing");

const db = new PGlite();

const COLUMNS = [
  "id uuid primary key",
  "source text",
  "source_job_id text",
  "title text",
  "company text",
  "company_id uuid",
  "location text",
  "country text",
  "country_code text",
  "remote boolean",
  "is_remote boolean",
  "remote_scope text",
  "remote_eligibility text",
  "job_type text",
  "description text",
  "skills text[]",
  "apply_url text",
  "source_url text",
  "source_type text",
  "source_priority smallint",
  "dedupe_hash text",
  "top_keywords text[]",
  "role_category text",
  "verified boolean",
  "verified_at timestamptz",
  "salary_text text",
  "salary_min numeric",
  "salary_max numeric",
  "currency text",
  "salary_period text",
  "category text",
  "posted_at timestamptz",
  "expires_at timestamptz",
  "last_seen_at timestamptz",
  "is_active boolean",
  "status text",
  "scoring_inputs jsonb",
];

const ID1 = "11111111-1111-4111-8111-111111111111";
const ID2 = "22222222-2222-4222-8222-222222222222";
const STORED = "A long stored body that must not be lost";
const OLD = "2026-12-01T00:00:00.000Z";
const T1 = "2026-12-24T00:00:00.000Z";
const T2 = "2026-12-25T00:00:00.000Z";
const T3 = "2026-12-26T00:00:00.000Z";

async function main() {
  await db.exec(`create table public.jobs (${COLUMNS.join(", ")});`);
  await db.exec(
    "create table public.job_descriptions (job_id uuid primary key, description_text text, updated_at timestamptz, sections jsonb, sections_version text);"
  );
  await db.exec(fn);

  await db.query(
    "insert into public.jobs (id, source, source_job_id, title, last_seen_at, is_active, status, scoring_inputs) " +
      "values ($1,'greenhouse','g1','Engineer',$2,true,'active','{\"v\":\"stored\"}'::jsonb)",
    [ID1, OLD]
  );
  await db.query(
    "insert into public.jobs (id, source, source_job_id, title, last_seen_at, is_active, status, scoring_inputs) " +
      "values ($1,'lever','l1','Designer',$2,true,'active','{\"v\":\"stored2\"}'::jsonb)",
    [ID2, OLD]
  );
  await db.query("insert into public.job_descriptions (job_id, description_text, updated_at) values ($1,$2,$3)", [ID1, STORED, OLD]);

  const job = async (id: string) => (await db.query("select * from public.jobs where id=$1", [id])).rows[0] as any;
  const desc = async (id: string) => (await db.query("select * from public.job_descriptions where job_id=$1", [id])).rows[0] as any;
  const apply = (rows: Array<Record<string, unknown>>) =>
    db.query("select * from public.jobs_apply_updates($1::jsonb)", [JSON.stringify(rows)]);

  // 1. Every writable column the row carries is written; nothing it omits is touched.
  await apply([
    {
      id: ID1,
      last_seen_at: T1,
      title: "Engineer II",
      source: "greenhouse",
      source_job_id: "g1",
      company: "Acme",
      remote: true,
      is_remote: true,
      role_category: "SDE",
      top_keywords: ["typescript", "postgres"],
      dedupe_hash: "abc",
      source_type: "ats",
      source_priority: 1,
      verified_at: T1,
    },
  ]);
  let j = await job(ID1);
  assert.strictEqual(j.title, "Engineer II");
  assert.strictEqual(j.company, "Acme");
  assert.strictEqual(j.remote, true);
  assert.strictEqual(j.is_remote, true);
  assert.strictEqual(j.role_category, "SDE");
  assert.deepStrictEqual(j.top_keywords, ["typescript", "postgres"]);
  assert.strictEqual(j.dedupe_hash, "abc");
  assert.strictEqual(j.source_type, "ats");
  assert.strictEqual(Number(j.source_priority), 1);
  assert.ok(j.verified_at, "verified_at is written");
  assert.strictEqual(j.description, null, "a column the row does not name is not written");
  assert.strictEqual(j.location, null, "nor is any other");
  assert.deepStrictEqual(j.scoring_inputs, { v: "stored" }, "an absent scoring_inputs writes nothing");

  // 2. A column the row names with an explicit null is written as null, as the deployed per-row statement does.
  await apply([{ id: ID1, last_seen_at: T2, company: null }]);
  j = await job(ID1);
  assert.strictEqual(j.company, null, "a named null is a write, not an absence");
  assert.strictEqual(j.title, "Engineer II", "and the other columns are untouched");

  // 3. Two rows with different key shapes in one payload: both apply.
  await apply([
    { id: ID1, last_seen_at: T3, title: "Engineer III" },
    { id: ID2, last_seen_at: T3, title: "Designer II", company: "Beta", remote: false },
  ]);
  assert.strictEqual((await job(ID1)).title, "Engineer III");
  const j2 = await job(ID2);
  assert.strictEqual(j2.title, "Designer II");
  assert.strictEqual(j2.company, "Beta");
  assert.strictEqual(j2.remote, false);

  // 4. A key that is not a writable column raises.
  await assert.rejects(
    () => apply([{ id: ID1, last_seen_at: "2026-12-27T00:00:00.000Z", not_a_column: 1 }]),
    /not writable on public\.jobs/,
    "an unknown key must raise, not be skipped"
  );

  // 5. No last_seen_at raises, and nothing is written.
  const before = (await job(ID1)).title;
  await assert.rejects(
    () => apply([{ id: ID1, title: "SHOULD NOT LAND" }]),
    /carries no last_seen_at/,
    "a row with no stamp must raise"
  );
  assert.strictEqual((await job(ID1)).title, before, "and must write nothing");

  // 6. A stamp that is not newer changes nothing.
  await apply([{ id: ID1, last_seen_at: OLD, title: "STALE WRITE" }]);
  assert.strictEqual((await job(ID1)).title, before, "the guard still decides which rows apply");

  // 7. The body: written for a row that applied, refused when shorter, absent when the payload has none.
  const longer = STORED + ", now with an extra paragraph of real text.";
  await apply([{ id: ID1, last_seen_at: "2026-12-28T00:00:00.000Z", description_text: longer, description_sections: { a: 1 }, description_sections_version: "v2", scoring_inputs: { v: "derived" } }]);
  let d = await desc(ID1);
  assert.strictEqual(d.description_text, longer, "the longer body lands");
  assert.strictEqual(d.sections_version, "v2");
  assert.deepStrictEqual(d.sections, { a: 1 });
  assert.deepStrictEqual((await job(ID1)).scoring_inputs, { v: "derived" }, "the re-derive lands");

  await apply([{ id: ID1, last_seen_at: "2026-12-29T00:00:00.000Z", description_text: "stub" }]);
  d = await desc(ID1);
  assert.strictEqual(d.description_text, longer, "a shorter body never replaces a longer one, whatever the caller sends");

  // A row that lost the race writes no body either.
  await apply([{ id: ID1, last_seen_at: OLD, description_text: longer + " and more again" }]);
  assert.strictEqual((await desc(ID1)).description_text, longer, "a row that did not apply writes no body");

  // 8. An old caller's payload leaves the stored scoring_inputs alone.
  await apply([{ id: ID2, last_seen_at: "2026-12-28T00:00:00.000Z", title: "Designer III" }]);
  assert.deepStrictEqual((await job(ID2)).scoring_inputs, { v: "stored2" }, "an absent value is not a null write");

  await db.close();
  console.log("ingest apply-updates function test: all passed");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
