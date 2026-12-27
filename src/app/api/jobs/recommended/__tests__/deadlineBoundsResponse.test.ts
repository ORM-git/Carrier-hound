/**
 * The request's deadline has to bound the request, not just the handler.
 *
 * Measured on the deadline path, 18 Dec: a 6500ms handler deadline produced an 8490ms wall, because two things sat
 * outside the clock. The platform flag read was awaited BEFORE the deadline was armed, so its cost (345ms from a
 * browser, 0.9-1.7s from an independent client in the route's own note) was in front of the only bound the request
 * has. And the deadline answer's own reads - entitlement 700ms, answers 400ms, cheap read 2000ms - ran after the
 * deadline had already fired, which is how the same route could reach 9600ms.
 *
 * These cases assert the invariant rather than the numbers: whatever the flag costs and whatever the fallback does,
 * the response lands at the deadline and not past it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Its own mock of the flag module, deliberately: the flag read is the thing whose position moved, so it has to be the
// thing this file controls. A slow read is what turns "the clock starts at the wrapper" into a measurable overrun.
const flagState = vi.hoisted(() => ({ delayMs: 0, reads: 0 }));
vi.mock("@/lib/flags/flagOverrides", () => ({
  runtimeFlagOn: async () => {
    flagState.reads += 1;
    if (flagState.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, flagState.delayMs));
    return false;
  },
}));
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));
const DEADLINE_MS = 800;
const FLAG_MS = 400;

// Reads issued before the deadline hang (that is the handler); reads issued after it answer (that is the deadline
// answer's own reads). Time-based rather than counted, so the handler cannot sneak past the deadline by issuing a
// second read.

/**
 * A database that hangs until the deadline and answers after it.
 *
 * The handler's reads never settle, which is what makes the deadline fire. Reads issued at or after the deadline
 * resolve with one jobs row, so the deadline answer's own reads can be seen doing their job rather than only being
 * timed: that is the difference between granting an allowance and using it, and it is the assertion that catches a
 * change which grants the allowance and then never reads anything with it.
 */
const DEADLINE_INSTANT = () => startedAt + DEADLINE_MS;
let startedAt = 0;
// Case one needs a database that never answers, so the deadline is the only thing that can reply. Case two needs one
// that answers once the deadline has fired, so the deadline answer's own read can be seen returning rows.
let answerAfterDeadline = false;

function jobRow() {
  return {
    id: "job-1",
    title: "Nashik Engineer",
    company: "Co job-1",
    company_id: "co_job-1",
    category: "engineering",
    remote: false,
    remote_scope: "onsite",
    job_type: "full-time",
    location: "Nashik, India",
    country_code: "IN",
    country: "IN",
    salary_min: 100000,
    salary_max: 120000,
    currency: "INR",
    salary_period: "year",
    salary_text: "100k - 120k",
    source_type: "direct",
    source: "direct",
    status: "active",
    is_active: true,
    posted_at: new Date().toISOString(),
    created_at: new Date().toISOString(),
  };
}

function hangingClient() {
  const builder: any = {};
  const read = () => {
    if (!answerAfterDeadline || Date.now() < DEADLINE_INSTANT()) return new Promise(() => {});
    return new Promise((resolve) => setTimeout(() => resolve({ data: [jobRow()], count: 1, error: null }), 20));
  };
  for (const method of ["select", "eq", "in", "or", "order", "range", "limit", "is", "not", "gte", "lte", "ilike", "filter", "match", "insert", "update", "upsert", "returns", "abortSignal"]) {
    builder[method] = () => builder;
  }
  builder.maybeSingle = read;
  builder.single = read;
  // A thenable is assimilated by Promise.resolve, which calls then(resolve, reject) and waits for the callback to be
  // invoked. A then that ignores its arguments never settles the promise the route awaits, and the route reads that as
  // "the read timed out" - which is how this fixture first produced an empty answer with a comment claiming rows.
  builder.then = (onFulfilled: any, onRejected: any) => read().then(onFulfilled, onRejected);
  builder.catch = () => builder;
  return { from: () => builder, rpc: () => builder, auth: { getUser: read } };
}

