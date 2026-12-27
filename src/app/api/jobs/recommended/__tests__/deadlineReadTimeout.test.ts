/**
 * A read that never returned is not a table with nothing in it (27 Dec 2026).
 *
 * The deadline answer's one cheap read races its query against `min(CHEAP_READ_MS, fallbackRoomMs())`. On timeout the
 * race resolved `null`, `rowsOf(null)` answered `[]`, and the answer for `rows.length === 0` was 503
 * `degraded: "deadline-empty"` - a claim about the data, printed by a read that never came back. The file already names
 * this sin beside `LOCATION_RELAXED_READ_FLOOR_MS` ("a null read is indistinguishable from 'the table is empty' in the
 * code below - which is the one thing this path must never say when it has not looked"); that fix went into the
 * decision to retry, and the answer kept saying it.
 *
 * Why this shape and not another: the retry that could rescue an empty first read was gated on "something the reader
 * set that this read can relax", and `READER_DECISIONS.deadline.work_model` is `"dropped"` by decision
 * (readerClauses.ts). A `workModel`-only request therefore has nothing to relax and could not reach the retry at all,
 * so a timed-out read went straight to the 503. Live 27 Dec, build `3c2d6e0a8b6`: `pageSize=50&countryCode=CA&
 * workModel=hybrid` answered 503 `deadline-empty` at 8.5s on one read and 200 `deadline-fallback` with 50 rows on
 * another - the same shape, the same build, so the difference was the room on the clock, not the filters.
 *
 * The cells below pin the three answers apart: a timeout says `deadline-read-timeout`, an answered-and-empty read still
 * says `deadline-empty`, and a timeout with room left gets the single re-read this path is allowed before either name
 * is chosen.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const ROWS = Array.from({ length: 6 }, (_, i) => ({
  id: `job-${i + 1}`,
  title: `Engineer ${i + 1}`,
  company: `Company ${i + 1}`,
  company_id: `co_${i + 1}`,
  category: "engineering",
  remote: false,
  remote_scope: "hybrid",
  job_type: "full-time",
  location: "Toronto, Ontario, Canada",
  country_code: "CA",
  country: "CA",
  salary_min: 100000 + i,
  salary_max: 120000 + i,
  currency: "CAD",
  salary_period: "year",
  salary_text: "100k - 120k",
  source_type: "direct",
  source: "direct",
  status: "active",
  is_active: true,
  apply_url: `https://employer${i + 1}.example/jobs/${i + 1}`,
  posted_at: new Date(Date.now() - i * 60_000).toISOString(),
  created_at: new Date(Date.now() - i * 60_000).toISOString(),
  skills: [],
  description: "A posting body.",
}));

/**
 * A client whose `jobs` reads follow a script: `"hang"` never settles (the read's own timer is what ends it), and an
 * array answers with those rows. Every other table answers immediately, so the cell measures the one read it is about.
 */
function scriptedClient(jobsScript: Array<"hang" | any[]>) {
  let jobsCall = 0;
  const reads = { jobs: 0 };
  const makeBuilder = (table: string) => {
    const builder: any = {};
    const settle = () => {
      if (table !== "jobs") return Promise.resolve({ data: [], count: 0, error: null });
      reads.jobs += 1;
      const step = jobsScript[Math.min(jobsCall, jobsScript.length - 1)];
      jobsCall += 1;
      if (step === "hang") return new Promise(() => {});
      return Promise.resolve({ data: step, count: step.length, error: null });
    };
    for (const method of ["select", "in", "order", "range", "limit", "is", "not", "lte", "gte", "eq", "ilike", "filter", "match", "returns", "abortSignal", "or"]) {
      builder[method] = () => builder;
    }
    builder.maybeSingle = settle;
    builder.single = settle;
    builder.then = (ok: any, err: any) => settle().then(ok, err);
    builder.catch = () => builder;
    return builder;
  };
  const client = {
    from: (table: string) => makeBuilder(table),
    rpc: () => makeBuilder("jobs"),
    auth: { getUser: () => Promise.resolve({ data: { user: { id: "u-1" } }, error: null }) },
  };
  return { client, reads };
}

