// The guest city read on the `job_pool` copy, behind RECOMMENDED_POOL_CITY_READ (30 Dec 2026). What these cells pin:
//   1. an EMPTY pool is a miss, never an empty feed - the copy is empty until the ingest run and its backfill land;
//   2. the read serves what the pool chose, not what `jobs` happens to hold;
//   3. the gate refuses every request shape the copy cannot answer, and admits the shape the real page sends;
//   4. a slow pool read costs the page no more than the flag-off page costs.
// The stand-in is in-memory, so these prove the WIRING (gate, fallback, order, counts), not the SQL.
import { afterEach, describe, it, expect, vi, beforeAll } from "vitest";
import { matchesPostgrestOr } from "@/lib/jobs/__tests__/postgrestLogicTree";

const AUTH = { Authorization: "Bearer tok-in" };
const db = vi.hoisted(() => ({
  jobs: [] as any[], pool: [] as any[], reads: 0, tables: [] as string[],
  poolDelayMs: 0, jobsDelayMs: 0, jobsDelayOnce: false,
}));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const keeps: Array<(row: any) => boolean> = [];
    let range: [number, number] = [0, Infinity];
    const source = () => (table === "job_pool" ? db.pool : table.startsWith("jobs") ? db.jobs : []);
    const run = async () => {
      db.reads += 1;
      db.tables.push(table);
      if (table === "job_pool" && db.poolDelayMs > 0) await new Promise((r) => setTimeout(r, db.poolDelayMs));
      // ONLY the first jobs read is slow, and only when a cell asks for it: today's strict read is the slow one, and
      // slowing every jobs read would also slow the continuation read and degrade the page for a reason this file is
      // not about.
      if (table.startsWith("jobs") && db.jobsDelayOnce) {
        db.jobsDelayOnce = false;
        await new Promise((r) => setTimeout(r, db.jobsDelayMs));
      }
      const rows = source().filter((row) => keeps.every((keep) => keep(row)));
      return { data: rows.slice(range[0], range[1] + 1), count: rows.length, error: null };
    };
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any, rej: any) => Promise.resolve(run()).then(res, rej);
        if (prop === "or") return (expr: string) => (keeps.push((row) => matchesPostgrestOr(expr, row)), b);
        if (prop === "in") return (col: string, values: unknown[]) => (keeps.push((row) => values.includes(row[col])), b);
        if (prop === "eq") return (col: string, value: unknown) => (keeps.push((row) => row[col] === value), b);
        if (prop === "range") return (first: number, last: number) => ((range = [first, last]), b);
        if (prop === "limit") return (n: number) => ((range = [0, n - 1]), b);
        if (prop === "order") return () => b;
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: null, error: null });
        return () => b;
      },
    });
    return b;
  }
  const client = {
    auth: { getUser: async (token: string) => (token ? { data: { user: { id: "u-in" } }, error: null } : { data: { user: null }, error: { message: "invalid" } }) },
    from,
    rpc: async () => ({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }),
  };
  return { createClient: () => client };
});

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

let recommended: (r: Request) => Promise<Response>;
beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "group-secret-for-tests-0123456789",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
  recommended = (await import("@/app/api/jobs/recommended/route")).GET;
}, 60000);

const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const at = (n: number) => new Date(Date.parse("2026-12-20T00:00:00Z") - n * 60000).toISOString();
const job = (n: number, location: string, countryCode = "US") => ({
  id: uid(n), title: `Engineer ${n}`, company: `Co ${n}`, company_id: `co_${n}`, category: "engineering", location,
  country_code: countryCode, job_type: "full-time", remote: false, source: "greenhouse", source_type: "greenhouse",
  status: "active", is_active: true, posted_at: at(n), created_at: at(n), first_seen_at: at(n),
  skills: [], top_keywords: [], description: "",
});
// The copy carries `location`, `remote` and `country_code` because the location and country clauses test all three; a
// stand-in row without them is filtered out by the same clauses that filter the real table.
const poolRow = (n: number, location: string, countryCode = "US") => ({
  job_id: uid(n), posted_at: at(n), location, remote: false, country_code: countryCode,
  job_function_category: "engineering", job_function_section: "backend",
});

