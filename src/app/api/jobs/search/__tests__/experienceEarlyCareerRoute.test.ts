import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { matchesPostgrestOr } from "@/lib/jobs/__tests__/postgrestLogicTree";

// The intern / entry band of the Experience filter, at route level. It used to be a narrow
// `title ilike junior|entry|associate` OR, which dropped internship job_type rows and graduate titles.
// This pins the shared early-career set so a future edit cannot quietly narrow it again: the clause the
// route actually applies is evaluated here against the rows that band is supposed to admit.
const s = vi.hoisted(() => ({
  store: new Map<string, string>(),
  ors: [] as Array<{ table: string; expr: string }>,
  nots: [] as Array<{ table: string; args: unknown[] }>,
}));
const ROWS = [
  {
    id: "a1", title: "Software Engineer", location: "Remote", category: "software", remote: true, remote_scope: "worldwide",
    country_code: "US", job_type: "full-time", verified: true, posted_at: "2026-01-01T00:00:00Z",
    created_at: "2026-01-01T00:00:00Z", first_seen_at: "2026-01-01T00:00:00Z",
  },
];

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const b: any = new Proxy(
      {},
      {
        get(_x, prop) {
          if (prop === "then")
            return (res: any, rej: any) => Promise.resolve({ data: ROWS, count: ROWS.length, error: null }).then(res, rej);
          if (prop === "maybeSingle" || prop === "single") return async () => ({ data: null, error: null });
          if (prop === "or")
            return (expr: string) => {
              s.ors.push({ table, expr });
              return b;
            };
          if (prop === "not")
            return (...args: unknown[]) => {
              s.nots.push({ table, args });
              return b;
            };
          return () => b;
        },
      }
    );
    return b;
  }
  const client = {
    auth: { getUser: async () => ({ data: { user: null }, error: { message: "invalid" } }) },
    from,
    rpc: async () => ({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }),
  };
  return { createClient: () => client };
});
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));
vi.mock("@/lib/cache/redis", async (orig) => ({
  ...(await orig<typeof import("@/lib/cache/redis")>()),
  getRedis: () => ({
    async get(k: string) {
      return s.store.get(k) ?? null;
    },
    async set(k: string, v: string) {
      s.store.set(k, v);
      return true;
    },
    async del() {
      return true;
    },
    async incr() {
      return 1;
    },
    isEnabled: () => true,
  }),
}));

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
  s.store.clear();
  s.ors.length = 0;
  s.nots.length = 0;
});
afterEach(() => {
  s.ors.length = 0;
  s.nots.length = 0;
});

const get = async (qs: string) => {
  const r = await search(new Request(`https://x.test/api/jobs/search?${qs}`));
  return { r, j: await r.json() };
};
const jobOrs = () => s.ors.filter((o) => o.table === "jobs" || o.table === "jobs_public").map((o) => o.expr);

// The rows this band exists for, and the ones it must not claim.
const INTERNSHIP_ROW = { title: "Software Engineering Intern", job_type: "internship" };
const GRADUATE_ROW = { title: "Graduate Software Engineer", job_type: "full-time" };
const FRESHER_ROW = { title: "Fresher Java Developer", job_type: "full-time" };
const PLAIN_ROW = { title: "Software Engineer", job_type: "full-time" };
const SENIOR_ROW = { title: "Senior Software Engineer", job_type: "full-time" };

describe("experience=intern on the search route admits the whole early-career band", () => {
  it("an intern filter admits internship job_type rows and graduate/fresher titles", async () => {
    const { r, j } = await get("experience=intern&pageSize=11");
    expect(r.status).toBe(200);
    expect(j.jobs.length).toBeGreaterThan(0);

    // The band's own clause, taken from what the route actually applied.
    const clause = jobOrs().find((expr) => /job_type\.eq\.internship/.test(expr));
    expect(clause, "the intern band is the shared early-career set").toBeTruthy();
    expect(matchesPostgrestOr(clause!, INTERNSHIP_ROW), "internship job_type row").toBe(true);
    expect(matchesPostgrestOr(clause!, GRADUATE_ROW), "graduate title").toBe(true);
    expect(matchesPostgrestOr(clause!, FRESHER_ROW), "fresher title").toBe(true);
    expect(matchesPostgrestOr(clause!, PLAIN_ROW), "a plain mid-level title").toBe(false);
    expect(matchesPostgrestOr(clause!, SENIOR_ROW), "a senior title").toBe(false);

    // The band also keeps senior/lead titles out explicitly, not only through the OR.
    const nots = s.nots.filter((n) => n.table === "jobs" || n.table === "jobs_public").map((n) => n.args);
    for (const word of ["%senior%", "%sr.%", "%staff%", "%principal%", "%lead%"]) {
      expect(nots.some((a) => a[0] === "title" && a[1] === "ilike" && a[2] === word), word).toBe(true);
    }
  });

  it("a non-intern experience band does not carry the early-career clause", async () => {
    const { r } = await get("experience=senior&pageSize=12");
    expect(r.status).toBe(200);
    const ors = jobOrs();
    expect(ors.some((expr) => /job_type\.eq\.internship/.test(expr))).toBe(false);
    const clause = ors.find((expr) => /title\.ilike\.%senior%/.test(expr));
    expect(clause, "the senior band clause").toBeTruthy();
    expect(matchesPostgrestOr(clause!, SENIOR_ROW), "senior row in a senior band").toBe(true);
    expect(matchesPostgrestOr(clause!, GRADUATE_ROW), "graduate row in a senior band").toBe(false);
    expect(matchesPostgrestOr(clause!, INTERNSHIP_ROW), "internship row in a senior band").toBe(false);
  });
});