const SHAPE = "http://localhost/api/jobs/recommended?page=1&pageSize=50&countryCode=CA&workModel=hybrid";
const signedIn = (url = SHAPE) => new Request(url, { headers: { Authorization: "Bearer test-token" } });

async function call(url: string, roomMs: number, resolved: any = { isPro: false, userId: "u-1", answers: null }) {
  const { cheapDegradedResponse } = await import("@/lib/jobs/deadlineFallback");
  const { recommendationTiming } = await import("@/lib/jobs/recommendationTiming");
  const res = await cheapDegradedResponse(
    signedIn(url),
    recommendationTiming(null),
    6500,
    6500,
    undefined,
    resolved,
    { server: [], stage: [], on: true },
    Date.now() + roomMs
  );
  return { res, body: await res.json(), timing: res.headers.get("Server-Timing") ?? "" };
}

beforeEach(() => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-key";
  process.env.LOCK_LOCATION_SALARY_ENABLED = "true";
});

afterEach(() => {
  delete (globalThis as any).__mockSupabaseClient;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  delete process.env.LOCK_LOCATION_SALARY_ENABLED;
});

describe("a deadline read that never returned names itself", () => {
  it("answers deadline-read-timeout, not deadline-empty, when the read is cut off with no room to try again", async () => {
    // 2,500 ms of room: the read's own cap is 2,000, so it is cut off with ~500 left - under the floor a retry needs.
    const { client, reads } = scriptedClient(["hang"]);
    (globalThis as any).__mockSupabaseClient = client;

    const { res, body, timing } = await call(SHAPE, 2500);

    // Before this change the same request answered 503 `deadline-empty`: a claim that this filter set has no jobs,
    // made by a read that never came back.
    expect(res.status, JSON.stringify(body)).toBe(503);
    expect(body.degraded).toBe("deadline-read-timeout");
    expect(res.headers.get("x-cm-degraded")).toBe("deadline-read-timeout");
    expect(body.jobs).toHaveLength(0);
    // Still retryable, and the instrument says which of the two happened.
    expect(res.headers.get("Retry-After")).toBe("2");
    expect(timing).toContain('desc="timed out, nothing served"');
    expect(reads.jobs).toBe(1);
  }, 20000);

  it("still answers deadline-empty when the read answered and found nothing", async () => {
    const { client, reads } = scriptedClient([[]]);
    (globalThis as any).__mockSupabaseClient = client;

    const { res, body } = await call(SHAPE, 2500);

    expect(res.status, JSON.stringify(body)).toBe(503);
    expect(body.degraded).toBe("deadline-empty");
    expect(reads.jobs).toBe(1);
  }, 20000);

  it("takes the single re-read when the read timed out and there is room for one", async () => {
    // 5,000 ms of room: the first read is cut off at 2,000 with ~3,000 left, which is more than a retry needs. Nothing
    // the reader set is relaxable on this shape (work model is dropped by decision), so this read only happens because
    // a timeout is worth retrying on its own.
    const { client, reads } = scriptedClient(["hang", ROWS]);
    (globalThis as any).__mockSupabaseClient = client;

    const { res, body } = await call(SHAPE, 5000);

    expect(res.status, JSON.stringify(body)).toBe(200);
    expect(body.degraded).toBe("deadline-fallback");
    expect(body.jobs.length).toBeGreaterThan(0);
    expect(reads.jobs, "the retry happened").toBe(2);
    // A retry is not a relaxation: nothing the reader set gave way for it. The header still names `work_model`, which
    // is this read's standing drop by decision (READER_DECISIONS.deadline) and not something this retry opened - the
    // point is that the retry itself is not reported as a rung.
    expect(res.headers.get("x-cm-relaxed")).not.toContain("place");
  }, 20000);

  it("names the timeout when the re-read is cut off too", async () => {
    const { client, reads } = scriptedClient(["hang", "hang"]);
    (globalThis as any).__mockSupabaseClient = client;

    const { res, body } = await call(SHAPE, 5000);

    expect(res.status, JSON.stringify(body)).toBe(503);
    expect(body.degraded).toBe("deadline-read-timeout");
    expect(reads.jobs).toBe(2);
  }, 20000);
});
