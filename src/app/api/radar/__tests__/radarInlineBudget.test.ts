import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The cold path may not finish a 405k-row aggregate inside one request. It gets a page budget, and running out of it
 * must defer the full rebuild and answer "warming up" - never publish a partial read as a healthy radar.
 *
 * The subtle half: when the WALL CLOCK wins the race rather than the page budget, the deferred work must still be the
 * uncapped rebuild. Deferring the capped promise lets it throw RadarAggregateIncompleteError in the background, write
 * no row, and leave the radar un-repaired - worse than the timeout it was meant to soften.
 */
const h = vi.hoisted(() => ({
  builds: [] as { maxPages?: number }[],
  deferred: 0,
  cappedDelayMs: 0,
  fullDelayMs: 0,
  failWith: "",
}));

const PAYLOAD = {
  header: { totalActive: 405361, totalVerified: 0, dataAsOf: "2026-12-11T00:00:00Z" },
  cities: [], countries: {}, worldwideRemote: { id: "w", name: "w", totalCount: 0, verifiedCount: 0, topCompanies: [] },
  unlocated: { id: "u", name: "u", totalCount: 0, verifiedCount: 0 },
};

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

vi.mock("@/lib/jobs/radarAggregate", async () => {
  const actual: any = await vi.importActual("@/lib/jobs/radarAggregate");
  return {
    ...actual,
    buildRadarPayload: async (_sb: any, options: { maxPages?: number } = {}) => {
      h.builds.push({ ...options });
      if (h.failWith) throw new Error(h.failWith);
      if (options.maxPages) {
        if (h.cappedDelayMs) await sleep(h.cappedDelayMs);
        throw new actual.RadarAggregateIncompleteError(
          `Radar aggregate read stopped after ${options.maxPages} pages (120000 rows) before the end of jobs_public`,
        );
      }
      if (h.fullDelayMs) await sleep(h.fullDelayMs);
      // Default: the full rebuild never settles here, so a background build finishing mid-test cannot populate the
      // route's in-memory cache and turn the next case's expected 503 into a 200.
      if (h.fullDelayMs === 0) return new Promise(() => {});
      return PAYLOAD;
    },
  };
});
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    from: () => {
      const q: any = {};
      for (const m of ["select", "or", "eq", "order", "limit", "gt", "range"]) q[m] = () => q;
      q.maybeSingle = async () => ({ data: null, error: null });
      q.upsert = async () => ({ error: null });
      q.then = (resolve: any) => Promise.resolve({ data: null, error: null }).then(resolve);
      return q;
    },
  }),
}));
vi.mock("@/lib/monitoring/sentryErrorReporter", () => ({ reportRequestErrorToSentry: vi.fn() }));
vi.mock("@cloudflare/next-on-pages", () => ({
  getRequestContext: () => ({ ctx: { waitUntil: (p: any) => { h.deferred++; void p; } } }),
}));

async function get() {
  vi.resetModules();
  const { GET } = await import("../route");
  return GET(new Request("https://careermonke.com/api/radar"));
}

beforeEach(() => {
  h.builds = [];
  h.deferred = 0;
  h.cappedDelayMs = 0;
  h.fullDelayMs = 0;
  h.failWith = "";
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://fixture.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "fixture-service-key";
});
afterEach(() => {
  vi.useRealTimers();
});

describe("/api/radar cold path page budget", () => {
  it("asks for the inline build with a page budget", async () => {
    const res = await get();
    expect(res.status).toBe(503);
    expect(h.builds[0]).toEqual({ maxPages: 120 });
  });

  it("answers warming up rather than a partial aggregate", async () => {
    const res = await get();
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.error).toBe("warming up");
    expect(body.header).toBeUndefined();
  });

  it("defers the full, unbudgeted rebuild after the response", async () => {
    await get();
    expect(h.deferred).toBe(1);
    expect(h.builds.some((b) => b.maxPages === undefined)).toBe(true);
  });

  it("does not defer anything when the inline build fails for a reason that is not the budget", async () => {
    // A plain failure is the route's error path: no payload, no deferred work, and no rejected promise left floating
    // (vitest fails the whole run on an unhandled rejection, which is how this slipped past the suite the first time).
    h.failWith = "boom";
    const res = await get();
    expect(res.status).toBe(500);
    expect(h.deferred).toBe(0);
  });

  it("still defers an uncapped rebuild when the wall clock wins the race, not the page budget", { timeout: 15000 }, async () => {
    // QA's reproduction: the capped build is slower than the route's 12s wall clock, so the timer wins the race while
    // the capped promise is still in flight. The deferred work must be the uncapped rebuild.
    vi.resetModules();
    const { GET } = await import("../route"); // import before faking timers: module loading must not be faked
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    h.cappedDelayMs = 20_000;
    h.fullDelayMs = 0;

    const pending = GET(new Request("https://careermonke.com/api/radar"));
    await vi.advanceTimersByTimeAsync(1); // let the request reach the inline build
    expect(h.builds).toEqual([{ maxPages: 120 }]);
    await vi.advanceTimersByTimeAsync(12_000); // the route's wall clock fires
    expect(h.builds).toEqual([{ maxPages: 120 }]); // nothing uncapped yet: the capped build has not failed
    await vi.advanceTimersByTimeAsync(10_000); // the capped build now rejects with the incomplete error
    expect(h.builds).toEqual([{ maxPages: 120 }, {}]); // and the deferred chain starts the uncapped rebuild
    const res = await pending;
    expect(res.status).toBe(503);
    expect(h.deferred).toBe(1);
  });
});
