/**
 * scripts/test-ingest-source-claims.ts
 *
 * The claim functions, run for real: supabase/migrations/20261224d_ingest_source_claims.sql in an in-process Postgres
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
import { claimSources, releaseSources, sourceClaimsEnabled, SOURCE_CLAIM_TTL_SECONDS } from "./ingest/sourceClaims";

const sql = readFileSync("supabase/migrations/20261224d_ingest_source_claims.sql", "utf8");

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

  // Blank ids are refused rather than stored.
  assert.deepStrictEqual(await claim(["", "   "], "run-blank", "ts"), []);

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

  // The TTL is the same number in three places: this lane's constant, the Python lane's, and the function's own
  // default for a caller that omits the argument. Two constants that drift are how this becomes a bug in a month, and
  // the number has one hard requirement - it must outlast the longest job that can hold a claim, or a run still
  // working in its final minutes has its claims taken underneath it.
  const pySource = readFileSync("scripts/scraper/source_claims.py", "utf8");
  const pyTtl = Number(/^TTL_SECONDS\s*=\s*(\d+)/m.exec(pySource)?.[1]);
  assert.strictEqual(pyTtl, SOURCE_CLAIM_TTL_SECONDS, "the two lanes must claim for the same length of time");
  const migrationDefault = Number(/p_ttl_seconds integer default (\d+)/i.exec(sql)?.[1]);
  assert.strictEqual(
    migrationDefault,
    SOURCE_CLAIM_TTL_SECONDS,
    "the function's default must match the lanes, or a caller that omits the argument gets a shorter claim"
  );
  const longestJobMinutes = Math.max(
    ...[".github/workflows/ingest.yml", ".github/workflows/python-ingest.yml"].flatMap((f) =>
      Array.from(readFileSync(f, "utf8").matchAll(/timeout-minutes:\s*(\d+)/g), (m) => Number(m[1]))
    )
  );
  assert.ok(
    SOURCE_CLAIM_TTL_SECONDS > longestJobMinutes * 60,
    `a claim must outlast the longest job that can hold one (${longestJobMinutes} min); ${SOURCE_CLAIM_TTL_SECONDS} s does not`
  );

  console.log("ingest source claims test: all passed");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