beforeEach(() => {
  flagState.delayMs = 0;
  flagState.reads = 0;
  answerAfterDeadline = false;
  startedAt = Date.now();
  (globalThis as any).__mockSupabaseClient = hangingClient();
  process.env.RECOMMENDED_RESPONSE_DEADLINE_MS = String(DEADLINE_MS);
});

afterEach(() => {
  delete (globalThis as any).__mockSupabaseClient;
  vi.unstubAllGlobals();
  delete process.env.RECOMMENDED_RESPONSE_DEADLINE_MS;
});

describe("the request deadline bounds the request", () => {
  it("counts the platform flag read inside the clock instead of in front of it", async () => {
    flagState.delayMs = FLAG_MS;
    const { GET } = await import("@/app/api/jobs/recommended/route");
    const started = Date.now();
    const res = await GET(new Request("http://localhost/api/jobs/recommended?page=1&pageSize=5"));
    const elapsed = Date.now() - started;

    expect(res).toBeInstanceOf(Response);
    expect(flagState.reads).toBe(1);
    // The deadline the wrapper was given is what the flag read left of it: 800ms minus the 400ms already spent, not a
    // fresh 800. The header carries that number (it is the deadline's own span on this path), so the claim is checked
    // against the instrument rather than inferred from a wall clock that now includes the allowance.
    // The shape has to be the deadline answer's, or the number below is a span from some other path entirely. With
    // nothing answering at all, that answer is the TIMED-OUT one (27 Dec 2026): this cell used to assert
    // `deadline-empty` here, which is the claim the change of that date removed - a read that never returned is not a
    // table with nothing in it, and the two now carry different names. The fixture is unchanged; only the name it
    // expects is, because the old name was the defect this cell happened to pin.
    expect(res.headers.get("x-cm-degraded")).toBe("deadline-read-timeout");
    // The deadline answer says who it was for as well (owner report, 21 Dec): this request carries no bearer, so it
    // is a guest answer, and a lane reading this page can now tell that from an unscored signed-in page - the two
    // look identical on screen and were confused for each other three times in one day.
    expect(res.headers.get("x-cm-viewer")).toBe("guest");
    const deadlineSpan = Number(/total;dur=(\d+)/.exec(res.headers.get("Server-Timing") ?? "")?.[1] ?? NaN);
    expect(Number.isFinite(deadlineSpan)).toBe(true);
    expect(deadlineSpan).toBeLessThan(DEADLINE_MS - FLAG_MS + 150);
    // The response is still bounded, by the deadline plus the allowance the fallback is given.
    expect(elapsed).toBeLessThan(DEADLINE_MS + 3100 + 500);
  }, 15000);

  it("gives the deadline answer its allowance, so its cheap read can actually run", async () => {
    flagState.delayMs = FLAG_MS;
    answerAfterDeadline = true;
    const { GET } = await import("@/app/api/jobs/recommended/route");
    const started = Date.now();
    const res = await GET(new Request("http://localhost/api/jobs/recommended?page=1&pageSize=5"));
    const body = await res.json();
    const elapsed = Date.now() - started;

    expect(res).toBeInstanceOf(Response);
    // The reader's side of the allowance, in the two ways it can fail: an answer whose reads were given no room comes
    // back with nothing at all, and one that was granted room but never used it comes back the same way. The rows are
    // the assertion; the timing only says the room was real.
    expect(Array.isArray(body.jobs)).toBe(true);
    expect(body.jobs.length).toBeGreaterThan(0);
    // The ceiling this patch names: the deadline plus the allowance the fallback is given, and not a millisecond more.
    expect(elapsed).toBeGreaterThanOrEqual(DEADLINE_MS - 50);
    expect(elapsed).toBeLessThan(DEADLINE_MS + 3100 + 500);
  }, 20000);
});
