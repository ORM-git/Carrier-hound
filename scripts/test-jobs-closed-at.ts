/**
 * jobs.closed_at: when a row stopped being active, written by the trigger that already fires on the transition.
 *
 * Why it exists: the corpus fell 15,082 active rows between 2026-12-26T23:38Z and 2026-12-27T02:10Z and nothing in
 * the schema could say when they closed or what closed them - no updated_at on jobs, job_lifecycle_events empty since
 * 21 Dec, no audit trigger, and last_seen_at set from the board's clock rather than ours. These cells pin the
 * transition, not the code shape:
 *
 *   1. a row that closes gets a timestamp;
 *   2. a row that reopens has it cleared, so a non-null value means closed now rather than closed once;
 *   3. a row that closes again carries the later close, not the first one;
 *   4. a row that was never active is untouched;
 *   5. rows closed before the migration stay null - there is no backfill, and a date derived from last_seen_at would
 *      be a plausible number that is not the answer.
 *
 * Run: npx tsx scripts/test-jobs-closed-at.ts
 */
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

const migration = readFileSync("supabase/migrations/20261227c_jobs_closed_at.sql", "utf8");

async function main() {
  const db = new PGlite();
  await db.exec("create role anon; create role authenticated; create role service_role;");
  // The two tables the trigger reads and writes, minimal but shaped as production has them.
  await db.exec(`
    create table public.jobs (
      id uuid primary key default gen_random_uuid(),
      source_id text,
      is_active boolean not null default true,
      last_seen_at timestamptz
    );
    create table public.job_board_seen (
      source_id text primary key,
      seen_at timestamptz not null
    );
  `);
  await db.exec(migration);

  const closedAt = async (id: string) =>
    ((await db.query("select closed_at from public.jobs where id = $1", [id])).rows[0] as { closed_at: string | null })
      .closed_at;

  const insert = async (sourceId: string, active = true, lastSeen: string | null = null) => {
    const res = await db.query(
      "insert into public.jobs (source_id, is_active, last_seen_at) values ($1, $2, $3) returning id",
      [sourceId, active, lastSeen]
    );
    return (res.rows[0] as { id: string }).id;
  };

  const close = (id: string) => db.query("update public.jobs set is_active = false where id = $1", [id]);
  const reopen = (id: string) => db.query("update public.jobs set is_active = true where id = $1", [id]);

  // 5. A row that closed before this migration has no stamp, and nothing invents one.
  const legacy = await insert("greenhouse:legacy", false, "2026-12-20T00:00:00Z");
  assert.strictEqual(await closedAt(legacy), null, "no backfill: an old close stays null");

  // 1. A row that closes gets a timestamp.
  const id = await insert("greenhouse:acme", true);
  assert.strictEqual(await closedAt(id), null, "an active row has no close stamp");
  await close(id);
  const first = await closedAt(id);
  assert.ok(first, "a row that closes has a timestamp");

  // 2. A reopen clears it.
  await reopen(id);
  assert.strictEqual(await closedAt(id), null, "a reopened row is not closed, and must not read as closed");

  // 3. A second close carries the later timestamp, not the first.
  await new Promise((r) => setTimeout(r, 1100));
  await close(id);
  const second = await closedAt(id);
  assert.ok(second, "the second close is stamped");
  assert.notStrictEqual(second, first, "and it is the later close, not the first one kept");
  assert.ok(new Date(second!).getTime() > new Date(first!).getTime());

  // 4. An update that does not touch is_active does not stamp.
  const untouched = await insert("greenhouse:other", true);
  await db.query("update public.jobs set last_seen_at = now() where id = $1", [untouched]);
  assert.strictEqual(await closedAt(untouched), null, "a heartbeat is not a close");

  // The board clock does not decide the close stamp: the trigger still moves last_seen_at forward, and closed_at is
  // our own time, not the board's.
  const seen = await insert("ashby:acme", true);
  await db.query("insert into public.job_board_seen (source_id, seen_at) values ('ashby:acme', '2026-12-26T00:00:00Z')");
  await close(seen);
  const row = (await db.query("select last_seen_at, closed_at from public.jobs where id = $1", [seen])).rows[0] as {
    last_seen_at: string;
    closed_at: string;
  };
  assert.ok(new Date(row.last_seen_at).toISOString().startsWith("2026-12-26"), "last_seen_at still comes from the board");
  assert.ok(new Date(row.closed_at).getTime() > new Date(row.last_seen_at).getTime(), "closed_at is our clock, not the board's");

  // The ACL survives the replace. Production's function is not callable by anon or authenticated today, and a
  // migration that replaced it by dropping and recreating would re-open it unless the revoke came back too. This
  // asserts the property, not the statement: after the migration, anon cannot execute it.
  const acl = (await db.query(
    "select has_function_privilege('anon', 'public.stamp_job_last_seen_on_close()', 'EXECUTE') as anon_can, " +
      "has_function_privilege('authenticated', 'public.stamp_job_last_seen_on_close()', 'EXECUTE') as auth_can, " +
      "has_function_privilege('service_role', 'public.stamp_job_last_seen_on_close()', 'EXECUTE') as svc_can"
  )).rows[0] as { anon_can: boolean; auth_can: boolean; svc_can: boolean };
  assert.strictEqual(acl.anon_can, false, "anon must not be able to execute the close trigger function");
  assert.strictEqual(acl.auth_can, false, "authenticated must not be able to execute it either");
  assert.strictEqual(acl.svc_can, true, "service_role keeps it, because the ingest runs as service_role");

  await db.close();
  console.log("jobs closed_at test: all passed");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
