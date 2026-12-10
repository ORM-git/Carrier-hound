import assert from "assert";

// Ensure NODE_ENV is set to "test" so the client mock gate activates
process.env.NODE_ENV = "test";

/**
 * getLiveJobs degradation rules, after the feed became one path (owner 10 Dec).
 *
 * The page used to have a second implementation: a direct jobs_public query in the browser that rescued a failed
 * or empty server answer. That is what timed out with no server budget and what disagreed with the route about
 * which jobs exist, so it is gone. Every case below drives the ONE path the client has now, /api/jobs/search,
 * and pins what the user sees for each answer:
 *
 *   1  the route errors (503)                  -> degraded, no rows, error "degraded"
 *   2  the route answers a genuine empty page  -> NOT degraded: an empty result is an answer, not a failure
 *   3  the route answers a non-ok status       -> degraded, no rows
 *   4  the request throws                      -> degraded, and never a direct database read from the page
 *   5  the route answers 503                   -> degraded even though a database mock would have answered
 *   6  the route answers 200 with a degraded marker and no rows -> degraded with the retry state
 *
 * The direct-read assertions in 4 and 5 are the replacement for the old fallback tests: they prove the page does
 * not quietly read jobs itself when the route cannot answer, which is the whole point of one path.
 */

type Read = { table: string };

/** A Supabase client stand-in that records every table the page reads through it. */
function createSpySupabase(reads: Read[], rows: any[] = []) {
  const builder: any = {
    select: () => builder,
    eq: () => builder,
    in: () => builder,
    or: () => builder,
    ilike: () => builder,
    not: () => builder,
    order: () => builder,
    range: async () => ({ data: rows, error: null, count: rows.length }),
    limit: async () => ({ data: rows, error: null, count: rows.length }),
    then: (resolve: any) => Promise.resolve({ data: rows, error: null, count: rows.length }).then(resolve),
  };
  return {
    from: (table: string) => {
      reads.push({ table });
      return builder;
    },
    auth: {
      getSession: async () => ({ data: { session: null }, error: null }),
    },
  };
}

const jobReads = (reads: Read[]) => reads.filter((r) => r.table === "jobs" || r.table === "jobs_public");

