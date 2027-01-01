// A paging walk holds its anchor, in every shape shouldSkipVerifiedFirst leaves out (1 Jan 2027).
//
// A cursor is a position in one order, and a deploy can land between two pages. So a walk here starts on one build and
// goes on with this one: page one and its cursor are made by hand, in the order the earlier build served, and the route
// serves the rest. Every matching job must come exactly once, whichever order that was and whatever the skip flag says.
//
// The fake runs the relation function's own rules: date order, keyset, offset, limit, and 101 rows when no limit is
// sent (supabase/migrations/20261226d). The other filters run on what it returned, as PostgREST does.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { matchesPostgrestOr } from "@/lib/jobs/__tests__/postgrestLogicTree";
import { encodeCursor } from "@/lib/pagination/cursor";

const state = vi.hoisted(() => ({ jobs: [] as any[], readers: 0 }));

vi.mock("@supabase/supabase-js", () => {
  const by = (x: any, y: any, asc: boolean, nullsFirst: boolean) => {
    if (x === y) return 0;
    if (x === null) return nullsFirst ? -1 : 1;
    if (y === null) return nullsFirst ? 1 : -1;
    return (x < y ? -1 : 1) * (asc ? 1 : -1);
  };
  const read = (base: any[]) => {
    const preds: Array<(r: any) => boolean> = [];
    const orders: Array<[string, boolean, boolean]> = [];
    let range: [number, number] = [0, Infinity];
    const run = () => {
      const data = base.filter((r) => preds.every((p) => p(r))).sort((a, b) => {
        for (const [c, asc, nullsFirst] of orders) {
          const d = by(a[c] ?? null, b[c] ?? null, asc, nullsFirst);
          if (d) return d;
        }
        return 0;
      });
      return { data: data.slice(range[0], range[1] + 1), count: data.length, error: null };
    };
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any, rej: any) => Promise.resolve(run()).then(res, rej);
        if (prop === "eq") return (c: string, v: unknown) => (preds.push((r) => r[c] === v), b);
        if (prop === "in") return (c: string, v: unknown[]) => (preds.push((r) => v.includes(r[c])), b);
        if (prop === "or") return (e: string) => (preds.push((r) => matchesPostgrestOr(e, r)), b);
        // Postgres puts NULL first on DESC unless the query says otherwise.
        if (prop === "order") return (c: string, o: { ascending?: boolean; nullsFirst?: boolean } = {}) =>
          (orders.push([c, o.ascending !== false, o.nullsFirst ?? o.ascending === false]), b);
        if (prop === "range") return (f: number, t: number) => ((range = [f, t]), b);
        if (prop === "limit") return (n: number) => ((range = [0, n - 1]), b);
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: run().data[0] ?? null, error: null });
        return () => b;
      },
    });
    return b;
  };
  const relation = (a: any) => {
    const after = (r: any) => (a.p_after_posted_at === null
      ? r.posted_at === null && r.id < a.p_after_id
      : r.posted_at === null || r.posted_at < a.p_after_posted_at || (r.posted_at === a.p_after_posted_at && r.id < a.p_after_id));
    const rows = state.jobs
      .filter((r) => a.p_pill.includes(r.pill) && (!a.p_after_set || after(r)))
      .sort((x, y) => by(x.posted_at, y.posted_at, false, false) || by(x.id, y.id, false, false));
    const from = a.p_offset ?? 0;
    return read(rows.slice(from, from + Math.min(Math.max(a.p_limit ?? 101, 0), 10000)));
  };
  const client = {
    // A new reader on every request, so that the rate limit never ends a walk.
    auth: { getUser: async () => ({ data: { user: { id: `u${(state.readers += 1)}`, email: "u@example.com", user_metadata: {} } }, error: null }) },
    from: (table: string) => read(table.startsWith("jobs") ? state.jobs : []),
    rpc: (name: string, a: any) => {
      if (name === "jobs_matching_job_function_filter") return relation(a);
      if (name === "jobs_matching_industry_filter") return read(state.jobs.filter((r) => r.industry === "ai-ml"));
      return Promise.resolve({ data: name === "jobs_matching_job_function_pill_count" ? 150 : { allowed: true, retry_after: 0, current_count: 1 }, error: null });
    },
  };
  return { createClient: () => client };
});
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const SKIP = "SEARCH_SKIP_VERIFIED_FIRST_ENABLED";
const SESSION = { SEARCH_STABLE_PAGINATION_ENABLED: "true", FEED_SESSION_SECRET: "s".repeat(40) };
const ENV: Record<string, string> = {
  JOB_FUNCTION_PILL_FILTER_ENABLED: "true", CM_EXCLUDED_SKILLS_KEYS: "1", CM_INDUSTRY_FILTER_RPC: "1", CM_COMPANY_TYPE_FILTER_RPC: "1",
};
const SIZE = 10;
let search: (r: Request) => Promise<Response>;

