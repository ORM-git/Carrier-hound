import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Fake supabase-js modelling the two reads the route may make:
//   1. the live sample: select("category") with no .in() -> one early-stopping read
//   2. the existence probe: select("id") with .in("category", values) and limit(1)
// A request that asks for a count (select(col, { count })) is recorded and fails with the
// production error, so a regression back to exact counts cannot pass silently.
const state = vi.hoisted(() => ({
  sample: [] as string[], // DB category values returned by the live sample, in order
  sampleError: null as any,
  rows: {} as Record<string, number>, // DB category value -> rows available to a probe
  clientArgs: [] as Array<{ url: string; key: string }>,
  probeValues: [] as string[][],
  countRequests: 0,
  sampleRequests: 0,
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: (url: string, key: string) => {
    return {
      from: (table: string) => {
        if (table === "jobs_public") state.clientArgs.push({ url, key });
        const b: any = {
          _count: false,
          _vals: null as string[] | null,
          select: (_cols: string, opts?: any) => {
            if (opts && opts.count) b._count = true;
            return b;
          },
          or: () => b,
          eq: () => b,
          in: (_col: string, vals: string[]) => {
            b._vals = vals;
            return b;
          },
          limit: () => b,
          abortSignal: () => b,
          then: (resolve: any, reject: any) => {
            if (b._count) {
              state.countRequests += 1;
              // Production: exact counts through jobs_public are cancelled by the DB
              // statement timeout (57014) long before the route's own abort fires.
              return Promise.resolve({
                count: null,
                error: { code: "57014", message: "canceling statement due to statement timeout" },
              }).then(resolve, reject);
            }
            if (b._vals) {
              state.probeValues.push(b._vals);
              const live = b._vals.some((v: string) => (state.rows[v] ?? 0) > 0);
              return Promise.resolve({ data: live ? [{ id: "row-1" }] : [], error: null }).then(
                resolve,
                reject
              );
            }
            state.sampleRequests += 1;
            if (state.sampleError) {
              return Promise.resolve({ data: null, error: state.sampleError }).then(resolve, reject);
            }
            return Promise.resolve({
              data: state.sample.map((c) => ({ category: c })),
              error: null,
            }).then(resolve, reject);
          },
        };
        return b;
      },
    };
  },
}));

