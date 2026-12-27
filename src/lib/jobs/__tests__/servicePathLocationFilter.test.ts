/**
 * The city filter on the SERVICE path (13 Dec 2026).
 *
 * #2048 proved the search route: `applySearchFilters` builds the right clause. Reverting
 * `src/lib/jobs/service.ts` alone left all 13 of those tests green, because none of them drives `getLiveJobs` - and
 * `getLiveJobs` is the path a signed-in Pro reader's list actually takes. So the fix was proven where the reader
 * cannot see it and unproven where they can.
 *
 * This file drives the real `getLiveJobs`. Only Supabase is faked, and the fake evaluates `.or()` with the same
 * PostgREST logic tree the database would, so the assertion is which jobs come back rather than which string was
 * built. Revert the location block in `service.ts` to the old single `ilike` and every case here fails.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { getLiveJobs } from "@/lib/jobs/service";
import { matchesPostgrestOr } from "@/lib/jobs/__tests__/postgrestLogicTree";

const state = {
  ors: [] as string[],
  tables: {} as Record<string, any[]>,
};

function makeClient() {
  function from(table: string) {
    const preds: Array<(r: any) => boolean> = [];
    const orders: Array<{ col: string; asc: boolean }> = [];
    let range: [number, number] | null = null;
    let limit: number | null = null;
    const run = () => {
      let data = (state.tables[table] || []).filter((r) => preds.every((p) => p(r)));
      data = [...data].sort((a, b) => {
        for (const o of orders) {
          if (a[o.col] === b[o.col]) continue;
          if (a[o.col] == null) return 1;
          if (b[o.col] == null) return -1;
          return (a[o.col] > b[o.col] ? 1 : -1) * (o.asc ? 1 : -1);
        }
        return 0;
      });
      const count = data.length;
      if (range) data = data.slice(range[0], range[1] + 1);
      else if (limit !== null) data = data.slice(0, limit);
      return { data, count, error: null };
    };
    const b: any = new Proxy(
      {},
      {
        get(_t, prop) {
          if (prop === "then") return (res: any, rej: any) => Promise.resolve(run()).then(res, rej);
          if (prop === "eq") return (c: string, v: unknown) => (preds.push((r) => r[c] === v), b);
          if (prop === "neq") return (c: string, v: unknown) => (preds.push((r) => r[c] !== v), b);
          if (prop === "in") return (c: string, vs: unknown[]) => (preds.push((r) => vs.includes(r[c])), b);
          if (prop === "gte") return (c: string, v: any) => (preds.push((r) => r[c] != null && r[c] >= v), b);
          if (prop === "lte") return (c: string, v: any) => (preds.push((r) => r[c] != null && r[c] <= v), b);
          if (prop === "ilike") return (c: string, p: string) => (preds.push((r) => matchesPostgrestOr(`${c}.ilike.${p}`, r)), b);
          if (prop === "or") return (expr: string) => {
            state.ors.push(expr);
            preds.push((r) => matchesPostgrestOr(expr, r));
            return b;
          };
          if (prop === "not") return (c: string, op: string, v: any) => (preds.push((r) => matchesPostgrestOr(`${c}.not.${op}.${v}`, r)), b);
          if (prop === "is") return (c: string, v: unknown) => (preds.push((r) => (r[c] ?? null) === v), b);
          if (prop === "order") return (col: string, o?: { ascending?: boolean }) => (orders.push({ col, asc: o?.ascending !== false }), b);
          if (prop === "range") return (f: number, t: number) => ((range = [f, t]), b);
          if (prop === "limit") return (n: number) => ((limit = n), b);
          if (prop === "maybeSingle" || prop === "single") return async () => ({ data: run().data[0] ?? null, error: null });
          return () => b;
        },
      }
    );
    return b;
  }
  return {
    auth: {
      getUser: async () => ({ data: { user: null }, error: { message: "invalid" } }),
      getSession: async () => ({ data: { session: null }, error: null }),
    },
    from,
    rpc: async () => ({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }),
  };
}

const day = (n: number) => new Date(Date.UTC(2026, 10, 18 - n)).toISOString();
const job = (i: number, location: string, title: string, remote = false) => ({
  id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
  title,
  company: `Company ${i}`,
  companies: { name: `Company ${i}`, logo_url: null },
  company_id: `co_${i}`,
  category: "engineering",
  location,
  remote,
  remote_scope: remote ? "worldwide" : "onsite",
  country_code: "IN",
  country: "India",
  verified: true,
  posted_at: day(i),
  created_at: day(i),
  first_seen_at: day(i),
  last_seen_at: day(i),
  salary_min: null,
  salary_max: null,
  currency: "INR",
  salary_period: "year",
  salary_text: null,
  apply_url: `https://careers.example.com/apply/${i}`,
  description: "Listed requirements",
  skills: ["TypeScript"],
  status: "active",
  is_active: true,
  job_type: "full-time",
});

const JOBS = [
  job(1, "Bengaluru, Karnataka, India", "Bengaluru backend"),
  job(2, "Bangalore, Karnataka, India", "Bangalore platform"),
  job(3, "Delhi, India", "Delhi analyst"),
  job(4, "Gurugram, Haryana, India", "Gurugram analyst"),
  job(5, "Noida, Uttar Pradesh, India", "Noida analyst"),
  job(6, "Pune, Maharashtra, India", "Pune backend"),
  job(7, "Kolkata, West Bengal, India", "Kolkata backend"),
  job(8, "Ahmedabad, Gujarat, India", "Ahmedabad backend"),
  job(9, "Chennai, Tamil Nadu, India", "Chennai backend"),
  job(10, "Remote", "Remote anywhere", true),
];

const titles = (res: { jobs: Array<{ title: string }> }) => res.jobs.map((j) => j.title).sort();

beforeEach(() => {
  Object.assign(process.env, { COMPANY_GROUP_ID_SECRET: "group-secret-for-tests-0123456789" });
  // No base URL and no window: getLiveJobs takes the direct Supabase path, which is where the location block lives.
  // `src/lib/supabase/client.ts` hands back this stub in NODE_ENV=test, so the real service code runs unmodified.
  delete process.env.TEST_BASE_URL;
  state.ors = [];
  state.tables = { jobs_public: JOBS.map((j) => ({ ...j })) };
  (globalThis as any).__mockSupabaseClient = makeClient();
});

afterEach(() => {
  delete (globalThis as any).__mockSupabaseClient;
});

describe("getLiveJobs resolves a picked city the way the reader means it", () => {
  it("does not return a Mansfield row for a San Francisco filter, though the pool clause matches it", async () => {
    // The clause is location.ilike.%sf% (San Francisco's registry aliases include "sf"), so "Mansfield" matches it.
    // The row predicate is the authority on this path too, not only on the route's deadline fallback.
    state.tables.jobs_public.push(
      { ...job(11, "San Francisco, CA, United States", "San Francisco designer") },
      { ...job(12, "Mansfield, MA, United States", "Mansfield sales advisor") }
    );
    const res = await getLiveJobs({ location: "San Francisco", pageSize: 50 });
    expect(titles(res)).toEqual(["San Francisco designer"]);
  });

  it("returns both spellings of Bengaluru, not one of them", async () => {
    const res = await getLiveJobs({ location: "Bengaluru, Karnataka", pageSize: 50 });
    expect(titles(res)).toEqual(["Bangalore platform", "Bengaluru backend"]);
  });

  it("returns a whole metro for Delhi NCR rather than one city in it", async () => {
    const res = await getLiveJobs({ location: "Delhi NCR (Delhi, Gurugram, Noida)", pageSize: 50 });
    expect(titles(res)).toEqual(["Delhi analyst", "Gurugram analyst", "Noida analyst"]);
  });

  it("returns a single-spelling city and nothing from its neighbours", async () => {
    const kolkata = await getLiveJobs({ location: "Kolkata, West Bengal", pageSize: 50 });
    expect(titles(kolkata)).toEqual(["Kolkata backend"]);
    const ahmedabad = await getLiveJobs({ location: "Ahmedabad, Gujarat", pageSize: 50 });
    expect(titles(ahmedabad)).toEqual(["Ahmedabad backend"]);
  });

  it("keeps the existing remote clause for the remote option", async () => {
    const res = await getLiveJobs({ location: "Worldwide / Remote", pageSize: 50 });
    expect(titles(res)).toContain("Remote anywhere");
  });

  it("builds the metro clause as an or() of location ilike patterns, not one string", async () => {
    await getLiveJobs({ location: "Bengaluru, Karnataka", pageSize: 50 });
    const locationClauses = state.ors.filter((e) => e.includes("location.ilike"));
    expect(locationClauses.length).toBeGreaterThan(0);
    const clause = locationClauses[locationClauses.length - 1];
    expect(clause).toContain("location.ilike.%bengaluru%");
    expect(clause).toContain("location.ilike.%bangalore%");
    expect(clause).not.toContain("bengaluru, karnataka");
  });

  it("resolves the city on the category fallback path too, not just the base query", async () => {
    // The fallback only runs when the first pool is empty: match sort, a resume, and a title nothing matches. It had
    // its own copy of the old location block, so a reader whose city filter worked on the base query got nothing here.
    const res = await getLiveJobs({
      location: "Bengaluru, Karnataka",
      sortBy: "match",
      pageSize: 50,
      candidate: { skills: ["zzyzxlang"], titles: ["Zzyzx Wrangler"] } as any,
      preferences: { roles: ["Zzyzx Wrangler"], categories: ["engineering"] } as any,
    });
    expect(titles(res)).toEqual(["Bangalore platform", "Bengaluru backend"]);
  });

  it("still narrows an unknown city to what was typed, minus the comma", async () => {
    const res = await getLiveJobs({ location: "Atlantis, Somewhere", pageSize: 50 });
    expect(titles(res)).toEqual([]);
    expect(state.ors.some((e) => e.includes("atlantis, somewhere"))).toBe(false);
  });
});
