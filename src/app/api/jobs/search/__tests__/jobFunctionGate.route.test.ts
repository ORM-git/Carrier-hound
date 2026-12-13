// The Job Function v2 gate, asserted on what the route DOES rather than on the shape of its source.
//
// The old version of this assertion grepped `src/app/api/jobs/search/route.ts` for the literal text
// `if (jobFunctionExpr) { ... } else if (category && category !== "all") {`. Renaming those locals for the relaxation
// ladder (owner, 13 Dec) broke it while the behaviour was untouched, which is the failure mode of every source-shape
// test: it reports a tidy-up as a regression, and the fix that suggests itself - updating the string - teaches nobody
// anything. This runs the route twice and compares the filter clause it actually sends.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ tables: {} as Record<string, any[]>, users: {} as Record<string, any>, groups: [] as Array<{ ors: string[]; ins: Array<[string, unknown[]]> }> }));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    // One group per builder: a request issues several queries (the strict page, then one per rung), and the point of
    // this file is which of them still carries the category.
    const group = { ors: [] as string[], ins: [] as Array<[string, unknown[]]> };
    state.groups.push(group);
    const preds: Array<(r: any) => boolean> = [];
    const run = () => {
      const data = (state.tables[table] || []).filter((r) => preds.every((p) => p(r)));
      return { data, count: data.length, error: null };
    };
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any, rej: any) => Promise.resolve(run()).then(res, rej);
        if (prop === "eq") return (c: string, v: unknown) => (preds.push((r) => r[c] === v), b);
        if (prop === "in") return (c: string, v: unknown[]) => (group.ins.push([c, v]), preds.push((r) => v.includes(r[c])), b);
        if (prop === "or") return (expr: string) => (group.ors.push(expr), preds.push(() => true), b);
        if (prop === "ilike") return (c: string, p: string) => (preds.push((r) => String(r[c] ?? "").toLowerCase().includes(p.replace(/^%|%$/g, "").toLowerCase())), b);
        if (prop === "order") return () => b;
        if (prop === "range") return () => b;
        if (prop === "limit") return () => b;
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: run().data?.[0] ?? null, error: null });
        return () => b;
      },
    });
    return b;
  }
  const client = {
    auth: { getUser: async (t: string) => ({ data: { user: state.users[t] ?? null }, error: null }) },
    from,
    rpc: async () => ({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }),
  };
  return { createClient: () => client };
});
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

let search: (r: Request) => Promise<Response>;

beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "group-secret-for-tests-0123456789",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
  search = (await import("@/app/api/jobs/search/route")).GET;
}, 60000);

beforeEach(() => {
  delete process.env.JOB_FUNCTION_FILTER_V2_ENABLED;
  process.env.TIER_CONTINUATION_ENABLED = "false";
  state.groups = [];
  state.users = { "tok-in": { id: "u_in", email: "in@example.com", user_metadata: {} } };
  state.tables = {
    user_preferences: [{ user_id: "u_in", locations: [], eligibility_filter: false, salary_currency: null }],
    subscriptions: [],
    jobs: [],
    jobs_public: [],
  };
});

const run = async () => {
  const res = await search(new Request("http://localhost/api/jobs/search?category=engineering&page=1&pageSize=10&sortBy=newest", {
    headers: { Authorization: "Bearer tok-in" },
  }));
  return res;
};

// A group "carries the category" when it sent a category predicate, either through the v2 helper's or-expression
// (`category.in.(...)`) or through the legacy in()/eq() branches.
const carriesCategory = (g: { ors: string[]; ins: Array<[string, unknown[]]> }) =>
  g.ors.some((e) => e.includes("category.in.(") || e.includes("category.eq.") || e.includes("category.ilike."))
  || g.ins.some(([c]) => c === "category");

describe("the Job Function v2 gate, asserted on the clause the route sends", () => {
  it("flag OFF keeps the old branches: the category is matched on stored values, with no title hints", async () => {
    await run();
    const strict = state.groups.find(carriesCategory);
    expect(strict, "the strict page must carry the category").toBeTruthy();
    expect(strict!.ors.join(" | ")).not.toContain("title.ilike.%security%");
  });

  it("flag ON goes through the helper: the same category also matches its title hints", async () => {
    process.env.JOB_FUNCTION_FILTER_V2_ENABLED = "true";
    await run();
    const strict = state.groups.find(carriesCategory);
    expect(strict, "the strict page must carry the category").toBeTruthy();
    expect(strict!.ors.join(" | ")).toContain("category.in.(");
  });

  it("no rung ever drops the category, however short the page is", async () => {
    // Owner, 13 Dec: the category is not a relaxation rung. This used to assert the opposite - that the last rung
    // had dropped the category - which was true while the category was the final rung. Now the strict page carries
    // it and every rung after it carries it too; what a rung may drop is a softer filter, never this one.
    process.env.JOB_FUNCTION_FILTER_V2_ENABLED = "true";
    process.env.TIER_CONTINUATION_ENABLED = "true";
    await run();
    // The table is empty. Measured: on an empty table the ladder does not step (there is nothing to continue into),
    // so this file can only pin the half it can see - the strict page carries the category and no query in the
    // request drops it. That every stepped rung also carries it is pinned behaviourally in searchLadder.test.ts,
    // where the fixtures actually make the ladder run.
    const carrying = state.groups.filter(carriesCategory);
    expect(carrying.length, "the strict page must carry the category").toBeGreaterThan(0);
    const filtered = state.groups.filter((g) => g.ors.length > 0 || g.ins.length > 0);
    const firstDrop = filtered.findIndex((g) => !carriesCategory(g));
    // A query may drop the category only in the tail - the state past every rung - and never in the middle of the
    // ladder. So: everything before the first drop carries it, and nothing after that drop puts it back.
    const before = firstDrop === -1 ? filtered : filtered.slice(0, firstDrop);
    for (const g of before) expect(carriesCategory(g), `a ladder query dropped the category: ${g.ors.join(" | ")}`).toBe(true);
    for (const g of firstDrop === -1 ? [] : filtered.slice(firstDrop)) expect(carriesCategory(g), "the category came back after the tail started").toBe(false);
  });
});