type Order = "verified first" | "by date";
const rank = (v: boolean | null) => (v === null ? 0 : v ? 1 : 2);
const sorted = (rows: any[], order: Order) => [...rows].sort((a, b) => {
  if (order === "verified first" && a.verified !== b.verified) return rank(a.verified) - rank(b.verified);
  if (a.posted_at !== b.posted_at) return a.posted_at === null ? 1 : b.posted_at === null ? -1 : a.posted_at < b.posted_at ? 1 : -1;
  return a.id < b.id ? 1 : -1;
});

const ask = async (qs: string, session?: string) => {
  const res = await search(new Request(`http://localhost/api/jobs/search?pageSize=${SIZE}&eligibility=off${qs}`, {
    headers: { Authorization: "Bearer tok", ...(session ? { "x-search-session": session } : {}) },
  }));
  expect(res.status, qs).toBe(200);
  return (await res.json()) as any;
};

/** Follows the answers from `page` until one says that there is no next page. */
const follow = async (qs: string, served: string[], page: number, cursor: string | null, sessions: string[] = []) => {
  for (; page < 60; page += 1) {
    const body = await ask(`${qs}&page=${page}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, sessions[page - 2]);
    served.push(...body.jobs.map((j: any) => j.id));
    if (body.session?.continuation) sessions = body.session.continuation;
    if (!body.hasNextPage) return served;
    cursor = body.nextCursor;
  }
  throw new Error("the walk did not end");
};

/** Page one as an earlier build served it, in `order` and stopping after `stop` jobs, then the rest from this build. */
const walkAcrossADeploy = (qs: string, match: (r: any) => boolean, order: Order, stop = SIZE) => {
  const before = sorted(state.jobs.filter(match), order).slice(0, stop);
  const last = before[before.length - 1];
  const cursor = encodeCursor(last.posted_at, last.id, order === "verified first" ? { verified: last.verified } : { dateOrder: true });
  return follow(qs, before.map((r) => r.id), 2, cursor);
};

const exactlyOnce = (served: string[], match: (r: any) => boolean) => {
  const want = state.jobs.filter(match).map((r) => r.id);
  const seen = new Set(served);
  expect({ repeated: served.length - seen.size, skipped: want.filter((id) => !seen.has(id)).length, matches: want.length })
    .toEqual({ repeated: 0, skipped: 0, matches: want.length });
};

const PILL = "&jobFunctionPill=Backend%20Engineer";
const NO_COBOL = `&excludedSkills=${encodeURIComponent('["COBOL"]')}`;
const isPill = (r: any) => r.pill === "Backend Engineer";
const noCobol = (r: any) => !r.skills.includes("COBOL");

beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "group-secret-for-tests-0123456789", __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
  search = (await import("@/app/api/jobs/search/route")).GET;
}, 60000);
beforeEach(() => {
  for (const k of [SKIP, ...Object.keys(SESSION)]) delete process.env[k];
  Object.assign(process.env, ENV);
  // 180 jobs, two to an hour and every eleventh undated, with verified true, false and null mixed through the dates. 167
  // carry the pill: more than the 101 the relation answers on its own, so a walk that forgets the limit ends early.
  state.jobs = Array.from({ length: 180 }, (_, i) => ({
    id: `00000000-0000-4000-8000-${String(((i * 37) % 997) + 1).padStart(12, "0")}`,
    pill: i % 14 === 13 ? "Other" : "Backend Engineer", industry: "ai-ml", skills: i % 9 === 8 ? ["COBOL"] : ["Go"],
    title: i % 4 === 3 ? "Platform Engineer" : "Kafka Platform Engineer", job_type: i % 4 === 3 ? "contract" : "full-time",
    company: `Co ${i}`, company_id: `co_${i}`, companies: { name: `Co ${i}`, logo_url: null }, verified: [true, false, null][i % 3],
    location: "Pune, India", country_code: "IN", category: "engineering", remote: false, remote_scope: "onsite",
    posted_at: i % 11 === 10 ? null : new Date(Date.UTC(2026, 11, 30) - Math.floor(i / 2) * 36e5).toISOString(),
    created_at: new Date().toISOString(), description: "", top_keywords: [], status: "active", is_active: true,
  }));
});
afterAll(() => { for (const k of [SKIP, ...Object.keys(SESSION), ...Object.keys(ENV)]) delete process.env[k]; });

describe.each(["off", "on"])("a walk that spans a deploy serves every job once, with the skip flag %s", (flag) => {
  beforeEach(() => { if (flag === "on") process.env[SKIP] = "true"; });

  // The cursor stops inside each part of the verified-first order: null, then true, then false.
  it.each([["null", 20], ["true", 70], ["false", 130]])("a cursor carrying verified %s", async (_part, stop) => {
    exactlyOnce(await walkAcrossADeploy(PILL, isPill, "verified first", stop as number), isPill);
  });

  const shapes: Array<[string, string, (r: any) => boolean, Record<string, string>]> = [
    ["excluded skills", PILL + NO_COBOL, (r) => isPill(r) && noCobol(r), {}],
    // A pill and an industry cannot be asked for together (the route answers 503), so this one walks without the pill.
    ["an industry", `&industriesInclude=${encodeURIComponent('["ai-ml"]')}`, () => true, {}],
    ["a stable session", PILL, isPill, SESSION],
  ];
  describe.each(shapes)("%s", (_shape, qs, match, env) => {
    beforeEach(() => { Object.assign(process.env, env); });
    it.each(["verified first", "by date"] as Order[])("begun %s", async (order) => {
      exactlyOnce(await walkAcrossADeploy(qs, match, order), match);
    });
    it("begun on this build", async () => {
      exactlyOnce(await follow(qs, [], 1, null), match);
    });
  });

  // Ranked by relevance over the newest 200 matches and paged by number, so the walk has no cursor for its own matches.
  it("two keywords", async () => {
    const match = (r: any) => isPill(r) && r.title.startsWith("Kafka");
    exactlyOnce(await follow(`${PILL}&q=kafka%20platform`, [], 1, null), match);
  });

  // The rows past the matches come from a relaxed filter, and that part does hand out a cursor.
  it("two keywords, on into the relaxed rows", async () => {
    const served = await follow("&q=kafka%20platform&jobType=internship", [], 1, null);
    expect(served.length).toBeGreaterThan(SIZE);
    expect(new Set(served).size).toBe(served.length);
  });

  it.each([["a pill and a job type", `${PILL}&jobType=full-time`, isPill], ["a job type", "&jobType=full-time", () => true]] as Array<[string, string, (r: any) => boolean]>)(
    "a page above one with no cursor: %s", async (_name, qs, match) => {
      const served: string[] = [];
      for (let page = 1; page < 60; page += 1) {
        const body = await ask(`${qs}&page=${page}`);
        served.push(...body.jobs.map((j: any) => j.id));
        if (!body.hasNextPage) break;
      }
      exactlyOnce(served, (r) => match(r) && r.job_type === "full-time");
    });
});
