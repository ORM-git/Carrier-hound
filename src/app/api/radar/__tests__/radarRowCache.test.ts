import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  row: null as any,
  jobsReads: 0,
  upserts: [] as any[],
  jobsDelayMs: 0,
  jobsFail: false,
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    from: (table: string) => {
      const q: any = {};
      for (const m of ["select", "or", "eq", "in", "order", "limit", "range"]) q[m] = () => q;
      // The reader groups locations in the database when the function is deployed and falls back to the
      // keyed pages otherwise.
      q.rpc = async () => ({ data: null, error: { message: "function not deployed in this fixture" } });
      q.maybeSingle = async () => (table === "radar_aggregate_cache" ? { data: h.row, error: null } : { data: null, error: null });
      q.upsert = async (rows: any[]) => { h.upserts.push(rows[0]); return { error: null }; };
      q.then = (resolve: any) => {
        if (table === "jobs_public") {
          h.jobsReads++;
          const out: any = h.jobsFail ? { data: null, count: null, error: { message: 'boom' } } : { data: [{ id: "a", company: "Acme", title: "Dev", location: "Bengaluru, India", country_code: "IN", remote_scope: null, remote_eligibility: null, verified: true }], count: 1, error: null };
          return new Promise((r) => setTimeout(() => r(out), h.jobsDelayMs)).then(resolve);
        }
        return Promise.resolve({ data: null, error: null, count: 0 }).then(resolve);
      };
      return q;
    },
  }),
}));
vi.mock("@/lib/monitoring/sentryServerReporter", () => ({ reportRequestErrorToSentry: vi.fn() }));
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ ctx: { waitUntil: () => {} } }) }));

const goodPayload = { header: { totalActive: 5, totalVerified: 4, dataAsOf: "2026-12-07T00:00:00Z" }, cities: [], countries: {}, worldwideRemote: { id: "w", name: "w", totalCount: 0, verifiedCount: 0, topCompanies: [] }, unlocated: { id: "u", name: "u", totalCount: 0, verifiedCount: 0 } };

async function get() {
  vi.resetModules();
  const { GET } = await import("../route");
  return GET(new Request("https://careermonke.com/api/radar"));
}

beforeEach(() => {
  h.row = null; h.jobsReads = 0; h.upserts = []; h.jobsDelayMs = 0; h.jobsFail = false;
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://fixture.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "fixture-service-key";
});
afterEach(() => { vi.useRealTimers(); });

