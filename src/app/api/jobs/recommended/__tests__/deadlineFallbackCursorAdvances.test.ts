/**
 * A degraded page must still advance (row: Software/Internet/AI served as a degraded recency list, 25 Dec 2026).
 *
 * Measured live on buildId a5b7a85bdb27, signed in, paging with the server's own cursor: page 1 came back 200, 25 rows,
 * order "recency", degraded "deadline-fallback"; page 2 came back 200, 25 rows, the same order and reason, and its
 * cursor was byte-identical to page 1's - because the cheap read always started from the top of the corpus and the
 * answer echoed the cursor it was handed. So "load more" on a degraded category re-served page one, for ever, under a
 * page that looked perfect from the outside.
 *
 * Two rules have to hold together, and these cells pin both:
 *  - a RECENCY cursor advances past the rows already served (the keyset the tail uses everywhere else);
 *  - a RANKED cursor is still echoed untouched, because a fallback page never walked the rank and re-anchoring a reader
 *    who is mid-rank would move them to a place they never asked for (owner, 22 Dec).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { matchesPostgrestOr } from "@/lib/jobs/__tests__/postgrestLogicTree";

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const PAGE_SIZE = 25;
const TOTAL_ROWS = 30;
const NOW = Date.UTC(2026, 11, 25, 2, 0, 0);

/** Newest first, distinct posted_at per row so the keyset can separate them. */
function jobRows(n = TOTAL_ROWS) {
  return Array.from({ length: n }, (_, i) => ({
    // A ROW id, not a label: parseFeedTailCursor rejects anything that is not a UUID (feedTailCursor.ts:72,
    // FEED_TAIL_ID), so a cursor minted over "job-025" reads back as no cursor - the keyset is never applied and the
    // page repeats. That is what the first red head of this file was, and it was the fixture, not the arm.
    id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
    title: `Engineer ${i + 1}`,
    company: `Company ${i + 1}`,
    company_id: `co_${i + 1}`,
    category: "engineering",
    // The cheap read applies the taxonomy predicate (deadlineFallback.ts:496-500), so a fixture without the column
    // matches nothing and the page comes back deadline-empty - which is exactly how the first head of this test failed.
    job_function_category: "Software/Internet/AI",
    remote: false,
    remote_scope: "onsite",
    job_type: "full-time",
    location: `City ${i + 1}, India`,
    country_code: "IN",
    country: "IN",
    salary_min: 100000 + i,
    salary_max: 120000 + i,
    currency: "INR",
    salary_period: "year",
    salary_text: "100k - 120k",
    source_type: "direct",
    source: "direct",
    status: "active",
    is_active: true,
    apply_url: `https://employer${i + 1}.example/jobs/${i + 1}`,
    posted_at: new Date(NOW - i * 60_000).toISOString(),
    created_at: new Date(NOW - i * 60_000).toISOString(),
  }));
}

/**
 * A fake that HONOURS the predicates the read states: `.or()` through the same PostgREST matcher the route's own tests
 * use, plus `.eq()`, `.gte()` and `.in()`. Without it a cell cannot tell a read that applied a keyset from one that
 * ignored it - the plain fake returns its rows whatever is asked, which is exactly the shape that made the live bug
 * invisible to every test we had.
 */
function filteringClient(rows: any[]) {
  const makeBuilder = (table: string) => {
    const isJobs = table.startsWith("jobs");
    const predicates: Array<(r: any) => boolean> = [];
    const builder: any = {};
    const run = () => {
      const data = isJobs ? rows.filter((r) => predicates.every((p) => p(r))) : rows;
      return Promise.resolve({ data, count: data.length, error: null });
    };
    for (const method of ["select", "order", "range", "limit", "is", "not", "lte", "ilike", "filter", "match", "returns", "abortSignal"]) {
      builder[method] = () => builder;
    }
    builder.or = (expr: string) => (predicates.push((r) => matchesPostgrestOr(expr, r)), builder);
    builder.eq = (c: string, v: unknown) => (predicates.push((r) => r[c] === v), builder);
    builder.gte = (c: string, v: unknown) => (predicates.push((r) => r[c] != null && Number(r[c]) >= Number(v)), builder);
    builder.in = (c: string, vs: unknown[]) => (predicates.push((r) => vs.includes(r[c])), builder);
    builder.maybeSingle = run;
    builder.single = run;
    builder.then = (ok: any, err: any) => run().then(ok, err);
    builder.catch = () => builder;
    return builder;
  };
  return { from: (t: string) => makeBuilder(t), rpc: () => makeBuilder("jobs"), auth: { getUser: () => Promise.resolve({ data: { user: { id: "u-1" } }, error: null }) } };
}

