import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Row 66 at route level: the real /api/jobs/search handler, a fake DB that answers the fallback retriever's query
// (title ILIKE any word, nothing else) differently from the primary lexical query.
const s = vi.hoisted(() => ({ fallbackQueries: 0, fallbackError: false }));
const job = (id: string, title: string, posted: string) => ({
  id, title, location: "Remote", category: "software", remote: true, remote_scope: "worldwide", country_code: "US", job_type: "full-time",
  verified: true, posted_at: posted, created_at: posted, first_seen_at: posted,
});
const PRIMARY = [job("p1", "Senior Rust Engineer", "2026-01-03T00:00:00Z"), job("p2", "Senior Rust Engineer II", "2026-01-02T00:00:00Z")];
const FALLBACK = [job("p2", "Senior Rust Engineer II", "2026-01-02T00:00:00Z"), job("f1", "Rust Developer", "2026-01-05T00:00:00Z"), job("f2", "Senior Engineer", "2026-01-01T00:00:00Z")];
const FALLBACK_CLAUSE = /^title\.ilike\.%[^,%]+%(,title\.ilike\.%[^,%]+%)*$/;

vi.mock("@supabase/supabase-js", () => {
  function from(_t: string) {
    let isFallback = false;
    const b: any = new Proxy({}, {
      get(_x, prop) {
        if (prop === "then") {
          if (isFallback) s.fallbackQueries++;
          const res = isFallback ? (s.fallbackError ? { data: null, error: { code: "57014" } } : { data: FALLBACK, error: null }) : { data: PRIMARY, count: PRIMARY.length, error: null };
          return (ok: any, bad: any) => Promise.resolve(res).then(ok, bad);
        }
        if (prop === "or") return (arg: string) => { if (FALLBACK_CLAUSE.test(arg)) isFallback = true; return b; };
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: null, error: null });
        return () => b;
      },
    });
    return b;
  }
  const client = { auth: { getUser: async () => ({ data: { user: null }, error: { message: "invalid" } }) }, from,
    rpc: async () => ({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }) };
  return { createClient: () => client };
});
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

let search: (r: Request) => Promise<Response>;
beforeAll(async () => {
  Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "group-secret-for-tests-0123456789", __CAREERMONKE_LEGACY_RATE_LIMIT: "true" });
  search = (await import("@/app/api/jobs/search/route")).GET;
}, 60000);
beforeEach(() => Object.assign(s, { fallbackQueries: 0, fallbackError: false }));
afterEach(() => { delete process.env.SEARCH_RETRIEVER_UNION_ENABLED; });
const get = async (qs = "q=senior%20rust%20engineer&page=1&pageSize=20") => {
  const r = await search(new Request(`https://x.test/api/jobs/search?${qs}`));
  const body = await r.text();
  return { status: r.status, body, ids: (JSON.parse(body).jobs ?? []).map((j: { id: string }) => j.id) as string[] };
};

describe("row 66 route: retriever union on /api/jobs/search", () => {
  it("OFF (unset, 'false', 'TRUE'): byte-identical body and the fallback is never queried", async () => {
    const unset = await get();
    for (const v of ["false", "TRUE"]) {
      process.env.SEARCH_RETRIEVER_UNION_ENABLED = v;
      expect((await get()).body).toBe(unset.body);
    }
    expect(unset.ids).toEqual(["p1", "p2"]);
    expect(s.fallbackQueries).toBe(0);
  });
  it("ON: fallback rows merged after the lexical rows, no duplicate, stable order", async () => {
    process.env.SEARCH_RETRIEVER_UNION_ENABLED = "true";
    const on = await get();
    expect(on.status).toBe(200);
    expect(on.ids).toEqual(["p1", "p2", "f1", "f2"]);
    expect(s.fallbackQueries).toBe(1);
    expect((await get()).ids).toEqual(on.ids); // same order on repeat
  });
  it("ON with the fallback failing: same bytes as OFF, never an error", async () => {
    const off = await get();
    process.env.SEARCH_RETRIEVER_UNION_ENABLED = "true";
    s.fallbackError = true;
    const on = await get();
    expect(on.status).toBe(200);
    expect(on.body).toBe(off.body);
  });
  it("ON but gated out (another filter, page 2, single word): same bytes as OFF and no fallback query", async () => {
    for (const qs of ["q=senior%20rust%20engineer&category=software", "q=senior%20rust%20engineer&page=2&pageSize=20", "q=rust"]) {
      delete process.env.SEARCH_RETRIEVER_UNION_ENABLED;
      const off = await get(qs);
      process.env.SEARCH_RETRIEVER_UNION_ENABLED = "true";
      expect((await get(qs)).body).toBe(off.body);
    }
    expect(s.fallbackQueries).toBe(0);
  });
});
