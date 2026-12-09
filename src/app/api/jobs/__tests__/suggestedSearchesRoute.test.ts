import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Fake supabase-js: from() returns a thenable builder capturing the .in("category", values)
// equality set per count query; counts are configured per first equality value.
const state = vi.hoisted(() => ({
  counts: {} as Record<string, number | null>,
  clientArgs: [] as Array<{ url: string; key: string }>,
  queries: [] as string[][],
}));
vi.mock("@supabase/supabase-js", () => ({
  createClient: (url: string, key: string) => {
    return {
      from: (table: string) => {
        if (table === "jobs_public") state.clientArgs.push({ url, key });
        const b: any = {
          select: () => b,
          or: () => b,
          eq: () => b,
          in: (_col: string, vals: string[]) => {
            b._vals = vals;
            return b;
          },
          abortSignal: () => b,
          then: (resolve: any, reject: any) => {
            const vals: string[] = b._vals ?? [];
            state.queries.push(vals);
            const c = state.counts[vals[0]];
            const r =
              c === null || c === undefined
                ? { count: null, error: { message: "count failed" } }
                : { count: c, error: null };
            return Promise.resolve(r).then(resolve, reject);
          },
        };
        return b;
      },
    };
  },
}));

const ENV_KEYS = ["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "SUPABASE_SERVICE_ROLE_KEY"];
beforeEach(() => {
  vi.resetModules(); // fresh module-scope counts cache per test
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-key-must-not-be-used";
  state.counts = {};
  state.clientArgs = [];
  state.queries = [];
});
afterEach(() => {
  for (const k of ENV_KEYS) delete process.env[k];
});

const req = (qs = "") => new Request(`https://test.local/api/jobs/suggested-searches${qs}`);

describe("GET /api/jobs/suggested-searches", () => {
  it("is an edge route with no static-export-incompatible dynamic export", async () => {
    const m = await import("../suggested-searches/route");
    expect(m.runtime).toBe("edge");
    expect((m as Record<string, unknown>).dynamic).toBeUndefined();
  });

  it("uses the anon key, never the service-role key", async () => {
    state.counts = { engineering: 10 };
    const { GET } = await import("../suggested-searches/route");
    const r = await GET(req());
    expect(r.status).toBe(200);
    expect(state.clientArgs.length).toBeGreaterThan(0);
    for (const a of state.clientArgs) expect(a.key).toBe("anon-key");
  });

  it("guest: top 5 live categories by count, labels from the taxonomy, only count > 0, shared cache header", async () => {
    state.counts = {
      engineering: 900, marketing: 700, design: 100, product: 80, sales: 60, ai: 40, hr: 0, finance: null as any,
    };
    const { GET } = await import("../suggested-searches/route");
    const r = await GET(req());
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toContain("s-maxage=300");
    const body = await r.json();
    expect(body.suggestions.map((s: any) => s.category)).toEqual(["engineering", "marketing", "design", "product", "sales"]);
    expect(body.suggestions[0].name).toBe("Engineering & Software");
    expect(body.suggestions[1].name).toBe("Marketing & Growth");
    expect(body.suggestions.every((s: any) => typeof s.name === "string" && typeof s.category === "string")).toBe(true);
  });

  it("signed-in roles: the user's own role wording comes first with its mapped category, then top categories fill", async () => {
    state.counts = { engineering: 900, marketing: 700, design: 100, product: 80, sales: 60, ai: 40 };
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

  it("drops a saved role whose live count is 0 (every suggestion returns results)", async () => {
    state.counts = { engineering: 900, marketing: 0, design: 100, product: 80, sales: 60, ai: 40 };
    const { GET } = await import("../suggested-searches/route");
    const r = await GET(req("?roles=" + encodeURIComponent("Product Marketing Manager")));
    const body = await r.json();
    expect(body.suggestions.some((s: any) => s.category === "marketing")).toBe(false);
    expect(body.suggestions[0].category).toBe("engineering");
  });

  it("sanitizes roles: max 3, max 60 chars, unknown roles ignored", async () => {
    state.counts = { engineering: 900, marketing: 700, design: 100, product: 80, sales: 60, ai: 40 };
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

  it("counts with the category-equality subset of the search predicate (non-empty subset => non-empty search)", async () => {
    state.counts = { engineering: 5, ai: 5, marketing: 5 };
    const { GET } = await import("../suggested-searches/route");
    await GET(req());
    const byFirst = new Map(state.queries.map((vals) => [vals[0], vals]));
    expect(byFirst.get("engineering")).toEqual(["engineering", "software"]);
    expect(byFirst.get("ai")).toEqual(["ai", "ai-ml"]);
    expect(byFirst.get("marketing")).toEqual(["marketing"]);
    // every count query is equality on DB category values only - never a title ilike
    for (const vals of state.queries) for (const v of vals) expect(v).toMatch(/^[a-z0-9-]+$/);
  });

  it("counts are computed once independent of ?roles= and reused within the TTL", async () => {
    state.counts = { engineering: 900, marketing: 700, design: 100, product: 80, sales: 60, ai: 40 };
    const { GET } = await import("../suggested-searches/route");
    const first = await (await GET(req())).json();
    const queriesAfterFirst = state.queries.length;
    expect(queriesAfterFirst).toBeGreaterThan(0);
    const second = await (await GET(req("?roles=" + encodeURIComponent("Product Marketing Manager")))).json();
    expect(state.queries.length).toBe(queriesAfterFirst); // no second fan-out
    expect(second.suggestions[0]).toEqual({ name: "Product Marketing Manager", category: "marketing" });
    expect(first.suggestions[0].category).toBe("engineering"); // guest shape unaffected by the roles request
  });

  it("503 with no-store when every count fails; page then hides the section (fail-open)", async () => {
    state.counts = {};
    const { GET } = await import("../suggested-searches/route");
    const r = await GET(req());
    expect(r.status).toBe(503);
    expect(r.headers.get("cache-control")).toBe("no-store");
  });
});