const json = (body: any, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

async function main() {
  const { getLiveJobs } = await import("../src/lib/jobs/service");

  const originalWindow = (global as any).window;
  const originalFetch = global.fetch;
  const reads: Read[] = [];
  let calledUrls: string[] = [];

  const serve = (handler: (url: string) => Response | Promise<Response>) => {
    global.fetch = (async (input: any) => {
      const url = String(input);
      calledUrls.push(url);
      return handler(url);
    }) as any;
  };

  try {
    // A browser context: that is where the page asks the route. Off the browser there is no route to ask, which
    // is a different case (and is a degraded result, never a database read).
    (global as any).window = { location: { search: "" } };

    // -------------------------------------------------------------------------
    // 1. The route answers 503
    // -------------------------------------------------------------------------
    console.log("[1/6] The route errors (503)...");
    reads.length = 0;
    calledUrls = [];
    (globalThis as any).__mockSupabaseClient = createSpySupabase(reads);
    serve(() => json({ degraded: true, jobs: [], totalCount: 0 }, 503));
    const errored = await getLiveJobs({});
    assert.strictEqual(errored.isDegraded, true, "a 503 must report isDegraded: true");
    assert.strictEqual(Array.isArray(errored.jobs), true, "jobs must be an array");
    assert.strictEqual(errored.jobs.length, 0, "jobs must be empty on a degraded answer");
    assert.strictEqual(errored.totalCount, 0, "totalCount must be 0 on a degraded answer");
    assert.strictEqual(errored.error, "degraded", "error must be 'degraded'");
    assert.strictEqual(jobReads(reads).length, 0, "a 503 must never fall back to a direct jobs read");
    console.log("  [PASS] 503 -> isDegraded true, jobs [], totalCount 0, no direct read");

    // -------------------------------------------------------------------------
    // 2. A genuine empty page is an answer, not a failure
    // -------------------------------------------------------------------------
    console.log("[2/6] The route answers a genuine empty page...");
    reads.length = 0;
    serve(() => json({ jobs: [], totalCount: 0, hasNextPage: false, nextCursor: null }));
    const empty = await getLiveJobs({});
    assert.strictEqual(Boolean(empty.isDegraded), false, "a genuine empty page must NOT be degraded");
    assert.strictEqual(Array.isArray(empty.jobs), true, "jobs must be an array");
    assert.strictEqual(empty.jobs.length, 0, "jobs must be empty for a genuine 0-result page");
    assert.strictEqual(empty.totalCount, 0, "totalCount must reflect 0");
    console.log("  [PASS] empty page -> isDegraded false, jobs [], totalCount 0");

    // -------------------------------------------------------------------------
    // 3. A non-ok status that is not 503
    // -------------------------------------------------------------------------
    console.log("[3/6] The route answers a non-ok status...");
    reads.length = 0;
    serve(() => json({ error: "Internal Server Error" }, 500));
    const failed = await getLiveJobs({ search: "engineering" });
    assert.strictEqual(failed.isDegraded, true, "a 500 must report isDegraded: true");
    assert.strictEqual(failed.jobs.length, 0, "jobs must be empty on a 500");
    assert.strictEqual(failed.error, "degraded", "a 500 must set error: 'degraded'");
    assert.strictEqual(jobReads(reads).length, 0, "a 500 must never fall back to a direct jobs read");
    console.log("  [PASS] 500 -> degraded, no rows, no direct read");

    // -------------------------------------------------------------------------
    // 4. The request throws
    // -------------------------------------------------------------------------
    console.log("[4/6] The request throws...");
    reads.length = 0;
    (globalThis as any).__mockSupabaseClient = createSpySupabase(reads, [{ id: "direct-read-row", title: "Direct read" }]);
    serve(() => {
      throw new Error("Network unreachable for /api/jobs/search");
    });
    const thrown = await getLiveJobs({ search: "platform" });
    assert.strictEqual(thrown.isDegraded, true, "a thrown request must report isDegraded: true");
    assert.strictEqual(thrown.jobs.length, 0, "a thrown request must return no rows");
    assert.strictEqual(
      jobReads(reads).length,
      0,
      "a thrown request must never be rescued by a direct jobs read (the second implementation is gone)"
    );
    console.log("  [PASS] thrown request -> degraded, and no direct read even though the mock would have answered");

    // -------------------------------------------------------------------------
    // 5. 503 with a database mock that would have answered
    // -------------------------------------------------------------------------
    console.log("[5/6] The route answers 503 while a direct read would have succeeded...");
    reads.length = 0;
    (globalThis as any).__mockSupabaseClient = createSpySupabase(reads, [{ id: "direct-read-row", title: "Direct read" }]);
    serve(() => json({ degraded: true, jobs: [], totalCount: 0 }, 503));
    const degradedWithDb = await getLiveJobs({ search: "engineering" });
    assert.strictEqual(degradedWithDb.isDegraded, true, "503 must report isDegraded: true");
    assert.strictEqual(degradedWithDb.jobs.length, 0, "503 must return 0 jobs");
    assert.strictEqual(degradedWithDb.error, "degraded", "503 must set error: 'degraded'");
    assert.strictEqual(jobReads(reads).length, 0, "503 must not be rescued by a direct jobs read");
    console.log("  [PASS] 503 -> degraded, no direct read");

    // -------------------------------------------------------------------------
    // 6. A 200 carrying the degraded marker and no rows is a finished state
    // -------------------------------------------------------------------------
    console.log("[6/6] The route answers 200 with a degraded marker and no rows...");
    reads.length = 0;
    serve(() => json({ jobs: [], totalCount: 0, hasNextPage: false, nextCursor: null, degraded: "pool-timeout" }));
    const marker = await getLiveJobs({});
    assert.strictEqual(marker.isDegraded, true, "an empty degraded answer must report isDegraded: true");
    assert.strictEqual(marker.error, "degraded", "an empty degraded answer must carry the retry state");
    assert.strictEqual(marker.jobs.length, 0, "an empty degraded answer carries no rows");
    console.log("  [PASS] empty degraded marker -> degraded with the retry state, not a silent empty list");

    console.log("\nALL GETLIVEJOBS DEGRADATION TESTS PASSED [PASS-LOCAL]\n");
  } finally {
    (global as any).window = originalWindow;
    global.fetch = originalFetch;
    delete (globalThis as any).__mockSupabaseClient;
  }
}

main().catch((err) => {
  console.error("Test suite failed:", err);
  process.exit(1);
});
