import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The cold path may not finish a 405k-row aggregate inside one request. It gets a page budget, and running out of it
 * must defer the full rebuild and answer "warming up" - never publish a partial read as a healthy radar.
 */
const h = vi.hoisted(() => ({
  builds: [] as { maxPages?: number }[],
  deferred: 0,
}));

vi.mock("@/lib/jobs/radarAggregate", async () => {
  const actual: any = await vi.importActual("@/lib/jobs/radarAggregate");
  return {
    ...actual,
    buildRadarPayload: async (_sb: any, options: { maxPages?: number } = {}) => {
      h.builds.push(options);
      if (options.maxPages) {
        throw new actual.RadarAggregateIncompleteError(
          `Radar aggregate read stopped after ${options.maxPages} pages (120000 rows) before the end of jobs_public`,
        );
      }
      // The deferred full rebuild never settles here: a background build finishing mid-test would populate the
      // route's in-memory cache and make the next case answer 200 instead of the 503 under test.
      return new Promise(() => {});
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
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://fixture.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "fixture-service-key";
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
});