afterEach(() => {
  db.jobs = []; db.pool = []; db.reads = 0; db.tables = [];
  db.poolDelayMs = 0; db.jobsDelayMs = 0; db.jobsDelayOnce = false;
  delete process.env.RECOMMENDED_POOL_CITY_READ;
});

// A guest by default: no Authorization header. `signedIn` sends one, because a signed-in reader's saved roles,
// countries and excluded companies shape the query and the copy has no columns for any of them.
const call = async (path: string, { signedIn = false } = {}) => {
  const res = await recommended(new Request(`https://x.test${path}`, { headers: signedIn ? AUTH : {} }));
  return { status: res.status, body: await res.json().catch(() => null) };
};
// One city per cell, and a country every time: the pool cache is keyed by the URL, and `country_code` is required by the
// gate (today's read can take a country from the location text, this read cannot).
const CITY = (city: string, country = "US") => `/api/jobs/recommended?location=${encodeURIComponent(city)}&country_code=${country}&page=1`;

describe("the city read on the pool copy", () => {
  it("serves the same rows as today's read when the pool is empty, and says it was a miss", async () => {
    db.jobs = [1, 2, 3].map((n) => job(n, "Austin, United States"));
    const off = await call(CITY("Austin"));
    db.jobs = [1, 2, 3].map((n) => job(n, "Denver, United States"));
    process.env.RECOMMENDED_POOL_CITY_READ = "1";
    db.reads = 0;
    db.tables = [];
    const on = await call(CITY("Denver"));
    expect(on.status).toBe(200);
    // The whole condition: an empty pool is a miss, not an empty feed.
    expect((on.body?.jobs ?? []).length).toBeGreaterThan(0);
    expect((on.body?.jobs ?? []).map((j: any) => j.id)).toEqual((off.body?.jobs ?? []).map((j: any) => j.id));
    expect(db.tables).toContain("job_pool");
    expect(on.body?.degraded).toBeFalsy();
  });

  it("serves exactly the rows the pool's id read chose, and nothing that is only in jobs", async () => {
    db.jobs = [1, 2, 3, 4].map((n) => job(n, "Chicago, United States"));
    // The pool chose 2, 4 and 1. Job 3 is in `jobs` and not in the pool, so serving it would mean the read ignored the
    // id read - the one thing this branch exists to be.
    db.pool = [poolRow(2, "Chicago, United States"), poolRow(4, "Chicago, United States"), poolRow(1, "Chicago, United States")];
    process.env.RECOMMENDED_POOL_CITY_READ = "1";
    const on = await call(CITY("Chicago"));
    expect(on.status).toBe(200);
    const served = (on.body?.jobs ?? []).map((j: any) => j.id).sort();
    expect(served).toEqual([uid(1), uid(2), uid(4)].sort());
    expect(served).not.toContain(uid(3));
  });

  it("serves the pool read for a country_code read, which is what the jobs page always sends", async () => {
    db.jobs = [1, 2, 3, 4].map((n) => job(n, "Chennai, India", "IN"));
    db.pool = [poolRow(1, "Chennai, India", "IN"), poolRow(2, "Chennai, India", "IN"), poolRow(3, "Chennai, India", "IN")];
    process.env.RECOMMENDED_POOL_CITY_READ = "1";
    const on = await call(CITY("Chennai", "IN"));
    expect(on.status).toBe(200);
    // The page resolves a country for every reader, so refusing country_code refused the traffic this exists for.
    expect(db.tables).toContain("job_pool");
    const served = (on.body?.jobs ?? []).map((j: any) => j.id);
    expect(served.sort()).toEqual([uid(1), uid(2), uid(3)].sort());
    expect(served).not.toContain(uid(4));
  });

  it("reaches the pool for the exact request the page builds (getLiveJobs, service.ts ~1000-1059)", async () => {
    // page, pageSize, countryCode, location, country_code and sort=match: both country spellings travel together on
    // purpose, and a gate that knows only one of them, or only some sorts, blocks the real page while every hand-built
    // request passes.
    db.jobs = [1, 2, 3, 4].map((n) => job(n, "Bengaluru, India", "IN"));
    db.pool = [poolRow(1, "Bengaluru, India", "IN"), poolRow(2, "Bengaluru, India", "IN")];
    process.env.RECOMMENDED_POOL_CITY_READ = "1";
    const on = await call("/api/jobs/recommended?page=1&pageSize=25&countryCode=IN&location=Bengaluru&country_code=IN&sort=match");
    expect(on.status).toBe(200);
    expect(db.tables).toContain("job_pool");
    expect((on.body?.jobs ?? []).map((j: any) => j.id).sort()).toEqual([uid(1), uid(2)].sort());
  });

  it("refuses sourceType, because the pool cannot filter on it and ignoring it serves the whole city", async () => {
    db.jobs = [1, 2, 3].map((n) => job(n, "Pune, India", "IN"));
    db.pool = [poolRow(1, "Pune, India", "IN"), poolRow(2, "Pune, India", "IN"), poolRow(3, "Pune, India", "IN")];
    process.env.RECOMMENDED_POOL_CITY_READ = "1";
    const on = await call(`${CITY("Pune", "IN")}&sourceType=aggregator`);
    expect(on.status).toBe(200);
    expect(db.tables).not.toContain("job_pool");
  });

  it("refuses sort=newest, because that pages in the database and this branch cannot page", async () => {
    db.jobs = [1, 2, 3].map((n) => job(n, "Jaipur, India", "IN"));
    db.pool = [poolRow(1, "Jaipur, India", "IN")];
    process.env.RECOMMENDED_POOL_CITY_READ = "1";
    const on = await call(`${CITY("Jaipur", "IN")}&sort=newest`);
    expect(on.status).toBe(200);
    expect(db.tables).not.toContain("job_pool");
  });

  it("refuses a signed-in reader, even on a free account, because the copy has none of their saved filters", async () => {
    db.jobs = [1, 2, 3].map((n) => job(n, "Indore, India", "IN"));
    db.pool = [poolRow(1, "Indore, India", "IN")];
    process.env.RECOMMENDED_POOL_CITY_READ = "1";
    const on = await call(CITY("Indore", "IN"), { signedIn: true });
    expect(on.status).toBe(200);
    expect(db.tables).not.toContain("job_pool");
  });

  it("gives up inside its own budget on a slow pool read, and degrades no more than the flag-off page", async () => {
    // A 3.2s pool read against a 1.5s today read: with the pool sharing the whole budget the page degraded where the
    // flag off took 1.5s. Only the FIRST jobs read is slow, so the flag-on page is 1s of pool plus 1.5s of today's read
    // and the flag-off page is 1.5s - neither degrades, and the comparison is the assertion.
    db.jobs = [1, 2, 3].map((n) => job(n, "Kochi, India", "IN"));
    db.pool = [poolRow(1, "Kochi, India", "IN"), poolRow(2, "Kochi, India", "IN")];
    db.poolDelayMs = 3200;
    db.jobsDelayMs = 1500;
    db.jobsDelayOnce = true;
    const baseline = await call(CITY("Kochi", "IN"));

    db.jobs = [1, 2, 3].map((n) => job(n, "Kollam, India", "IN"));
    db.pool = [poolRow(1, "Kollam, India", "IN"), poolRow(2, "Kollam, India", "IN")];
    db.poolDelayMs = 3200;
    db.jobsDelayMs = 1500;
    db.jobsDelayOnce = true;
    process.env.RECOMMENDED_POOL_CITY_READ = "1";
    const on = await call(CITY("Kollam", "IN"));
    expect(on.status).toBe(200);
    expect(db.tables).toContain("job_pool");
    // All of today's rows, and no degraded mark - the same as the flag-off page, which is the standard.
    expect((on.body?.jobs ?? []).length).toBe((baseline.body?.jobs ?? []).length);
    expect(on.body?.degraded).toBeFalsy();
    expect(baseline.body?.degraded).toBeFalsy();
  }, 30000);

  it("does not read the pool at all when the flag is off", async () => {
    db.jobs = [1, 2, 3].map((n) => job(n, "Boston, United States"));
    const off = await call(CITY("Boston"));
    expect(off.status).toBe(200);
    expect(db.tables).not.toContain("job_pool");
  });
});