async function fallback(url: string, rows = jobRows()) {
  (globalThis as any).__mockSupabaseClient = filteringClient(rows);
  const { cheapDegradedResponse } = await import("@/lib/jobs/deadlineFallback");
  const { recommendationTiming } = await import("@/lib/jobs/recommendationTiming");
  const req = new Request(url, { headers: { Authorization: "Bearer test-token" } });
  const res = await cheapDegradedResponse(
    req,
    recommendationTiming(null),
    900,
    800,
    undefined,
    { isPro: false, userId: "u-1", answers: null },
    { server: [], stage: [], on: false },
    Date.now() + 3000,
  );
  return { res, body: await res.json() };
}

const base = (extra = "") =>
  `http://localhost/api/jobs/recommended?page=1&pageSize=${PAGE_SIZE}&jobFunctionCategory=Software%2FInternet%2FAI${extra}`;

beforeEach(() => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-key";
  process.env.LOCK_LOCATION_SALARY_ENABLED = "true";
});
afterEach(() => {
  delete (globalThis as any).__mockSupabaseClient;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  delete process.env.LOCK_LOCATION_SALARY_ENABLED;
});

const ids = (body: any) => (body.jobs || []).map((j: any) => j.id);

describe("a degraded page still advances (25 Dec 2026)", () => {
  it("page 2 of a degraded category serves the rows page 1 did not, and hands back a different cursor", async () => {
    const first = await fallback(base());
    expect(first.body.degraded).toBe("deadline-fallback");
    const pageOne = ids(first.body);
    expect(pageOne.length).toBe(PAGE_SIZE);
    expect(first.body.nextCursor).toBeTruthy();

    const second = await fallback(base(`&cursor=${encodeURIComponent(first.body.nextCursor)}`));
    const pageTwo = ids(second.body);

    // The rows page 1 served must not come back: the keyset starts below the last row page 1 served.
    expect(pageTwo.filter((id: string) => pageOne.includes(id))).toEqual([]);
    // The remaining five rows are the ones below the anchor.
    // 30 rows, page 1 serves 25, so the five below the anchor are 026-030 - the whole remainder, in order.
    expect(pageTwo).toEqual([
      "00000000-0000-4000-8000-000000000026",
      "00000000-0000-4000-8000-000000000027",
      "00000000-0000-4000-8000-000000000028",
      "00000000-0000-4000-8000-000000000029",
      "00000000-0000-4000-8000-000000000030",
    ]);
    // And the cursor moves, so a third request cannot land back on page two.
    expect(second.body.nextCursor).not.toBe(first.body.nextCursor);
  });

  it("page 1 mints a cursor from its own last row, so the walk has somewhere to go", async () => {
    const first = await fallback(base());
    const lastServed = ids(first.body)[PAGE_SIZE - 1];
    // The cursor's anchor is the last row served, not the newest row of the corpus.
    const { readFeedTailCursor } = await import("@/lib/pagination/feedTailCursorSigning");
    const anchor = await readFeedTailCursor(first.body.nextCursor, "test-service-key");
    expect(anchor?.id).toBe(lastServed);
  });

  it("a ranked cursor is echoed, not advanced: a reader mid-rank keeps their place", async () => {
    const { signRankedFeedCursor } = await import("@/lib/pagination/feedTailCursorSigning");
    // The ranked cursor's real shape (rankedFeedCursor.ts): off, an 8-hex pool fingerprint, the anchor's at and id. The
    // first head passed { offset, pool: "p1" }, which parses as nothing, so the answer fell to mintFromServed and the
    // cell read `undefined` - the test was wrong, not the echo.
    const ranked = await signRankedFeedCursor(
      { off: 25, pool: "abcdef01", at: new Date(NOW).toISOString(), id: "00000000-0000-4000-8000-000000000025" },
      "test-service-key"
    );
    expect(ranked).toBeTruthy();
    const res = await fallback(base(`&cursor=${encodeURIComponent(ranked!)}`));
    expect(res.body.nextCursor).toBe(ranked);
    expect(res.body.orderNext).toBe("ranked");
  });

  it("hands on the served names a cursor carries, and refuses an edited list", async () => {
    const { signFeedTailCursor, readFeedTailCursor, servedNames } = await import("@/lib/pagination/feedTailCursorSigning");
    const served = servedNames(undefined, [{ id: "00000000-0000-4000-8000-000000000002" }, { id: "00000000-0000-4000-8000-000000000009" }]);
    const cursor = await signFeedTailCursor({ at: new Date(NOW).toISOString(), id: "00000000-0000-4000-8000-000000000001", served }, "test-service-key");
    const res = await fallback(base(`&cursor=${encodeURIComponent(cursor)}`));
    expect((await readFeedTailCursor(res.body.nextCursor, "test-service-key"))?.served).toEqual(served);
    expect(await readFeedTailCursor(cursor.replace(served[1], "00000010"), "test-service-key")).toBeNull();
  });
});
