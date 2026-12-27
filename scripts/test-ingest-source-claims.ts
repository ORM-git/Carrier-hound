/**
 * scripts/test-ingest-source-claims.ts
 *
 * The claim functions, run for real: supabase/migrations/20261224d_ingest_source_claims.sql followed by
 * supabase/migrations/20261227q_ingest_claims_ttl9000_statement_time.sql in an in-process Postgres
 * (PGlite). The properties that matter are all about who wins, so reading the SQL could not settle them:
 *
 *   1. two runs claiming the same board at the same time: the first gets it, the second does not;
 *   2. a claim that has expired can be taken, so a killed runner blocks a board for one cycle and not for ever;
 *   3. re-claiming your own board is a refresh, not a steal;
 *   4. release records the visit and frees the board for the other lane;
 *   5. a release from a run that does not hold the claim changes nothing.
 *
 * Run: npx tsx scripts/test-ingest-source-claims.ts
 */
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { claimSources, releaseSources, sourceClaimsEnabled, recordClaimsDegraded, CLAIMS_DEGRADED_JOB_TYPE } from "./ingest/sourceClaims";

const sql = [
  readFileSync("supabase/migrations/20261224d_ingest_source_claims.sql", "utf8"),
  readFileSync("supabase/migrations/20261227q_ingest_claims_ttl9000_statement_time.sql", "utf8"),
].join("\n");

