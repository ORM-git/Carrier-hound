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
    // The aggregate asks for grouped counts first (radar_location_groups) and then fills topCompanies with a bounded
    // second query against jobs_public.
    rpc: async (name: string) => {
      if (name !== "radar_location_groups") return { data: null, error: { message: "unexpected rpc" } };
      return { data: [{ country_code: "IN", location: "Bengaluru, India", remote_scope: null, remote_eligibility: null, total_count: 1, verified_count: 1 }], error: null };
    },
    from: (table: string) => {
      const q: any = {};
      for (const m of ["select", "or", "eq", "in", "order", "limit", "range"]) q[m] = () => q;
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
vi.mock("@/lib/monitoring/sentryErrorReporter", () => ({ reportRequestErrorToSentry: vi.fn() }));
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

  it("stale row: served immediately and a background rebuild starts", async () => {
    h.row = { payload: goodPayload, computed_at: new Date(Date.now() - 60 * 60 * 1000).toISOString() };
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.headers.get("X-Cache")).toBe("ROW-STALE");
    await vi.waitFor(() => expect(h.upserts.length).toBe(1));
  });

  it("missing row: builds, answers, and writes the row", async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.headers.get("X-Cache")).toBe("MISS");
    expect(h.upserts).toHaveLength(1);
    expect(h.upserts[0].id).toBe(1);
    expect(h.upserts[0].total_active).toBe(1);
  });

  it("empty or malformed row is treated as missing", async () => {
    for (const bad of [{ payload: {}, computed_at: new Date().toISOString() }, { payload: { header: { totalActive: 0 }, cities: [] }, computed_at: new Date().toISOString() }, { payload: [], computed_at: "x" }]) {
      h.row = bad; h.jobsReads = 0;
      const res = await get();
      expect(res.headers.get("X-Cache")).toBe("MISS");
      expect(h.jobsReads).toBeGreaterThan(0);
    }
  });

  it("a build slower than the budget answers 503 with Retry-After instead of hanging, and keeps building", async () => {
    vi.resetModules();
    const { GET } = await import("../route");
    vi.useFakeTimers();
    h.jobsDelayMs = 60_000;
    const pending = GET(new Request("https://careermonke.com/api/radar"));
    await vi.advanceTimersByTimeAsync(13_000);
    const res = await pending;
    expect(res.status).toBe(503);
    expect(res.headers.get("Retry-After")).toBe("5");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    // Two delayed reads per build now: the exact active count, then the bounded company sample.
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.advanceTimersByTimeAsync(60_000);
    vi.useRealTimers();
    await vi.waitFor(() => expect(h.upserts.length).toBe(1));
  });

  it("without the service role key the row is not read or written", async () => {
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon";
    h.row = { payload: goodPayload, computed_at: new Date().toISOString() };
    const res = await get();
    expect(res.headers.get("X-Cache")).toBe("MISS");
    expect(h.upserts).toHaveLength(0);
  });

  it("stale row with a failing rebuild: a second request within a minute does not start another rebuild", async () => {
    h.jobsFail = true;
    h.row = { payload: goodPayload, computed_at: new Date(Date.now() - 60 * 60 * 1000).toISOString() };
    vi.resetModules();
    const { GET } = await import("../route");
    await GET(new Request("https://careermonke.com/api/radar"));
    await vi.waitFor(() => expect(h.jobsReads).toBeGreaterThan(0));
    await new Promise((r) => setTimeout(r, 50));
    const reads = h.jobsReads;
    const res = await GET(new Request("https://careermonke.com/api/radar"));
    expect(res.headers.get("X-Cache")).toBe("ROW-STALE");
    await new Promise((r) => setTimeout(r, 50));
    expect(h.jobsReads).toBe(reads);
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

describe("/api/radar cold-miss cooldown (RADAR_MISS_BUILD_COOLDOWN_ENABLED)", () => {
  it("OFF: every cold request starts its own build", async () => {
    delete process.env.RADAR_MISS_BUILD_COOLDOWN_ENABLED;
    h.jobsFail = true;
    vi.resetModules();
    const { GET } = await import("../route");
    await GET(new Request("https://careermonke.com/api/radar"));
    const first = h.jobsReads;
    await GET(new Request("https://careermonke.com/api/radar"));
    expect(h.jobsReads).toBeGreaterThan(first);
  });
  it("ON: second cold request in the minute is a fast 503 and reads no jobs", async () => {
    process.env.RADAR_MISS_BUILD_COOLDOWN_ENABLED = "true";
    h.jobsFail = true;
    vi.resetModules();
    const { GET } = await import("../route");
    await GET(new Request("https://careermonke.com/api/radar"));
    const first = h.jobsReads;
    const res = await GET(new Request("https://careermonke.com/api/radar"));
    expect(res.status).toBe(503);
    expect(h.jobsReads).toBe(first);
    delete process.env.RADAR_MISS_BUILD_COOLDOWN_ENABLED;
  });
});
