import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  row: null as any,
  jobsReads: 0,
  upserts: [] as any[],
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    from: (table: string) => {
      const q: any = {};
      for (const m of ["select", "or", "eq", "order", "limit", "range"]) q[m] = () => q;
      q.maybeSingle = async () => (table === "radar_aggregate_cache" ? { data: h.row, error: null } : { data: null, error: null });
      q.upsert = async (rows: any[]) => { h.upserts.push(rows[0]); return { error: null }; };
      q.then = (resolve: any) => {
        if (table === "jobs_public" || table === "jobs") h.jobsReads++;
        return Promise.resolve({ data: null, error: null, count: 0 }).then(resolve);
      };
      return q;
    },
  }),
}));
vi.mock("@/lib/monitoring/sentryErrorReporter", () => ({ reportRequestErrorToSentry: vi.fn() }));
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ ctx: { waitUntil: () => {} } }) }));

const goodPayload = { header: { totalActive: 5, totalVerified: 4, dataAsOf: "2026-12-07T00:00:00Z" }, cities: [], countries: {}, worldwideRemote: { id: "w", name: "w", totalCount: 0, verifiedCount: 0, topCompanies: [] }, unlocated: { id: "u", name: "u", totalCount: 0, verifiedCount: 0 } };

async function get() {
  vi.resetModules();
  const { GET } = await import("../route");
  return GET(new Request("https://careermonke.com/api/radar"));
}

beforeEach(() => {
  h.row = null; h.jobsReads = 0; h.upserts = [];
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://fixture.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "fixture-service-key";
});
afterEach(() => { vi.useRealTimers(); });

describe("/api/radar serves the stored snapshot and never rebuilds", () => {
  it("fresh row: served, no database job read, age header present", async () => {
    h.row = { payload: goodPayload, computed_at: new Date().toISOString(), captured_at: new Date().toISOString() };
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.headers.get("X-Cache")).toBe("ROW-HIT");
    expect(h.jobsReads).toBe(0);
    expect(res.headers.get("X-Snapshot-Age-Seconds")).toBe("0");
    expect((await res.json()).header.totalActive).toBe(5);
  });

  it("stale row: served with its real age and no rebuild is started", async () => {
    const hourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    h.row = { payload: goodPayload, computed_at: hourAgo, captured_at: hourAgo };
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.headers.get("X-Cache")).toBe("ROW-STALE");
    expect(Number(res.headers.get("X-Snapshot-Age-Seconds"))).toBeGreaterThanOrEqual(3599);
    expect(h.jobsReads).toBe(0);
    expect(h.upserts).toHaveLength(0);
  });

  it("age comes from captured_at, not from the row's write time", async () => {
    h.row = { payload: goodPayload, computed_at: new Date().toISOString(), captured_at: new Date(Date.now() - 25_000).toISOString() };
    const res = await get();
    expect(Number(res.headers.get("X-Snapshot-Age-Seconds"))).toBeGreaterThanOrEqual(24);
  });

  it("missing row: 503 that says the snapshot has not been built, and nothing is built on the request path", async () => {
    const res = await get();
    expect(res.status).toBe(503);
    expect(res.headers.get("Retry-After")).toBe("60");
    expect((await res.json()).error).toMatch(/not been built/);
    expect(h.jobsReads).toBe(0);
    expect(h.upserts).toHaveLength(0);
  });

  it("empty or malformed row is treated as missing", async () => {
    for (const bad of [
      { payload: {}, computed_at: new Date().toISOString(), captured_at: new Date().toISOString() },
      { payload: { header: { totalActive: 0 }, cities: [] }, computed_at: new Date().toISOString(), captured_at: new Date().toISOString() },
      { payload: [], computed_at: "x", captured_at: "x" },
    ]) {
      h.row = bad;
      const res = await get();
      expect(res.status).toBe(503);
      expect(h.upserts).toHaveLength(0);
    }
  });

  it("without the service role key there is no snapshot read and no build", async () => {
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon";
    h.row = { payload: goodPayload, computed_at: new Date().toISOString(), captured_at: new Date().toISOString() };
    const res = await get();
    expect(res.status).toBe(500);
    expect(h.upserts).toHaveLength(0);
  });
});

describe("radar row size cap counts UTF-8 bytes", () => {
  it("refuses a payload under 250,000 characters but over the byte cap, and accepts a small multi-byte one", async () => {
    const { writeRadarCacheRow } = await import("@/lib/cache/radarAggregateRow");
    const upsert = vi.fn(async () => ({ error: null }));
    const db: any = { from: () => ({ upsert }) };
    const capturedAt = new Date();
    // 100,000 three-byte characters = 100,000 chars but 300,000 bytes
    const big = { ...goodPayload, cities: [{ name: "日".repeat(100_000) }] };
    expect(JSON.stringify(big).length).toBeLessThan(250_000);
    expect(await writeRadarCacheRow(db, big, capturedAt)).toBe(false);
    expect(upsert).not.toHaveBeenCalled();
    const small = { ...goodPayload, cities: [{ name: "日本".repeat(10) }] };
    expect(await writeRadarCacheRow(db, small, capturedAt)).toBe(true);
    const sent = (upsert.mock.calls[0] as any)[0][0];
    expect(sent.payload_bytes).toBe(new TextEncoder().encode(JSON.stringify(small)).length);
  });

  it("refuses a write with no read time, so a row can never claim to be fresher than its data", async () => {
    const { writeRadarCacheRow } = await import("@/lib/cache/radarAggregateRow");
    const upsert = vi.fn(async () => ({ error: null }));
    const db: any = { from: () => ({ upsert }) };
    expect(await writeRadarCacheRow(db, goodPayload, new Date("nonsense"))).toBe(false);
    expect(await writeRadarCacheRow(db, goodPayload, undefined as any)).toBe(false);
    expect(upsert).not.toHaveBeenCalled();
  });
});