const ENV_KEYS = ["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "SUPABASE_SERVICE_ROLE_KEY"];
beforeEach(() => {
  vi.resetModules(); // fresh module-scope cache per test
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-key-must-not-be-used";
  state.sample = [];
  state.sampleError = null;
  state.rows = {};
  state.clientArgs = [];
  state.probeValues = [];
  state.countRequests = 0;
  state.sampleRequests = 0;
});
afterEach(() => {
  for (const k of ENV_KEYS) delete process.env[k];
  vi.useRealTimers();
});

const req = (qs = "") => new Request(`https://test.local/api/jobs/suggested-searches${qs}`);
/** Repeat a DB category value n times in the sample. */
const sampleOf = (counts: Record<string, number>) =>
  Object.entries(counts).flatMap(([c, n]) => Array.from({ length: n }, () => c));

describe("GET /api/jobs/suggested-searches", () => {
  it("is an edge route with no static-export-incompatible dynamic export", async () => {
    const m = await import("../suggested-searches/route");
    expect(m.runtime).toBe("edge");
    expect((m as Record<string, unknown>).dynamic).toBeUndefined();
  });

  it("uses the anon key, never the service-role key", async () => {
    state.sample = sampleOf({ engineering: 10 });
    const { GET } = await import("../suggested-searches/route");
    const r = await GET(req());
    expect(r.status).toBe(200);
    expect(state.clientArgs.length).toBeGreaterThan(0);
    for (const a of state.clientArgs) expect(a.key).toBe("anon-key");
  });

  // Red-before regression test for the 503 (11 Dec): in production every exact count is
  // cancelled by the statement timeout, which made the old route answer 503 on every load.
  it("answers 200 with live suggestions without asking the database for a single count", async () => {
    state.sample = sampleOf({ engineering: 30, sales: 20, marketing: 10, finance: 5, healthcare: 3 });
    const { GET } = await import("../suggested-searches/route");
    const r = await GET(req());
    const body = await r.json();
    expect(r.status).toBe(200);
    expect(state.countRequests).toBe(0);
    expect(body.suggestions.length).toBe(5);
    expect(body.suggestions[0]).toEqual({ name: "Engineering & Software", category: "engineering" });
    expect(body.suggestions.map((s: any) => s.category)).toEqual([
      "engineering",
      "sales",
      "marketing",
      "finance",
      "healthcare",
    ]);
  });

  it("guest: top 5 live categories by sample frequency, labels from the taxonomy, shared cache header", async () => {
    state.sample = sampleOf({ engineering: 900, marketing: 700, design: 100, product: 80, sales: 60, ai: 40 });
    const { GET } = await import("../suggested-searches/route");
    const r = await GET(req());
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toContain("s-maxage=300");
    const body = await r.json();
    expect(body.suggestions.map((s: any) => s.category)).toEqual([
      "engineering",
      "marketing",
      "design",
      "product",
      "sales",
    ]);
    expect(body.suggestions[0].name).toBe("Engineering & Software");
    expect(body.suggestions[1].name).toBe("Marketing & Growth");
    expect(body.suggestions.every((s: any) => typeof s.name === "string" && typeof s.category === "string")).toBe(true);
  });

  it("signed-in roles: the user's own role wording comes first with its mapped category, then top categories fill", async () => {
    state.sample = sampleOf({ engineering: 900, marketing: 700, design: 100, product: 80, sales: 60, ai: 40 });
    const { GET } = await import("../suggested-searches/route");
    const r = await GET(req("?roles=" + encodeURIComponent("Product Marketing Manager,Machine Learning Engineer")));
    const body = await r.json();
    expect(body.suggestions[0]).toEqual({ name: "Product Marketing Manager", category: "marketing" });
    expect(body.suggestions[1]).toEqual({ name: "Machine Learning Engineer", category: "ai" });
    expect(body.suggestions[2].category).toBe("engineering");
    expect(body.suggestions).toHaveLength(5);
    // a role's category never reappears in the fill
    const cats = body.suggestions.map((s: any) => s.category);
    expect(new Set(cats).size).toBe(cats.length);
  });

  it("keeps a saved role whose category the sample missed but a live row confirms", async () => {
    state.sample = sampleOf({ engineering: 900, design: 100 });
    state.rows = { hr: 1 };
    const { GET } = await import("../suggested-searches/route");
    const r = await GET(req("?roles=" + encodeURIComponent("Human Resource Specialist")));
    const body = await r.json();
    expect(r.status).toBe(200);
    expect(body.suggestions[0]).toEqual({ name: "Human Resource Specialist", category: "hr" });
    expect(state.probeValues.some((v) => v.includes("hr"))).toBe(true);
  });

  it("drops a saved role with no live row (every suggestion returns results)", async () => {
    state.sample = sampleOf({ engineering: 900, design: 100 });
    state.rows = {}; // probe finds nothing for marketing
    const { GET } = await import("../suggested-searches/route");
    const r = await GET(req("?roles=" + encodeURIComponent("Product Marketing Manager")));
    const body = await r.json();
    expect(body.suggestions.some((s: any) => s.category === "marketing")).toBe(false);
    expect(body.suggestions[0].category).toBe("engineering");
  });

  it("sanitizes roles: max 3, max 60 chars, unknown roles ignored", async () => {
    state.sample = sampleOf({ engineering: 900, marketing: 700, design: 100, product: 80, sales: 60, ai: 40 });
    const { GET } = await import("../suggested-searches/route");
    const roles = [
      "Product Marketing Manager",
      "Machine Learning Engineer",
      "Backend Engineer",
      "Data Scientist", // 4th: ignored
      "x".repeat(61), // too long: ignored
      "Not A Real Role", // unknown: ignored
    ].join(",");
    const r = await GET(req("?roles=" + encodeURIComponent(roles)));
    const body = await r.json();
    const names = body.suggestions.map((s: any) => s.name);
    expect(names).toContain("Product Marketing Manager");
    expect(names).toContain("Machine Learning Engineer");
    expect(names).toContain("Backend Engineer");
    expect(names).not.toContain("Data Scientist");
  });

  it("reads with the category-equality subset of the search predicate (non-empty subset => non-empty search)", async () => {
    state.sample = sampleOf({ engineering: 5, ai: 5, marketing: 5 });
    state.rows = { hr: 1 };
    const { GET } = await import("../suggested-searches/route");
    await GET(req("?roles=" + encodeURIComponent("Human Resource Specialist")));
    const flat = state.probeValues.flat();
    // "hr" resolves to the DB category equality set the search clause uses
    expect(flat).toEqual(["hr"]);
    // every category value asked for is equality on DB category values only - never a title ilike
    for (const v of flat) expect(v).toMatch(/^[a-z0-9-]+$/);
  });

  it("the live sample is computed once independent of ?roles= and reused within the TTL", async () => {
    state.sample = sampleOf({ engineering: 900, marketing: 700, design: 100, product: 80, sales: 60, ai: 40 });
    const { GET } = await import("../suggested-searches/route");
    const first = await (await GET(req())).json();
    const samplesAfterFirst = state.sampleRequests;
    expect(samplesAfterFirst).toBe(1);
    const second = await (await GET(req("?roles=" + encodeURIComponent("Product Marketing Manager")))).json();
    expect(state.sampleRequests).toBe(samplesAfterFirst); // no second sample
    expect(second.suggestions[0]).toEqual({ name: "Product Marketing Manager", category: "marketing" });
    expect(first.suggestions[0].category).toBe("engineering"); // guest shape unaffected by the roles request
  });

  it("503 with no-store when the live sample fails and nothing is cached", async () => {
    state.sampleError = { code: "57014", message: "canceling statement due to statement timeout" };
    const { GET } = await import("../suggested-searches/route");
    const r = await GET(req());
    expect(r.status).toBe(503);
    expect(r.headers.get("cache-control")).toBe("no-store");
  });

  it("serves the last good list instead of 503 when the sample later fails", async () => {
    state.sample = sampleOf({ engineering: 900, marketing: 700, design: 100 });
    const { GET } = await import("../suggested-searches/route");
    const ok = await (await GET(req())).json();
    expect(ok.suggestions[0].category).toBe("engineering");
    // past the 5-minute TTL, with the database now failing
    vi.useFakeTimers();
    vi.setSystemTime(new Date(Date.now() + 6 * 60 * 1000));
    state.sampleError = { code: "57014", message: "canceling statement due to statement timeout" };
    const after = await GET(req());
    expect(after.status).toBe(200);
    const body = await after.json();
    expect(body.suggestions[0].category).toBe("engineering");
  });
});