async function main() {
  const db = new PGlite();
  // The Supabase roles the grants name; PGlite has none of them.
  await db.exec("create role anon; create role authenticated; create role service_role;");
  await db.exec(sql);

  const claim = async (ids: string[], run: string, lane: string, ttl = 7200) =>
    ((await db.query("select * from public.ingest_claim_sources($1::text[], $2, $3, $4)", [ids, run, lane, ttl]))
      .rows as Array<{ ingest_claim_sources: string }>).map((r) => r.ingest_claim_sources);
  const release = async (ids: string[], run: string) =>
    Number(((await db.query("select public.ingest_release_sources($1::text[], $2) as n", [ids, run])).rows[0] as { n: number }).n);
  const row = async (id: string) =>
    (await db.query("select * from public.ingest_source_claims where source_id = $1", [id])).rows[0] as any;

  await db.exec("begin");

  // 1. The first claimer wins; the second gets nothing.
  assert.deepStrictEqual(await claim(["greenhouse:airbnb", "greenhouse:figma"], "run-ts", "ts"), ["greenhouse:airbnb", "greenhouse:figma"]);
  assert.deepStrictEqual(await claim(["greenhouse:airbnb", "greenhouse:stripe"], "run-py", "python"), ["greenhouse:stripe"], "a held board is not claimable");

  // 3. Re-claiming your own is a refresh, not a steal.
  assert.deepStrictEqual(await claim(["greenhouse:airbnb"], "run-ts", "ts"), ["greenhouse:airbnb"]);
  assert.strictEqual((await row("greenhouse:airbnb")).run_id, "run-ts");

  // 5. A release from a run that does not hold it changes nothing.
  assert.strictEqual(await release(["greenhouse:airbnb"], "run-py"), 0, "a stranger's release is a no-op");
  assert.strictEqual((await row("greenhouse:airbnb")).run_id, "run-ts");
  assert.strictEqual((await row("greenhouse:airbnb")).last_visited_at, null);

  // 4. Release records the visit and frees the board for the other lane.
  assert.strictEqual(await release(["greenhouse:airbnb"], "run-ts"), 1);
  const released = await row("greenhouse:airbnb");
  assert.ok(released.last_visited_at, "the visit is recorded");
  assert.strictEqual(released.last_visited_lane, "ts", "and by which lane");
  assert.deepStrictEqual(await claim(["greenhouse:airbnb"], "run-py", "python"), ["greenhouse:airbnb"], "a released board is claimable");

  // 2. An expired claim can be taken - a killed runner blocks one cycle, not for ever.
  await db.query("update public.ingest_source_claims set expires_at = now() - interval '1 minute' where source_id = 'greenhouse:figma'");
  assert.deepStrictEqual(await claim(["greenhouse:figma"], "run-py-2", "python"), ["greenhouse:figma"], "an expired claim is claimable");
  assert.strictEqual((await row("greenhouse:figma")).run_id, "run-py-2");

  // A short ttl is floored at a minute so a caller cannot make a claim that expires before the fetch starts.
  await claim(["greenhouse:vercel"], "run-short", "ts", 1);
  const short = await row("greenhouse:vercel");
  assert.ok(new Date(short.expires_at).getTime() - new Date(short.claimed_at).getTime() >= 59_000, "ttl is floored at 60 s");

  // A null ttl falls back to the migration's 9000 s default (20261227q).
  await release(["greenhouse:vercel"], "run-short");
  await db.query("select * from public.ingest_claim_sources(array['greenhouse:vercel'], 'run-default', 'ts', null)");
  const def = await row("greenhouse:vercel");
  const defaultTtlS = (new Date(def.expires_at).getTime() - new Date(def.claimed_at).getTime()) / 1000;
  assert.ok(Math.abs(defaultTtlS - 9000) <= 1, `default ttl is 9000 s (got ${defaultTtlS} s)`);

  // Blank ids are refused rather than stored.
  assert.deepStrictEqual(await claim(["", "   "], "run-blank", "ts"), []);

  await db.exec("commit");

  await db.close();

  // The client half: what the run does with the answer. A board held by the other lane is skipped; a claim call that
  // fails lets the run proceed rather than stopping the crawl, and says so.
  const rpc = (impl: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { message?: string } | null }>) => ({
    rpc: (fn: string, args: Record<string, unknown>) => impl(fn, args),
  });

  const partial = await claimSources(
    rpc(async (fn) => {
      assert.strictEqual(fn, "ingest_claim_sources");
      return { data: ["greenhouse:stripe"], error: null };
    }),
    ["greenhouse:stripe", "greenhouse:airbnb"],
    "ts-run-1"
  );
  assert.deepStrictEqual(Array.from(partial.claimed), ["greenhouse:stripe"]);
  assert.strictEqual(partial.heldByOtherLane, 1, "the board the other lane holds is counted, not fetched");
  assert.strictEqual(partial.degraded, false, "a held board is the guard working, not a degradation");

  const failed = await claimSources(
    rpc(async () => {
      throw new Error("connection reset");
    }),
    ["greenhouse:stripe"],
    "ts-run-2",
    { log: () => {} }
  );
  assert.deepStrictEqual(Array.from(failed.claimed), ["greenhouse:stripe"], "fail open: the board is fetched as before");
  assert.strictEqual(failed.degraded, true, "and the run says so");

  const shape = await claimSources(
    rpc(async () => ({ data: { message: "ok" }, error: null })),
    ["greenhouse:figma"],
    "ts-run-3",
    { log: () => {} }
  );
  assert.deepStrictEqual(Array.from(shape.claimed), ["greenhouse:figma"], "an unreadable answer must not mean every board is held");
  assert.strictEqual(shape.degraded, true);

  let releaseCalls = 0;
  const releaseCount = await releaseSources(
    rpc(async (fn) => {
      assert.strictEqual(fn, "ingest_release_sources");
      releaseCalls += 1;
      return { data: 3, error: null };
    }),
    ["a:b", "c:d", "e:f"],
    "ts-run-1"
  );
  assert.strictEqual(releaseCount, 3);
  assert.strictEqual(releaseCalls, 1, "one call for three boards");

  const releaseFailed = await releaseSources(
    rpc(async () => {
      throw new Error("boom");
    }),
    ["a:b"],
    "ts-run-1",
    { log: () => {} }
  );
  assert.strictEqual(releaseFailed, 0, "a failed release does not throw");

  assert.strictEqual(sourceClaimsEnabled({}), false, "off by default");
  assert.strictEqual(sourceClaimsEnabled({ INGEST_SOURCE_CLAIMS: "true" }), true);

  // The degradation record: a degraded claim looks like a healthy run from the outside, so it has to leave something
  // durable. The row is what the health read counts by job_type; the run-row note is the second surface.
  let inserted: Record<string, unknown> | null = null;
  const captured = await recordClaimsDegraded(
    {
      from: (table: string) => ({
        insert: async (row: Record<string, unknown>) => {
          assert.strictEqual(table, "cron_run_logs", "the degradation goes where the health read looks");
          inserted = row;
          return { error: null };
        },
      }),
    },
    { runId: "ts-run-degraded", boards: 1400, reason: "connection reset" }
  );
  assert.strictEqual(captured, true, "a landed row is reported as landed");
  assert.strictEqual((inserted as any)?.job_type, CLAIMS_DEGRADED_JOB_TYPE);
  assert.strictEqual((inserted as any)?.status, "failed", "a degradation is a failed row, not a success with a note");
  assert.ok(String((inserted as any)?.error_message).includes("1400 board(s) fetched unclaimed"));
  assert.deepStrictEqual((inserted as any)?.metadata, { lane: "ts", run_id: "ts-run-degraded", boards: 1400 });

  const writeFailed = await recordClaimsDegraded(
    { from: () => ({ insert: async () => ({ error: { message: "permission denied" } }) }) },
    { runId: "ts-run-2", boards: 3, reason: "boom" }
  );
  assert.strictEqual(writeFailed, false, "a rejected insert is reported, not thrown");

  const noClient = await recordClaimsDegraded(null, { runId: "ts-run-3", boards: 1, reason: "no client" });
  assert.strictEqual(noClient, false, "no client is not an exception");

  const threw = await recordClaimsDegraded(
    { from: () => ({ insert: async () => { throw new Error("network down"); } }) },
    { runId: "ts-run-4", boards: 1, reason: "boom" }
  );
  assert.strictEqual(threw, false, "recording a degradation must never become one");

  console.log("ingest source claims test: all passed");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
