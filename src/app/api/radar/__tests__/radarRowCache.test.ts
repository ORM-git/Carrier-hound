import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  row: null as any,
  jobsReads: 0,
  upserts: [] as any[],
  jobsDelayMs: 0,
  jobsFail: false,
  ingest: (async () => ({ data: null, error: null })) as () => Promise<any>,
  ingestReads: 0,
  waitUntil: 0,
  clients: [] as string[],
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: (_url: string, key: string) => {
    h.clients.push(key);
    return ({
    from: (table: string) => {
      const q: any = {};
      for (const m of ["select", "or", "eq", "in", "order", "limit", "range"]) q[m] = () => q;
      // The reader groups locations in the database when the function is deployed and falls back to the
      // keyed pages otherwise.
      q.rpc = async () => ({ data: null, error: { message: "function not deployed in this fixture" } });
      q.maybeSingle = async () => (table === "radar_aggregate_cache" ? { data: h.row, error: null } : table === "ingest_runs" ? h.ingest() : { data: null, error: null });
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
    });
  },
}));
vi.mock("@/lib/monitoring/sentryServerReporter", () => ({ reportRequestErrorToSentry: vi.fn() }));
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ ctx: { waitUntil: () => { h.waitUntil++; } } }) }));

const goodPayload = { header: { totalActive: 5, totalVerified: 4, dataAsOf: "2026-12-07T00:00:00Z" }, cities: [], countries: {}, worldwideRemote: { id: "w", name: "w", totalCount: 0, verifiedCount: 0, topCompanies: [] }, unlocated: { id: "u", name: "u", totalCount: 0, verifiedCount: 0 } };

async function get() {
  vi.resetModules();
  const { GET } = await import("../route");
  return GET(new Request("https://careermonke.com/api/radar"));
}

beforeEach(() => {
  h.row = null; h.jobsReads = 0; h.upserts = []; h.jobsDelayMs = 0; h.jobsFail = false;
  h.ingest = async () => ({ data: null, error: null }); h.waitUntil = 0; h.clients = [];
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
    await vi.advanceTimersByTimeAsync(60_000);
    vi.useRealTimers();
    await vi.waitFor(() => expect(h.upserts.length).toBe(1));
  });

  // 27 Dec 2026: this cell used to assert that a request without the service key still answered "MISS" - which it
  // could only do by falling back to the anon key and failing closed deeper in, as "permission denied for function
  // radar_location_groups". The contract now is that the route refuses before it builds a client and says which
  // variable is missing; the fallback cells below pin that.
  it("without the service role key the route refuses and names the variable", async () => {
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon";
    h.row = { payload: goodPayload, computed_at: new Date().toISOString() };
    const res = await get();
    expect(res.status).toBe(500);
    expect((await res.json()).error).toContain("SUPABASE_SERVICE_ROLE_KEY");
    expect(h.clients, "no client is built").toEqual([]);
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

describe("/api/radar stored row freshness follows the newest completed ingest", () => {
  const DATA_AS_OF = goodPayload.header.dataAsOf;
  const NEWER = "2026-12-07T01:51:00Z";
  const row = (ageMinutes: number, payload: any = goodPayload) => ({ payload, computed_at: new Date(Date.now() - ageMinutes * 60_000).toISOString() });
  const finished = (finished_at: string | null) => async () => ({ data: { finished_at }, error: null });
  // A scheduled rebuild shows in two places: the task handed to waitUntil, and the read of jobs_public it does.
  const outcome = async () => {
    const res = await get();
    await new Promise((r) => setTimeout(r, 30));
    return { cache: res.headers.get("X-Cache"), scheduled: h.waitUntil, jobsReads: h.jobsReads > 0 };
  };
  const FRESH = { cache: "ROW-HIT", scheduled: 0, jobsReads: false };
  const REBUILD = { cache: "ROW-STALE", scheduled: 1, jobsReads: true };

  it("a row older than 15 minutes whose dataAsOf is the newest finish schedules no rebuild", async () => {
    h.row = row(74);
    h.ingest = finished(DATA_AS_OF);
    expect(await outcome()).toEqual(FRESH);
  });

  it("the same old row, built after a finish that its dataAsOf is behind, does schedule one", async () => {
    h.row = row(74);
    h.ingest = finished(NEWER);
    expect(await outcome()).toEqual(REBUILD);
  });

  it("a row younger than 15 minutes whose dataAsOf is behind the newest finish schedules one too", async () => {
    h.row = row(1);
    h.ingest = finished(NEWER);
    expect(await outcome()).toEqual(REBUILD);
  });

  it("a dataAsOf after the newest finish is fresh", async () => {
    h.row = row(74, { ...goodPayload, header: { ...goodPayload.header, dataAsOf: NEWER } });
    h.ingest = finished(DATA_AS_OF);
    expect(await outcome()).toEqual(FRESH);
  });

  it.each([
    ["no completed ingest", async () => ({ data: null, error: null }), goodPayload],
    ["the finish read answers an error", async () => ({ data: null, error: { message: "permission denied" } }), goodPayload],
    // Only the route's own read throws: the rebuild asks for the same finish next, and it must still run.
    ["the finish read throws", () => (h.ingestReads++ ? Promise.resolve({ data: null, error: null }) : Promise.reject(new Error("network"))), goodPayload],
    ["the row has no dataAsOf", finished(DATA_AS_OF), { ...goodPayload, header: { ...goodPayload.header, dataAsOf: null } }],
  ])("%s: the 15-minute clock decides", async (_name, ingest, payload) => {
    h.ingest = ingest;
    h.ingestReads = 0;
    h.row = row(14, payload);
    expect(await outcome()).toEqual(FRESH);
    h.ingestReads = 0;
    h.row = row(16, payload);
    expect(await outcome()).toEqual(REBUILD);
  });

  it("a finish read that hangs holds the answer for one second, then the clock decides", async () => {
    h.row = row(14);
    h.ingest = () => new Promise(() => {});
    vi.resetModules();
    const { GET } = await import("../route");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let answered = false;
    const pending = GET(new Request("https://careermonke.com/api/radar")).finally(() => { answered = true; });
    const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };
    await vi.advanceTimersByTimeAsync(999);
    await settle();
    expect(answered).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect((await pending).headers.get("X-Cache")).toBe("ROW-HIT");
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

// The service key is required, not preferred (27 Dec). The old fallback built a client from the anon key, and every
// read then failed closed with "permission denied for function radar_location_groups" - so a missing env var looked
// like a grants problem. These cells pin the check to the variable itself, before any client exists.
describe("the service key is required, not preferred", () => {
  it("fails with the variable named, builds no client and attempts no rebuild", async () => {
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "fixture-anon-key";
    const res = await get();
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.error, "the error names the variable").toContain("SUPABASE_SERVICE_ROLE_KEY");
    expect(h.clients, "no client is built without the service key").toEqual([]);
    expect(h.jobsReads, "no rebuild is attempted").toBe(0);
    expect(h.upserts.length, "nothing is written").toBe(0);
  });

  it("does not fall back to the anon key when both are present", async () => {
    h.row = { payload: goodPayload, computed_at: new Date().toISOString() };
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "fixture-anon-key";
    const res = await get();
    expect(res.status).toBe(200);
    expect(h.clients).toEqual(["fixture-service-key"]);
  });
});