describe("/api/radar stored aggregate row", () => {
  it("fresh row: served without reading jobs_public", async () => {
    h.row = { payload: goodPayload, computed_at: new Date().toISOString() };
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.headers.get("X-Cache")).toBe("ROW-HIT");
    expect(h.jobsReads).toBe(0);
    expect((await res.json()).header.totalActive).toBe(5);
  });

  it("stale row: served, marked stale, and no build starts", async () => {
    // Owner, 26 Dec 2026: the reader path stops building. The refresh rides the ingest run, so a stale row is served as
    // it is, with a header that says so - an older payload is honest, a reader paying 18.6s for the cron's work is not.
    h.row = { payload: goodPayload, computed_at: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString() };
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.headers.get("X-Cache")).toBe("ROW-STALE");
    expect(res.headers.get("X-Radar-Stale")).toBe("1");
    expect((await res.json()).header.totalActive).toBe(5);
    await new Promise((r) => setTimeout(r, 50));
    expect(h.jobsReads).toBe(0);
    expect(h.upserts).toHaveLength(0);
  });

  it("missing row: answers 503 warming up without building anything", async () => {
    // A cold row means the ingest run has not written one yet. The reader is told to retry rather than made to pay for
    // a rebuild the pipeline owns, and this route never reads jobs_public on any path now.
    const res = await get();
    expect(res.status).toBe(503);
    expect(res.headers.get("Retry-After")).toBe("5");
    expect(res.headers.get("X-Radar-Cold")).toBe("1");
    expect(h.jobsReads).toBe(0);
    expect(h.upserts).toHaveLength(0);
  });

  it("empty or malformed row is treated as missing, and answered as warming up", async () => {
    for (const bad of [{ payload: {}, computed_at: new Date().toISOString() }, { payload: { header: { totalActive: 0 }, cities: [] }, computed_at: new Date().toISOString() }, { payload: [], computed_at: "x" }]) {
      h.row = bad; h.jobsReads = 0;
      const res = await get();
      expect(res.status).toBe(503);
      expect(res.headers.get("X-Radar-Cold")).toBe("1");
      expect(h.jobsReads).toBe(0);
    }
  });

  it("a cold row answers 503 at once instead of holding the request for a build", async () => {
    vi.resetModules();
    const { GET } = await import("../route");
    h.jobsDelayMs = 60_000;
    const started = Date.now();
    const res = await GET(new Request("https://careermonke.com/api/radar"));
    // No 12s budget to wait out: there is no build to wait for.
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(res.status).toBe(503);
    expect(res.headers.get("Retry-After")).toBe("5");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(h.jobsReads).toBe(0);
  });

  it("without the service role key the row is not read or written", async () => {
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon";
    h.row = { payload: goodPayload, computed_at: new Date().toISOString() };
    const res = await get();
    expect(res.status).toBe(503);
    expect(res.headers.get("X-Radar-Cold")).toBe("1");
    expect(h.upserts).toHaveLength(0);
    expect(h.jobsReads).toBe(0);
  });

  it("two stale requests both serve the row and neither reads jobs_public", async () => {
    h.jobsFail = true;
    h.row = { payload: goodPayload, computed_at: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString() };
    vi.resetModules();
    const { GET } = await import("../route");
    const first = await GET(new Request("https://careermonke.com/api/radar"));
    const second = await GET(new Request("https://careermonke.com/api/radar"));
    expect(first.headers.get("X-Radar-Stale")).toBe("1");
    expect(second.headers.get("X-Radar-Stale")).toBe("1");
    expect(h.jobsReads).toBe(0);
    expect(h.upserts).toHaveLength(0);
  });
});

describe("radar row size cap counts UTF-8 bytes", () => {
  it("refuses a payload under 250,000 characters but over the byte cap, and accepts a small multi-byte one", async () => {
    const { writeRadarCacheRow } = await import("@/lib/cache/radarAggregateRow");
    const upsert = vi.fn(async () => ({ error: null }));
    const db: any = { from: () => ({ upsert }) };
    // 100,000 three-byte characters = 100,000 chars but 300,000 bytes
    const big = { ...goodPayload, cities: [{ name: "日".repeat(100_000) }] };
    expect(JSON.stringify(big).length).toBeLessThan(250_000);
    expect(await writeRadarCacheRow(db, big)).toBe(false);
    expect(upsert).not.toHaveBeenCalled();
    const small = { ...goodPayload, cities: [{ name: "日本".repeat(10) }] };
    expect(await writeRadarCacheRow(db, small)).toBe(true);
    const sent = (upsert.mock.calls[0] as any)[0][0];
    expect(sent.payload_bytes).toBe(new TextEncoder().encode(JSON.stringify(small)).length);
  });
});

describe("/api/radar cold rows never build, flag or no flag", () => {
  it("no cold request reads jobs_public, with the cooldown flag off", async () => {
    delete process.env.RADAR_MISS_BUILD_COOLDOWN_ENABLED;
    vi.resetModules();
    const { GET } = await import("../route");
    await GET(new Request("https://careermonke.com/api/radar"));
    await GET(new Request("https://careermonke.com/api/radar"));
    expect(h.jobsReads).toBe(0);
  });
  it("no cold request reads jobs_public, with the cooldown flag on", async () => {
    process.env.RADAR_MISS_BUILD_COOLDOWN_ENABLED = "true";
    vi.resetModules();
    const { GET } = await import("../route");
    const res = await GET(new Request("https://careermonke.com/api/radar"));
    expect(res.status).toBe(503);
    expect(h.jobsReads).toBe(0);
    delete process.env.RADAR_MISS_BUILD_COOLDOWN_ENABLED;
  });
});
