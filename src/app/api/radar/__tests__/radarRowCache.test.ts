import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  row: null as any,
  jobsReads: 0,
  groupReads: 0,
  ingestReads: 0,
  ingestFinishedAt: null as string | null,
  upserts: [] as any[],
  groupsDelayMs: 0,
  groupsFail: false,
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    // The grouped read is a call on the client. This fixture used to hang `rpc` on the query, so the builder found no
    // function and every cell below quietly exercised the paged read instead.
    rpc: async () => {
      h.groupReads++;
      await new Promise((r) => setTimeout(r, h.groupsDelayMs));
      return h.groupsFail
        ? { data: null, error: { code: "57014", message: "canceling statement due to statement timeout" } }
        : { data: [{ location: "Bengaluru, India", country_code: "IN", remote_scope: null, remote_eligibility: null, total_count: 1, verified_count: 1 }], error: null };
    },
    from: (table: string) => {
      const q: any = {};
      for (const m of ["select", "or", "eq", "in", "order", "limit", "range"]) q[m] = () => q;
      q.maybeSingle = async () => {
        if (table === "radar_aggregate_cache") return { data: h.row, error: null };
        if (table === "ingest_runs") { h.ingestReads++; return { data: h.ingestFinishedAt ? { finished_at: h.ingestFinishedAt } : null, error: null }; }
        return { data: null, error: null };
      };
      q.upsert = async (rows: any[]) => { h.upserts.push(rows[0]); return { error: null }; };
      q.then = (resolve: any) => {
        if (table === "jobs_public") h.jobsReads++;
        return Promise.resolve({ data: [], error: null, count: 0 }).then(resolve);
      };
      return q;
    },
  }),
}));
vi.mock("@/lib/monitoring/sentryServerReporter", () => ({ reportRequestErrorToSentry: vi.fn() }));
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ ctx: { waitUntil: () => {} } }) }));

const goodPayload = { header: { totalActive: 5, totalVerified: 4, dataAsOf: "2026-12-07T00:00:00Z" }, cities: [], countries: {}, worldwideRemote: { id: "w", name: "w", totalCount: 0, verifiedCount: 0, topCompanies: [] }, unlocated: { id: "u", name: "u", totalCount: 0, verifiedCount: 0 } };

/** An hour old, and the last ingest it knows about finished at goodPayload.header.dataAsOf. */
const oldRow = () => ({ payload: goodPayload, computed_at: new Date(Date.now() - 60 * 60 * 1000).toISOString() });
const settle = () => new Promise((r) => setTimeout(r, 50));

async function get() {
  vi.resetModules();
  const { GET } = await import("../route");
  return GET(new Request("https://careermonke.com/api/radar"));
}

beforeEach(() => {
  h.row = null; h.jobsReads = 0; h.groupReads = 0; h.ingestReads = 0; h.upserts = []; h.groupsDelayMs = 0; h.groupsFail = false;
  h.ingestFinishedAt = "2026-12-07T06:00:00Z";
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
    expect(h.ingestReads).toBe(0);
    expect(h.groupReads).toBe(0);
    expect((await res.json()).header.totalActive).toBe(5);
  });

  it("old row, newer ingest: served immediately and a background rebuild starts", async () => {
    h.row = oldRow();
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.headers.get("X-Cache")).toBe("ROW-STALE");
    await vi.waitFor(() => expect(h.upserts.length).toBe(1));
  });

  it("old row, no newer ingest: served, and nothing is counted again", async () => {
    h.ingestFinishedAt = goodPayload.header.dataAsOf;
    h.row = oldRow();
    const res = await get();
    expect(res.status).toBe(200);
    expect((await res.json()).header.totalActive).toBe(5);
    await vi.waitFor(() => expect(h.ingestReads).toBe(1));
    await settle();
    expect(h.groupReads).toBe(0);
    expect(h.jobsReads).toBe(0);
    expect(h.upserts).toHaveLength(0);
  });

  it("old row, no completed ingest to read: a reader rebuilds nothing", async () => {
    h.ingestFinishedAt = null;
    h.row = oldRow();
    await get();
    await vi.waitFor(() => expect(h.ingestReads).toBe(1));
    await settle();
    expect(h.groupReads).toBe(0);
    expect(h.upserts).toHaveLength(0);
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
      h.row = bad; h.groupReads = 0;
      const res = await get();
      expect(res.headers.get("X-Cache")).toBe("MISS");
      expect(h.groupReads).toBe(1);
    }
  });

  it("a build slower than the budget answers 503 with Retry-After instead of hanging, and keeps building", async () => {
    vi.resetModules();
    const { GET } = await import("../route");
    vi.useFakeTimers();
    h.groupsDelayMs = 60_000;
    const pending = GET(new Request("https://careermonke.com/api/radar"));
    await vi.advanceTimersByTimeAsync(13_000);
    const res = await pending;
    expect(res.status).toBe(503);
    expect(res.headers.get("Retry-After")).toBe("5");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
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

  it("old row with a failing grouped read: the corpus is not paged, and a second request within a minute starts nothing", async () => {
    h.groupsFail = true;
    h.row = oldRow();
    vi.resetModules();
    const { GET } = await import("../route");
    await GET(new Request("https://careermonke.com/api/radar"));
    await vi.waitFor(() => expect(h.groupReads).toBeGreaterThan(0));
    await settle();
    const reads = h.groupReads;
    const res = await GET(new Request("https://careermonke.com/api/radar"));
    expect(res.headers.get("X-Cache")).toBe("ROW-STALE");
    await settle();
    expect(h.groupReads).toBe(reads);
    expect(h.jobsReads).toBe(0);
    expect(h.upserts).toHaveLength(0);
  });

  it("no row and a failing grouped read: the client is told to come back, and the corpus is not paged", async () => {
    h.groupsFail = true;
    const res = await get();
    expect(res.status).toBe(503);
    expect(res.headers.get("Retry-After")).toBe("5");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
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

describe("/api/radar cold-miss cooldown (RADAR_MISS_BUILD_COOLDOWN_ENABLED)", () => {
  it("OFF: every cold request starts its own build", async () => {
    delete process.env.RADAR_MISS_BUILD_COOLDOWN_ENABLED;
    h.groupsFail = true;
    vi.resetModules();
    const { GET } = await import("../route");
    await GET(new Request("https://careermonke.com/api/radar"));
    const first = h.groupReads;
    await GET(new Request("https://careermonke.com/api/radar"));
    expect(h.groupReads).toBeGreaterThan(first);
  });
  it("ON: second cold request in the minute is a fast 503 and counts nothing", async () => {
    process.env.RADAR_MISS_BUILD_COOLDOWN_ENABLED = "true";
    h.groupsFail = true;
    vi.resetModules();
    const { GET } = await import("../route");
    await GET(new Request("https://careermonke.com/api/radar"));
    const first = h.groupReads;
    const res = await GET(new Request("https://careermonke.com/api/radar"));
    expect(res.status).toBe(503);
    expect(h.groupReads).toBe(first);
    delete process.env.RADAR_MISS_BUILD_COOLDOWN_ENABLED;
  });
});
