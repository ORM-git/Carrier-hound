import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import { matchesPostgrestOr } from "@/lib/jobs/__tests__/postgrestLogicTree";
import { COMPANY_FILTER_REQUIRES_PRO } from "@/lib/jobs/companyFilterGate";

// Owner, 6 Dec: the company filter (single `company` param) and `includeCompany` both unmask a
// locked employer, so they were paid-only. Owner, 12 Dec: that lock is off - COMPANY_FILTER_REQUIRES_PRO
// is the single gate for the whole product, so these assertions read the gate instead of restating a
// policy that is now switched the other way. Flipping the constant restores the 6 Dec behaviour with no
// other edit, and these tests then assert it again.
// Real handler, in-memory Supabase fake that evaluates the company ilike OR clause, the
// include/exclude imatch filters, and the subscriptions entitlement lookup.

const state = vi.hoisted(() => ({
  tables: {} as Record<string, any[]>,
  users: {} as Record<string, { id: string; email: string }>,
}));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const eqs: Array<[string, unknown]> = [];
    const ors: string[] = [];
    const imatches: Array<{ col: string; re: RegExp; negate: boolean }> = [];
    const run = () => {
      const data = (state.tables[table] || []).filter((r) =>
        eqs.every(([c, v]) => r[c] === v) &&
        ors.every((clause) => matchesPostgrestOr(clause, r)) &&
        imatches.every((f) => (f.negate ? !f.re.test(String(r[f.col] || "")) : f.re.test(String(r[f.col] || "")))));
      return { data, count: data.length, error: null };
    };
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any, rej: any) => Promise.resolve(run()).then(res, rej);
        if (prop === "eq") return (c: string, v: unknown) => (eqs.push([c, v]), b);
        if (prop === "or") return (clause: string) => (ors.push(clause), b);
        // PostgREST ilike, evaluated like the or() clauses above. The company filter now asks for `company` with
        // ilike directly, so a fake that only understood or() silently dropped the filter and returned every row.
        if (prop === "ilike") return (c: string, v: string) => {
          const pattern = String(v).replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/%/g, ".*").replace(/_/g, ".");
          imatches.push({ col: c, re: new RegExp(`^${pattern}$`, "i"), negate: false });
          return b;
        };
        if (prop === "filter") return (c: string, op: string, val: any) => {
          if (op !== "imatch") throw new Error(`unsupported filter op ${op}`);
          imatches.push({ col: c, re: new RegExp(String(val), "i"), negate: false });
          return b;
        };
        if (prop === "not") return (c: string, op: string, val: any) => {
          if (op !== "imatch") throw new Error(`unsupported not op ${op}`);
          imatches.push({ col: c, re: new RegExp(String(val), "i"), negate: true });
          return b;
        };
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: run().data[0] ?? null, error: null });
        return () => b;
      },
    });
    return b;
  }
  const client = {
    auth: {
      getUser: async (token: string) => {
        const user = state.users[token];
        return user ? { data: { user }, error: null } : { data: { user: null }, error: { message: "invalid" } };
      },
    },
    from,
    rpc: async () => ({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }),
  };
  return { createClient: () => client };
});

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const now = new Date().toISOString();
const job = (n: number, company: string) => ({
  id: `00000000-0000-4000-8000-00000000000${n}`, title: `Engineer ${n}`, company, company_slug: company.toLowerCase().replace(/\s+/g, "-"),
  location: "Remote", category: "engineering", remote: true, remote_scope: "worldwide", country_code: "US",
  job_type: "full-time", verified: true, posted_at: now, created_at: now,
  apply_url: `https://co${n}.example/apply`, description: "x",
  skills: [], top_keywords: [], company_id: `co_${n}`, status: "active", is_active: true,
  companies: { name: company, logo_url: null },
});
const ACME = job(1, "Acme");
const OTHER = job(2, "OtherCo");

let search: (r: Request) => Promise<Response>;
const req = (q: string, token?: string) =>
  new Request(`http://localhost/api/jobs/search${q}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
const ids = async (q: string, token?: string) =>
  ((await (await search(req(q, token))).json()).jobs as any[]).map((j) => j.id).sort();
const BOTH = [ACME.id, OTHER.id].sort();
// What a non-paid account gets for the company controls: filtered when the gate is off (owner, 12 Dec),
// ignored while it is on (owner, 6 Dec).
const NOT_PAID_COMPANY = () => (COMPANY_FILTER_REQUIRES_PRO ? BOTH : [ACME.id]);

beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "group-secret-for-tests-0123456789",
    NEXT_PUBLIC_BILLING_ENABLED: "true",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
  search = (await import("@/app/api/jobs/search/route")).GET;
}, 30000);

beforeEach(() => {
  state.users = {
    "tok-pro": { id: "u_pro", email: "pro@example.com" },
    "tok-free": { id: "u_free", email: "free@example.com" },
  };
  state.tables = {
    jobs: [ACME, OTHER],
    jobs_public: [ACME, OTHER],
    subscriptions: [
      { user_id: "u_pro", status: "active", plan_id: "monthly", current_period_end: new Date(Date.now() + 15 * 864e5).toISOString(), grace_period_end: null, created_at: now },
    ],
    user_preferences: [],
  };
});

afterEach(() => {
  state.tables = {};
  state.users = {};
});

describe("company filter plan gate (owner, 6 Dec; opened 12 Dec)", () => {
  // Owner, 13 Dec 15:04 ("login jaroori he"): search requires a session, so the guest column of this table is gone -
  // a guest is refused before any filter runs. The non-paid behaviour below is the Free reader's.
  it("a guest is refused, never answered", async () => {
    const res = await search(req("?company=Acme"));
    expect(res.status).toBe(401);
    expect((await res.json()).code).toBe("AUTH_REQUIRED");
  });

  it("Free user: ?company follows the gate", async () => {
    expect(await ids("?company=Acme", "tok-free")).toEqual(NOT_PAID_COMPANY());
  });

  it("Pro user: ?company filters to the named company", async () => {
    expect(await ids("?company=Acme", "tok-pro")).toEqual([ACME.id]);
  });

  it("Free user: includeCompany follows the gate", async () => {
    expect(await ids("?includeCompany=Acme", "tok-free")).toEqual(NOT_PAID_COMPANY());
  });

  it("Pro user: includeCompany filters to the named company", async () => {
    expect(await ids("?includeCompany=Acme", "tok-pro")).toEqual([ACME.id]);
  });

  it("Free user: excludeCompany stays open and filters", async () => {
    expect(await ids("?excludeCompany=Acme", "tok-free")).toEqual([OTHER.id]);
  });

  it("Free user: company=all stays unfiltered", async () => {
    expect(await ids("?company=all", "tok-free")).toEqual(BOTH);
  });

  // Free-text search (owner, 6 Dec): company matching in the search box is paid-only.
  // "Acme" appears only as a company name, never in a title/description.
  it("Free user: free-text q does not match company", async () => {
    expect(await ids("?q=Acme", "tok-free")).toEqual([]);
  });

  it("Pro user: free-text q matches company", async () => {
    expect(await ids("?q=Acme", "tok-pro")).toEqual([ACME.id]);
  });

  it("Free user: multi-word free-text q does not match company", async () => {
    expect(await ids("?q=Acme%20Corp", "tok-free")).toEqual([]);
  });

  it("Free user: free-text q still matches title", async () => {
    expect(await ids("?q=Engineer", "tok-free")).toEqual(BOTH);
  });
});
