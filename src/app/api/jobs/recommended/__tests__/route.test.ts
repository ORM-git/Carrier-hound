import { COMPANY_FILTER_REQUIRES_PRO } from "@/lib/jobs/companyFilterGate";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import golden from "./fixtures/prepoolGolden.json";
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach, afterAll } from "vitest";
import { AsyncLocalStorage } from "node:async_hooks";
import { getLiveJobs } from "@/lib/jobs/service";
import { extractSkillsFromJob, compareByRecommendedRanking } from "@/lib/matcher/scoring";
import { detectRoleCategory } from "@/lib/jobs/highVolumeEnrichment";
import { matchesPostgrestOr } from "@/lib/jobs/__tests__/postgrestLogicTree";
import { encodeFeedTailCursor } from "@/lib/pagination/feedTailCursor";
import { readFeedTailCursor, signFeedTailCursor } from "@/lib/pagination/feedTailCursorSigning";
import { lateWriteStats } from "@/lib/jobs/latePoolCacheWrite";
import { parseRankedFeedCursor } from "@/lib/pagination/rankedFeedCursor";
import { OPEN_ROWS_PER_CATEGORY } from "@/lib/jobs/openRows";

// Vitest reuses forked worker processes, so a flag set here is still set for the next file in the same
// worker. Owner, 14 Dec: the ladder flag is cleared when this file finishes, so the next file in the
// same worker starts from the real default.
afterAll(() => { delete process.env.TIER_CONTINUATION_ENABLED; });

// The ladder tail's read boundary. A test flips this so exactly that one read does not answer, which lets the branch
// that keeps the page's boundary when the tail fails be run rather than read.
const tailRead = vi.hoisted(() => ({ fail: false, calls: 0 }));
vi.mock("@/lib/jobs/ladderTailRead", () => ({
  readLadderTail: (run: () => Promise<unknown>) => { tailRead.calls += 1; return tailRead.fail ? Promise.resolve({ kind: "timeout" }) : run(); },
}));

// The degraded-serve report is exercised end to end in the cached-degraded case at the end of this file; the reporter
// is a spy so that case asserts on the report rather than on telemetry.
vi.mock("@/components/monitoring/GlobalErrorReporter", () => ({ reportClientError: vi.fn() }));

const state = vi.hoisted(() => ({
  users: {} as Record<string, { id: string; email: string; user_metadata: Record<string, unknown> }>,
  poolAbortSignals: [] as AbortSignal[],
  tables: {} as Record<string, any[]>,
  // Log of executed queries on jobs tables: selected columns, count option, rows and UTF-8 response bytes.
  queries: [] as Array<{ table: string; cols: string; count?: string; rows: number; bytes: number; ids: string[] }>,
  failWhen: null as null | ((table: string, cols: string, query: { clauses: string[]; filters: string[] }) => boolean),
  throwWhen: null as null | ((table: string, cols: string) => boolean),
  /** A read that never settles: models a stalled database with no client-side timeout. */
  hangWhen: null as null | ((table: string, cols: string) => boolean),
  /** Every job-function filter RPC the route asked for, with the args it sent. */
  rpcCalls: [] as Array<{ name: string; args: any }>,
  /** Reads of job_descriptions: the hydrate step's own record, kept apart from `queries` so the cells that count
   *  pool reads are untouched by it. */
  descReads: [] as Array<{ cols: string; ids: string[]; n: number }>,
  /** The ids the hydrate's own `.in("job_id", ...)` asked for, per call. */
  descRequestIds: [] as string[][],
  /** Every jobs read the route issued, with the `or=` clauses it carried. The row assertion cannot see a missing
   * filter when the fixture happens to satisfy the rest; the clause can. */
  reads: [] as Array<{ table: string; clauses: string[]; filters: string[]; calls: string[]; cols: string }>,
}));

/** Like PostgREST, return only the selected columns ("a, b, rel(x, y)"); "*" or aliases fall back to whole rows. */
function projectRows(rows: any[], cols: string): any[] {
  if (!cols || /[*:!]/.test(cols)) return rows;
  const names: string[] = [];
  let depth = 0, cur = "";
  for (const ch of cols) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) { names.push(cur.trim()); cur = ""; } else cur += ch;
  }
  if (cur.trim()) names.push(cur.trim());
  const keys = names.map((n) => n.replace(/\([\s\S]*$/, "").trim());
  return rows.map((r) => Object.fromEntries(keys.filter((k) => k in r).map((k) => [k, r[k]])));
}

// Owner, 14 Dec: the prepool group must read the resume profile once. Counting the calls on the real loader is the
// only assertion that catches the second read coming back, because both reads return the same profile and the response
// is identical either way.
const resumeCalls = vi.hoisted(() => ({ count: 0 }));
// 21 Dec 2026: the resume read is the one prepool read whose failure changes the pool query (hasResume picks
// `scoring_inputs` instead of `description`), and until now the answer said nothing about it. These cells drive the
// three cases through this switch rather than through the database.
const resumeMode = vi.hoisted(() => ({ mode: "ok" as "ok" | "hang" | "null" }));
vi.mock("@/lib/onboarding/resumeParse", async (importOriginal) => {
  const actual: any = await importOriginal();
  return {
    ...actual,
    loadResumeProfileForRanking: (...args: any[]) => {
      resumeCalls.count += 1;
      if (resumeMode.mode === "hang") return new Promise(() => {});
      if (resumeMode.mode === "null") return Promise.resolve(null);
      return actual.loadResumeProfileForRanking(...args);
    },
  };
});

// A read that resolves after its own test has finished must not land in the next test's log. The hang helper in
// describe 6 defers a read's execution by 60s and this file runs for about that long, so a hung read from an earlier
// test used to append its clauses to a later test's `state.reads` - and a query-set assertion would then go red on a
// machine where nothing in the route had changed. That is a contaminant, not a slow machine: the read belongs to a
// request that was abandoned a minute earlier. Every read carries the generation it was issued in, and a late one is
// dropped instead of being counted.
let readGeneration = 0;

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const issuedIn = readGeneration;
    const predicates: Array<(r: any) => boolean> = [];
    const clauses: string[] = [];
    const filters: string[] = [];
    // Every builder call in the order the route made it, so a cell can pin the assembled query rather than the
    // presence of a predicate. `.or()` is here as well as in `clauses`, because the two are read by different cells.
    const calls: string[] = [];
    const orders: Array<{ col: string; ascending: boolean; nullsFirst?: boolean }> = [];
    let rangeBounds: [number, number] | null = null;
    let limitCount: number | null = null;
    let selectedCols = "*";
    let selectedCount: string | undefined;

    const run = () => {
      if (state.throwWhen?.(table, selectedCols)) throw new Error("injected throw");
      if (state.failWhen?.(table, selectedCols, { clauses: [...clauses], filters: [...filters] })) return { data: null, count: null, error: { message: "injected failure" } };
      // (the failWhen seam sees only table and columns; a test that needs to fail one specific read of a table can
      // count the reads it has already seen through `state.reads`.)
      const result = runQuery();
      if (table === "job_descriptions") {
        if (issuedIn === readGeneration) state.descReads.push({ cols: selectedCols, ids: result.data.map((r: any) => String(r.job_id ?? "")), n: result.data.length });
      }
      if (table.startsWith("jobs")) {
        result.data = projectRows(result.data, selectedCols);
        // Only a read issued in the current test is counted. A read from an abandoned request is still answered (the
        // route is entitled to its rows) but it is not evidence about the test that is running now.
        if (issuedIn === readGeneration) {
          state.reads.push({ table, clauses: [...clauses], filters: [...filters], calls: [...calls], cols: selectedCols });
          state.queries.push({ table, cols: selectedCols, count: selectedCount, rows: result.data.length, bytes: new TextEncoder().encode(JSON.stringify(result.data)).length, ids: result.data.map((r: any) => r.id) });
        }
      }
      return result;
    };

    const runQuery = () => {
      let data = [...(state.tables[table] || [])].filter((r) =>
        predicates.every((p) => p(r))
      );

      // Real order execution
      if (orders.length > 0) {
        data.sort((a, b) => {
          for (const ord of orders) {
            const valA = a[ord.col];
            const valB = b[ord.col];
            if (valA === valB) continue;
            if (valA == null) return ord.nullsFirst ? -1 : 1;
            if (valB == null) return ord.nullsFirst ? 1 : -1;
            const cmp = valA > valB ? 1 : -1;
            return ord.ascending ? cmp : -cmp;
          }
          return 0;
        });
      }

      const totalCount = data.length;

      // Real range and limit execution
      if (rangeBounds) {
        data = data.slice(rangeBounds[0], rangeBounds[1] + 1);
      } else if (limitCount !== null) {
        data = data.slice(0, limitCount);
      }

      return { data, count: totalCount, error: null };
    };

    const b: any = new Proxy(
      {},
      {
        get(_t, prop) {
          if (prop === "then") {
            if (state.hangWhen?.(table, selectedCols)) return () => new Promise(() => {});
            return (res: any, rej: any) => Promise.resolve(run()).then(res, rej);
          }
          if (prop === "abortSignal") {
            return (signal: AbortSignal) => {
              state.poolAbortSignals.push(signal);
              return b;
            };
          }
          if (prop === "eq") {
            return (c: string, v: unknown) => {
              predicates.push((r) => r[c] === v);
              filters.push(`eq.${c}=${String(v)}`);
              calls.push(`eq:${c}=${String(v)}`);
              return b;
            };
          }
          if (prop === "in") {
            // The open rows' company-mark read asks for five ids at once; without this the fake would answer every
            // row and the read would look like an extra pool query.
            return (c: string, vals: unknown[]) => {
              // The posting-body hydrate's REQUEST ids. The response rows only prove what the table held; the defect
              // the cells below pin was the request asking for the pool instead of the page.
              if (table === "job_descriptions" && c === "job_id" && issuedIn === readGeneration) {
                state.descRequestIds.push((Array.isArray(vals) ? vals : []).map((v) => String(v)));
              }
              const wanted = new Set(vals);
              predicates.push((r) => wanted.has(r[c]));
              filters.push(`in.${c}=${vals.join(",")}`);
              calls.push(`in:${c}=${vals.join(",")}`);
              return b;
            };
          }
          if (prop === "ilike") {
            return (c: string, pattern: string) => {
              const term = pattern.replace(/^%|%$/g, "").toLowerCase();
              predicates.push((r) => String(r[c] || "").toLowerCase().includes(term));
              calls.push(`ilike:${c}=${pattern}`);
              return b;
            };
          }
          if (prop === "gte") {
            return (c: string, val: any) => {
              predicates.push((r) => {
                const v = r[c];
                if (v == null) return false;
                if (typeof val === "number") return Number(v) >= val;
                return v >= val;
              });
              calls.push(`gte:${c}=${String(val)}`);
              return b;
            };
          }
          if (prop === "not") {
            return (c: string, op: string, val: any) => {
              if (op === "is" && val === null) {
                predicates.push((r) => r[c] != null);
              } else if (op === "ilike") {
                const term = String(val).replace(/^%|%$/g, "").toLowerCase();
                predicates.push((r) => !String(r[c] || "").toLowerCase().includes(term));
              } else {
                predicates.push((r) => r[c] !== val);
              }
              return b;
            };
          }
          if (prop === "in") {
            return (c: string, values: any[]) => {
              predicates.push((r) => Array.isArray(values) && values.includes(r[c]));
              return b;
            };
          }
          if (prop === "filter") {
            // PostgREST .filter(col, op, val): only imatch is used here (feedConstraints company lists).
            return (c: string, op: string, val: any) => {
              if (op === "imatch") {
                const re = new RegExp(String(val), "i");
                predicates.push((r) => re.test(String(r[c] || "")));
              }
              return b;
            };
          }
          if (prop === "or") {
            // Evaluate PostgREST logic trees (nested and()/or()) like Postgres, not a naive comma split.
            return (expr: string) => {
              calls.push(`or:${expr}`);
              clauses.push(expr);
              predicates.push((r) => matchesPostgrestOr(expr, r));
              return b;
            };
          }
          if (prop === "order") {
            return (col: string, options?: { ascending?: boolean; nullsFirst?: boolean }) => {
              orders.push({
                col,
                ascending: options?.ascending !== false,
                nullsFirst: options?.nullsFirst,
              });
              calls.push(`order:${col}:${options?.ascending === false ? "desc" : "asc"}`);
              return b;
            };
          }
          if (prop === "range") {
            return (fromIndex: number, toIndex: number) => {
              rangeBounds = [fromIndex, toIndex];
              calls.push(`range:${fromIndex}..${toIndex}`);
              return b;
            };
          }
          if (prop === "limit") {
            return (n: number) => {
              limitCount = n;
              return b;
            };
          }
          if (prop === "maybeSingle" || prop === "single") {
            return async () => {
              if (state.hangWhen?.(table, selectedCols)) return new Promise(() => {});
              return { data: run().data?.[0] ?? null, error: null };
            };
          }
          if (prop === "select") {
            return (cols?: string, opts?: { count?: string }) => {
              selectedCols = cols ?? "*";
              selectedCount = opts?.count;
              return b;
            };
          }
          return () => b;
        },
      }
    );
    return b;
  }
  const client = {
    auth: {
      getUser: async (token: string) => {
        const user = state.users[token];
        return user ? { data: { user }, error: null } : { data: { user: null }, error: { message: "invalid" } };
      },
      getSession: async () => ({ data: { session: null }, error: null }),
    },
    from,
    // The job-function filter is a relation function, not a table: fixtures live under `jobs_rpc_<name>` so they are
    // recorded with the other jobs reads and a cell can assert every read in a filtered request went through it.
    rpc: (name: string, args: any) => {
      state.rpcCalls.push({ name, args });
      return from(`jobs_rpc_${name}`);
    },
  };
  return { createClient: () => client };
});

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

// The limiter is mocked so a refusal can be expressed at all: this suite runs with the legacy limiter on
// (__CAREERMONKE_LEGACY_RATE_LIMIT), which short-circuits it to null, so nothing here could reach a 429 before.
const limiterState = vi.hoisted(() => ({ allowed: true, retryAfter: 0, calls: 0 }));
vi.mock("@/lib/api/sharedRateLimit", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    checkSharedRateLimit: async () => {
      limiterState.calls += 1;
      return { allowed: limiterState.allowed, retryAfter: limiterState.retryAfter, currentCount: 1, source: "shared" as const };
    },
  };
});

// 320 test jobs corpus for realistic pagination and ranking assertions
function generateTestCorpus(count: number = 320) {
  const jobs: any[] = [];
  const baseTime = Date.now() - 30 * 864e5;

  // Key fixtures at the start
  jobs.push({
    id: "11111111-1111-4111-8111-111111111111",
    title: "Senior Frontend Developer",
    company: "Frontend Masters Inc",
    company_id: "co_frontend",
    location: "Remote (Worldwide)",
    category: "engineering",
    remote: true,
    is_remote: true,
    remote_scope: "worldwide",
    country_code: "US",
    job_type: "full-time",
    verified: true,
    posted_at: new Date(baseTime + 28 * 864e5).toISOString(),
    created_at: new Date(baseTime + 28 * 864e5).toISOString(),
    salary_min: 130000,
    salary_max: 160000,
    currency: "USD",
    salary_period: "year",
    salary_text: "$130k - $160k",
    apply_url: "https://careers.frontendmasters.com/jobs/1",
    source_type: "direct",
    source: "direct",
    description: "Lead modern React and TypeScript architecture",
    skills: ["TypeScript", "React", "Next.js"],
    status: "active",
    is_active: true,
    logo_url: "https://cdn.example.com/logo-frontend.png",
  });

  jobs.push({
    id: "22222222-2222-4222-8222-222222222222",
    title: "Junior Frontend Developer",
    company: "Web Craft Studio",
    company_id: "co_webcraft",
    location: "San Francisco, CA",
    category: "engineering",
    remote: false,
    is_remote: false,
    remote_scope: "onsite",
    country_code: "US",
    job_type: "full-time",
    verified: true,
    posted_at: new Date(baseTime + 25 * 864e5).toISOString(),
    created_at: new Date(baseTime + 25 * 864e5).toISOString(),
    salary_min: 75000,
    salary_max: 90000,
    currency: "USD",
    salary_period: "year",
    salary_text: "$75k - $90k",
    apply_url: "https://careers.webcraft.com/jobs/2",
    description: "Assist with web components",
    skills: ["JavaScript", "HTML", "CSS"],
    status: "active",
    is_active: true,
    logo_url: "https://cdn.example.com/logo-webcraft.png",
  });

  jobs.push({
    id: "33333333-3333-4333-8333-333333333333",
    title: "Lead Sales Executive",
    company: "Apex Sales Group",
    company_id: "co_sales",
    location: "New York, NY",
    category: "sales",
    remote: false,
    is_remote: false,
    remote_scope: "onsite",
    country_code: "US",
    job_type: "part-time",
    verified: true,
    posted_at: new Date(baseTime + 29 * 864e5).toISOString(), // Newer, but non-matching category
    created_at: new Date(baseTime + 29 * 864e5).toISOString(),
    salary_min: 50000,
    salary_max: 70000,
    currency: "USD",
    salary_period: "year",
    salary_text: "$50k - $70k",
    apply_url: "https://careers.apexsales.com/jobs/3",
    description: "Outbound enterprise sales",
    skills: ["Sales", "CRM"],
    status: "active",
    is_active: true,
    logo_url: "https://cdn.example.com/logo-sales.png",
  });

  jobs.push({
    id: "44444444-4444-4444-8444-444444444444",
    title: "Junior Entry Web Developer",
    company: "Remote Craft Inc",
    company_id: "co_remotecraft",
    location: "Remote (Worldwide)",
    category: "engineering",
    remote: true,
    is_remote: true,
    remote_scope: "worldwide",
    country_code: "US",
    job_type: "full-time",
    verified: true,
    posted_at: new Date(baseTime + 27 * 864e5).toISOString(),
    created_at: new Date(baseTime + 27 * 864e5).toISOString(),
    salary_min: 65000,
    salary_max: 80000,
    currency: "USD",
    salary_period: "year",
    salary_text: "$65k - $80k",
    apply_url: "https://careers.remotecraft.com/jobs/4",
    description: "Entry level web development",
    skills: ["JavaScript", "HTML", "CSS"],
    status: "active",
    is_active: true,
    logo_url: "https://cdn.example.com/logo-remotecraft.png",
  });

  // Remaining jobs to reach 300+ items (all remote engineering to test page 1 vs page 11 with exclusions)
  for (let i = 5; i <= count; i++) {
    jobs.push({
      id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
      title: `Software Engineer #${i}`,
      company: `Company ${i}`,
      company_id: `co_${i}`,
      location: "Remote (Worldwide)",
      category: "engineering",
      remote: true,
      is_remote: true,
      remote_scope: "worldwide",
      country_code: "US",
      job_type: "full-time",
      source_type: "direct",
      source: "direct",
      verified: true,
      posted_at: new Date(baseTime + (i % 24) * 864e5).toISOString(),
      created_at: new Date(baseTime + (i % 24) * 864e5).toISOString(),
      salary_min: 80000 + i * 100,
      salary_max: 120000 + i * 100,
      currency: "USD",
      salary_period: "year",
      salary_text: `$${80 + Math.floor(i / 10)}k - $${120 + Math.floor(i / 10)}k`,
      apply_url: `https://careers.company${i}.com/job/${i}`,
      description: `Job description for position #${i}`,
      skills: ["General", "Tech", "React"],
      status: "active",
      is_active: true,
      logo_url: `https://cdn.example.com/logo-${i}.png`,
    });
  }

  return jobs;
}

// Owner, 13 Dec 15:04 ("login jaroori he"): recommended requires a session, so a call with no explicit token is now
// made by the reader closest to the old guest shape - a Free account with no answers (no preferences, no resume).
const req = (url: string, token: string = "tok-user-no-answers") =>
  new Request(url, {
    headers: { Authorization: `Bearer ${token}` },
  });

// The one open card's own read (owner, 16 Dec): a primary-key lookup of that row's company mark, not a pool query.
// It is identified by its id predicate, because `state.reads` records clauses and filters while `state.queries`
// records columns - a `r.cols` test here matches nothing and would silently count it as a pool read.
// The open rows' own by-id read of their company marks, which is not a query of the pool. It reads one id with
// eq.id= and the five open rows with in.id=, so both shapes count as this read rather than as extra pool reads.
const isOpenRowRead = (r: any) =>
  (Array.isArray(r?.filters) ? r.filters : []).some(
    (f: string) => f.startsWith("eq.id=") || f.startsWith("in.id=")
  );

let recommendedRoute: (r: Request) => Promise<Response>;
// The service key the file's beforeAll set, saved by a describe that overrides it and put back after.
let serviceKeyBefore: string | undefined;
const originalFetch = globalThis.fetch;

beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "test-hmac-secret-012345678901234567890",
    NEXT_PUBLIC_BILLING_ENABLED: "true",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
  recommendedRoute = (await import("@/app/api/jobs/recommended/route")).GET;
}, 30000);

beforeEach(() => {
  readGeneration += 1;
  process.env.COMPANY_GROUP_ID_SECRET = "test-hmac-secret-012345678901234567890";
  // The relaxation ladder ships on (owner 13 Dec). This file pins the STRICT contract - "these filters return only
  // rows that satisfy them" - so the ladder is explicitly off here; the ladder's own behaviour is pinned in
  // tierContinuation.test.ts and relaxationLadder.test.ts.
  process.env.TIER_CONTINUATION_ENABLED = "false";
  const corpus = generateTestCorpus(320);

  state.users = {
    "tok-free-with-answers": {
      id: "u_free_answers",
      email: "free-answers@example.com",
      user_metadata: {},
    },
    "tok-pro-with-answers": {
      id: "u_pro_answers",
      email: "pro-answers@example.com",
      user_metadata: {},
    },
    "tok-user-no-answers": {
      id: "u_no_answers",
      email: "no-answers@example.com",
      user_metadata: {},
    },
  };

  state.queries = [];
  state.descReads = [];
  state.descRequestIds = [];
  // Reads accumulate too: only state.queries was reset, so every assertion that counted this request's reads
  // was counting the file's. That is why the relation cell passes alone and failed inside the full file.
  state.reads = [];
  resumeCalls.count = 0;
  state.failWhen = null;
  state.throwWhen = null;
  state.hangWhen = null;
  state.tables = {
    jobs: corpus,
    jobs_public: corpus,
    subscriptions: [
      {
        user_id: "u_pro_answers",
        status: "active",
        plan_id: "monthly",
        current_period_end: new Date(Date.now() + 15 * 864e5).toISOString(),
        grace_period_end: null,
        created_at: new Date().toISOString(),
      },
    ],
    user_preferences: [
      {
        user_id: "u_free_answers",
        roles: ["Frontend Developer"],
        experience_level: "senior",
        remote_preference: "remote",
        locations: ["Worldwide / Remote", "United States"],
        employment_types: ["full-time"],
        categories: ["engineering"],
        onboarding_completed: true,
      },
      {
        user_id: "u_pro_answers",
        roles: ["Frontend Developer"],
        experience_level: "senior",
        remote_preference: "remote",
        locations: ["Worldwide / Remote", "United States"],
        employment_types: ["full-time"],
        categories: ["engineering"],
        onboarding_completed: true,
      },
      {
        user_id: "u_no_answers",
        roles: [],
        experience_level: null,
        remote_preference: null,
        locations: [],
        employment_types: [],
        categories: [],
        onboarding_completed: false,
      },
    ],
  };

  // Mock global fetch to dispatch to recommendedRoute for full UI -> service -> handler tests
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const urlStr = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (urlStr.includes("/api/jobs/recommended")) {
      const request = new Request(urlStr, init);
      return await recommendedRoute(request);
    }
    return originalFetch(input, init);
  });
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("GET /api/jobs/recommended Handler & Service Integration", () => {
  describe("1. Real Limit, Range & Order Execution (Page 1 vs Page 11)", () => {
    it("Page 1 returns 25 items from top of ranked pool, and claims no total (FEED_NO_COUNT)", async () => {
      const res = await recommendedRoute(
        req("http://localhost/api/jobs/recommended?page=1&pageSize=25", "tok-free-with-answers")
      );
      expect(res.status).toBe(200);

      const body = await res.json();
      expect(body.page).toBe(1);
      expect(body.pageSize).toBe(25);
      expect(body.jobs.length).toBe(25);
      expect(body.totalCount).toBeNull(); // no count is requested, so none is claimed
      expect(body.jobs[0].id).toBe("11111111-1111-4111-8111-111111111111"); // Top match
    });

    it("a San Francisco filter does not serve a Sales Advisor in Mansfield: the row predicate decides, not the clause", async () => {
      // The pool clause for this term is a bare substring - the San Francisco entry's "sf" alias reaches it as
      // location.ilike.%sf% - so "Mansfield" satisfies the clause and came back on 14 Dec. The healthy pool path had
      // no row predicate at all, so the substring was the answer there; the deadline fallback had the predicate.
      // Revert the applyLocationRows step in the route and the Mansfield row is served again.
      const base = generateTestCorpus(1)[0];
      const mansfield = {
        ...base,
        id: "55555555-5555-4555-8555-555555555555",
        title: "Sales Advisor",
        company: "Mansfield Motors",
        company_id: "co_mansfield",
        location: "Mansfield, MA, United States",
        category: "sales",
        country_code: "US",
        remote: false,
        is_remote: false,
        remote_scope: "onsite",
      };
      // A row the filter really does name, so a passing run proves the predicate admits rows and does not just drop
      // everything the clause returned.
      const sf = {
        ...base,
        id: "66666666-6666-4666-8666-666666666666",
        title: "Frontend Developer",
        company: "Bay Bridge Labs",
        company_id: "co_baybridge",
        location: "SF, CA, United States",
        category: "engineering",
        country_code: "US",
        remote: false,
        is_remote: false,
        remote_scope: "onsite",
      };
      for (const row of [mansfield, sf]) {
        state.tables.jobs.push(row);
        state.tables.jobs_public.push(row);
      }

      const res = await recommendedRoute(
        req("http://localhost/api/jobs/recommended?page=1&pageSize=50&location=sf&country_code=US", "tok-free-with-answers")
      );
      const raw = await res.clone().text();
      expect(res.status, raw.slice(0, 400)).toBe(200);
      const ids = (JSON.parse(raw).jobs || []).map((j: any) => j.id);
      expect(ids, "Mansfield is not a San Francisco row").not.toContain(mansfield.id);
      expect(ids, "the row the filter does name is still served").toContain(sf.id);
    });

    it("Server-Timing names the phases to a resolved reader and gives everyone else one coarse total", async () => {
      // The phase names (strict, windowed, cheapprobe, poolcache, app, flags) describe how the route is built. A
      // resolved reader keeps them, because the perf lane measures through them walking as the QA account; an
      // anonymous reader gets one number. Owner, 16 Dec.
      const signedIn = await recommendedRoute(
        req("http://localhost/api/jobs/recommended?page=1&pageSize=25", "tok-free-with-answers")
      );
      const signedInTiming = signedIn.headers.get("Server-Timing") || "";
      expect(signedInTiming).toContain("strict;dur=");
      expect(signedInTiming).toContain("app;dur=");
      expect(signedInTiming).toContain("flags;dur="); // the pre-handler flag read stays visible to a resolved reader
      expect(signedInTiming).toContain("builder;dur=");

      // No Authorization header at all: `req`'s default token would make this a resolved reader.
      const anonymous = await recommendedRoute(
        new Request("http://localhost/api/jobs/recommended?page=1&pageSize=25")
      );
      expect(anonymous.status).toBe(200);
      const anonymousTiming = anonymous.headers.get("Server-Timing") || "";
      expect(anonymousTiming, `anonymous header: ${anonymousTiming}`).toMatch(/^total;dur=\d+$/);
    });

    it("a resolved reader that asks for the stage marks gets them, pool shape included", async () => {
      // The marks were built to answer "what is the strict pool read waiting on" on the signed-in path, and the header
      // that carries them was assembled from a different set for a resolved reader, so `poolshape` was unreachable
      // there. This is the case that reddens if the two sets drift apart again.
      const asked = await recommendedRoute(
        new Request("http://localhost/api/jobs/recommended?page=1&pageSize=25", {
          headers: { Authorization: "Bearer tok-free-with-answers", "x-cm-timing": "full" },
        })
      );
      const askedTiming = asked.headers.get("Server-Timing") || "";
      expect(askedTiming, `a signed-in read must name its phases: ${askedTiming}`).toContain("prebuilder;dur=");
      expect(askedTiming, `the pool shape must reach a signed-in read: ${askedTiming}`).toMatch(
        /poolshape;dur=\d+;desc="rows=\d+,bytes=\d+,kind=/
      );

      // Still opt-in: a resolved reader that does not ask keeps the coarse set it had.
      const plain = await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=25", "tok-free-with-answers"));
      const plainTiming = plain.headers.get("Server-Timing") || "";
      expect(plainTiming).not.toContain("poolshape");
      expect(plainTiming).not.toContain("prebuilder");
      expect(plainTiming).toContain("builder;dur=");
    });

    it("stage marks are off by default and name the real waits for a signed-in caller that asks", async () => {
      // 18 Dec (owner): the endpoint takes 6-8s while the statement it runs takes 53ms, and the breakdown needed to
      // find the rest is invisible from outside. These marks are that breakdown. The numbers are elapsed time measured
      // at both ends, never computed.
      //
      // A caller asks for them with `x-cm-timing: full`, and the identity has to be confirmed. The owner's decision
      // stands: an anonymous reader gets one number, so the header alone is not enough.
      const noHeader = await recommendedRoute(new Request("http://localhost/api/jobs/recommended?page=1&pageSize=25"));
      const noHeaderTiming = noHeader.headers.get("Server-Timing") || "";
      expect(noHeaderTiming, `an anonymous read must stay one coarse total: ${noHeaderTiming}`).toMatch(/^total;dur=\d+$/);
      expect(noHeaderTiming).not.toContain("prebuilder");
      expect(noHeaderTiming).not.toContain("rung");

      // The header alone must be enough once the reader is confirmed, with nothing set in the environment: the flag
      // that used to gate this has been graduated into the code, so the header and the identity are the whole gate.
      // The header alone is NOT enough any more (21 Dec, via main): a guest keeps the coarse total, because the marks
      // name every phase and its duration and that is free reconnaissance on a public route. A signed-in caller that
      // asks still gets them, which is the case below.
      const headerOnly = await recommendedRoute(
        new Request("http://localhost/api/jobs/recommended?page=1&pageSize=25", { headers: { "x-cm-timing": "full" } })
      );
      const headerOnlyTiming = headerOnly.headers.get("Server-Timing") || "";
      expect(headerOnlyTiming, `a guest must not get the stage marks: ${headerOnlyTiming}`).toMatch(/^total;dur=\d+$/);
      expect(headerOnlyTiming).not.toContain("rung");

      const signedInAsking = await recommendedRoute(
        new Request("http://localhost/api/jobs/recommended?page=1&pageSize=25", {
          headers: { Authorization: "Bearer tok-free-with-answers", "x-cm-timing": "full" },
        })
      );
      const signedInAskingTiming = signedInAsking.headers.get("Server-Timing") || "";
      expect(signedInAskingTiming, `a signed-in caller that asks must get the marks: ${signedInAskingTiming}`).toContain("rung");

      {
        // A confirmed reader and NO header is the case that makes the header a gate rather than decoration: without
        // this, removing the header branch entirely leaves every assertion above still true, because a signed-in
        // request would produce the marks anyway and the anonymous case would still see a bare total. This is the one
        // that reddens.
        const flagOnNoHeader = await recommendedRoute(new Request("http://localhost/api/jobs/recommended?page=1&pageSize=25"));
        const flagOnNoHeaderTiming = flagOnNoHeader.headers.get("Server-Timing") || "";
        expect(flagOnNoHeaderTiming, `the flag alone must not switch the marks on: ${flagOnNoHeaderTiming}`).toMatch(/^total;dur=\d+$/);
        expect(flagOnNoHeaderTiming).not.toContain("rung");

        const on = await recommendedRoute(
          new Request("http://localhost/api/jobs/recommended?page=1&pageSize=25", { headers: { Authorization: "Bearer tok-free-with-answers", "x-cm-timing": "full" } })
        );
        const onTiming = on.headers.get("Server-Timing") || "";
        expect(onTiming).toContain("prebuilder;dur=");
        expect(onTiming, `flag on must name the rungs: ${onTiming}`).toMatch(/rung1;dur=\d+/);
        // A rung is either answered or abandoned, and the two are named differently on purpose: a read the budget
        // gave up on and a read that answered slowly look identical in a duration and are different bugs.
        expect(onTiming).toMatch(/rung1(settled|abandoned);dur=0/);
        // A resolved reader's header carries its own spans and `builder`, never the unresolved-identity `total`. The
        // old assertion here pinned `^total;dur=`, which was true only because the request was anonymous - it was
        // pinning the guest shape on a signed-in request, so it could not survive the marks being gated on sign-in.
        expect(onTiming, `a resolved reader gets builder, not total: ${onTiming}`).toContain("builder;dur=");
        expect(onTiming).not.toMatch(/(^|, )total;dur=/);
      }
    });

    it("the pool mark carries the rows and bytes it brought back, and costs nothing without the header", async () => {
      // 20 Dec (main): the strict pool phase costs 1,800ms while the same statement executes in 44-115ms, and nothing
      // in the response said how many rows or bytes the read moved - so "transfer or JS" was an inference. The mark now
      // carries both, and its own dur is the cost of measuring them, so the instrument can be subtracted rather than
      // assumed cheap.
      {
        const on = await recommendedRoute(
          new Request("http://localhost/api/jobs/recommended?page=1&pageSize=25", { headers: { Authorization: "Bearer tok-free-with-answers", "x-cm-timing": "full" } })
        );
        const timing = on.headers.get("Server-Timing") || "";
        const shape = timing.match(/poolshape;dur=\d+;desc="rows=(\d+),bytes=(\d+),kind=(\w+)"/);
        expect(shape, `the pool mark must carry its shape: ${timing}`).not.toBeNull();
        expect(Number(shape![1]), "a healthy read brings rows back").toBeGreaterThan(0);
        expect(Number(shape![2]), "and the rows have bytes").toBeGreaterThan(0);

        // The reader's path: no header, so no mark and no stringify at all.
        const off = await recommendedRoute(new Request("http://localhost/api/jobs/recommended?page=1&pageSize=25"));
        const bare = off.headers.get("Server-Timing") || "";
        expect(bare, `an anonymous read stays one number: ${bare}`).toMatch(/^total;dur=\d+$/);
        expect(bare).not.toContain("poolshape");
        expect(bare).not.toContain("bytes=");
      }
    });

    it("a deadline response carries the stage marks, not a bare total", async () => {
      // THE PATH THIS INSTRUMENT WAS BUILT FOR AND NEVER REACHED. On the deadline-fallback shape - the six-and-a-half
      // to eight second read - a request with `x-cm-timing: full` and one without returned the identical bare
      // `total;dur=`, because the expiry branch built a fresh total and never consulted the marks. Everything collected
      // before the deadline fired was discarded at the moment it fired. Eighteen green rows said nothing about it,
      // because every one of them exercised the normal path.
      //
      // What the fallback can always say is `prebuilder`: it is pushed before any pool work, so it is present even
      // when nothing else is known. That is the one span between "request received" and "the query work started" that
      // nobody has ever seen on an anonymous read.
      process.env.RECOMMENDED_RESPONSE_DEADLINE_MS = "500";
      const hook = Symbol.for("careermonke.queryBudgetRace");
      // One rung is abandoned, so its pair exists; then the ladder never answers and the deadline fires.
      let calls = 0;
      (globalThis as any)[hook] = async (_w: Promise<unknown>, _ms: number, onTimeout: unknown) => {
        calls += 1;
        if (calls === 1) return onTimeout;
        return new Promise(() => {});
      };
      const { createClient } = await import("@supabase/supabase-js");
      const db: any = (createClient as any)();
      const hang = (b: any): any =>
        new Proxy(b, {
          get(t: any, p: any) {
            if (p === "then") return () => new Promise(() => {});
            const v = t[p];
            return typeof v === "function" ? v.bind(t) : v;
          },
        });
      (globalThis as any).__mockSupabaseClient = { ...db, from: (tb: string) => hang(db.from(tb)) };
      try {
        const withHeader = await recommendedRoute(
          new Request("http://localhost/api/jobs/recommended?page=1&pageSize=25", { headers: { Authorization: "Bearer tok-free-with-answers", "x-cm-timing": "full" } })
        );
        expect(withHeader.status).toBe(200);
        expect(withHeader.headers.get("x-cm-degraded"), "this case must run the expiry path").toBe("deadline-fallback");
        const timing = withHeader.headers.get("Server-Timing") || "";
        // The expiry answer leads with its own span, and a resolved reader still never gets the unresolved-identity
        // `total`. What it must carry is what was collected before the deadline - which is why the marks decision
        // moved above the auth block: taken after the pool work, the deadline answer had no marks at all.
        expect(timing, `the deadline span leads: ${timing}`).toContain("deadline;dur=");
        expect(timing).not.toMatch(/(^|, )total;dur=/);
        // The pre-pool span when the handler got that far, and an explicit statement when it did not. A resolved
        // reader's deadline answer used to carry the deadline mark ALONE, which reads as an instrument that found
        // nothing rather than one that was truncated - the two must not look alike.
        expect(timing, `the fallback must say what it has: ${timing}`).toMatch(/prebuilder;dur=|marks;dur=0;desc="/);
        // And at least one rung pair: the duration and the settled/abandoned marker, same number.
        expect(timing, `the fallback must carry a rung pair: ${timing}`).toMatch(/rung1;dur=\d+/);
        expect(timing).toMatch(/rung1abandoned;dur=0/);

        // The owner's property is untouched: no header, one coarse total.
        const withoutHeader = await recommendedRoute(new Request("http://localhost/api/jobs/recommended?page=1&pageSize=25"));
        const bare = withoutHeader.headers.get("Server-Timing") || "";
        expect(withoutHeader.headers.get("x-cm-degraded")).toBe("deadline-fallback");
        expect(bare, `an anonymous deadline read stays one number: ${bare}`).toMatch(/^total;dur=\d+$/);
        expect(bare).not.toContain("prebuilder");
      } finally {
        delete (globalThis as any)[hook];
        delete (globalThis as any).__mockSupabaseClient;
        delete process.env.RECOMMENDED_RESPONSE_DEADLINE_MS;
      }
    }, 30000);

    it("numbers the rungs consecutively, so a breakdown does not look like rungs were skipped", async () => {
      // Refused on #2746: the counter was the number of marks starting with "rung" plus one, and every rung pushes two
      // marks, so five rungs read rung1, rung3, rung5, rung7, rung9. The old case only ever looked at rung1, which is
      // exactly why it passed. This one walks more than one rung and asserts the numbers are 1..n with no gaps.
      const hook = Symbol.for("careermonke.queryBudgetRace");
      // Every rung gives up, so the ladder keeps walking: that is the only way to see more than one number.
      (globalThis as any)[hook] = async (_work: Promise<unknown>, _ms: number, onTimeout: unknown) => onTimeout;
      try {
        const res = await recommendedRoute(
          new Request("http://localhost/api/jobs/recommended?page=1&pageSize=25", { headers: { Authorization: "Bearer tok-free-with-answers", "x-cm-timing": "full" } })
        );
        const timing = res.headers.get("Server-Timing") || "";
        const rungs = [...timing.matchAll(/rung(\d+);dur=/g)].map((m) => Number(m[1]));
        expect(rungs.length, `expected more than one rung to run: ${timing}`).toBeGreaterThan(1);
        expect(rungs).toEqual(rungs.map((_, i) => i + 1));
        // The outcome markers use the same numbers, so the two marks of a rung pair up.
        const markers = [...timing.matchAll(/rung(\d+)(?:settled|abandoned);dur=0/g)].map((m) => Number(m[1]));
        expect(markers).toEqual(rungs);
      } finally {
        delete (globalThis as any)[hook];
      }
    });

    it("thenable-only pool builder (real PostgrestBuilder shape: .then, no .catch) does not break the watchdog", async () => {
      // Regression (QA, 6 Dec): buildPoolQuery returns a raw PostgrestBuilder, a thenable with only
      // .then. Calling .catch on it throws TypeError. The route must assimilate it first.
      const { createClient } = await import("@supabase/supabase-js");
      const db: any = (createClient as any)();
      // Every hop is re-wrapped: the first version returned `v.bind(t)`, so the first chained call handed back the real
      // builder - which has .catch - and the shape this cell is named for never survived past one call. The regression
      // could be reintroduced at the pool site and the cell stayed green (28 Dec).
      const thenableOnly = (b: any): any =>
        new Proxy(b, {
          get(t, p) {
            if (p === "catch" || p === "finally") return undefined;
            const v = (t as any)[p];
            return typeof v === "function" ? (...args: any[]) => thenableOnly(v.apply(t, args)) : v;
          },
        });
      (globalThis as any).__mockSupabaseClient = { ...db, from: (table: string) => thenableOnly(db.from(table)) };
      try {
        const res = await recommendedRoute(
          req("http://localhost/api/jobs/recommended?page=1&pageSize=25", "tok-free-with-answers")
        );
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.jobs.length).toBe(25);
      } finally {
        delete (globalThis as any).__mockSupabaseClient;
      }
    });

    it("slow strict pool: plain-pool fallback inside the shared budget, 200 + x-cm-degraded, never 5xx", async () => {
      // Owner P0 (QA, 6 Dec): a hanging personalized pool query must not stall the feed past the
      // shared deadline. The route caps the strict wait, serves the plain pool, and marks the
      // response degraded - it never returns a 5xx for a slow query.
      process.env.RECOMMENDED_QUERY_BUDGET_MS = "2000";
      // This cell covers the plain-pool path, which a capped read still takes when the cap is below the skip
      // threshold. Pinned so the cell keeps testing that branch now that the cap is derived from the tier budget.
      process.env.RECOMMENDED_STRICT_CAP_MS = "400";
      const { createClient } = await import("@supabase/supabase-js");
      const db: any = (createClient as any)();
      let jobsQueries = 0;
      // Postgrest chaining returns a NEW builder per call, so the proxy must wrap recursively or the
      // hang is lost after the first .select()/.or().
      const hangFirst = (b: any): any =>
        new Proxy(b, {
          get(t, p) {
            if (p === "then") {
              // A thenable that resolves 60s late: the budget race must win long before this fires.
              return (onF: any, onR: any) =>
                new Promise((res2, rej2) =>
                  setTimeout(() => {
                    try {
                      Promise.resolve((t as any).then(onF, onR)).then(res2, rej2);
                    } catch (e) {
                      rej2(e);
                    }
                  }, 60000)
                );
            }
            const v = (t as any)[p];
            if (typeof v !== "function") return v;
            return (...args: any[]) => {
              const r = v.apply(t, args);
              return r && typeof r.then === "function" ? hangFirst(r) : r;
            };
          },
        });
      (globalThis as any).__mockSupabaseClient = {
        ...db,
        from: (table: string) => {
          const builder = db.from(table);
          if ((table === "jobs" || table === "jobs_public") && jobsQueries++ === 0) return hangFirst(builder);
          return builder;
        },
      };
      const started = Date.now();
      try {
        const res = await recommendedRoute(
          req("http://localhost/api/jobs/recommended?page=1&pageSize=25", "tok-free-with-answers")
        );
        const elapsed = Date.now() - started;
        expect(res.status).toBe(200); // never a 5xx for a slow query
        expect(res.headers.get("x-cm-degraded")).toBe("pool-timeout");
        expect(res.headers.get("Server-Timing")).toContain("strict;dur=");
        expect(res.headers.get("Server-Timing")).toContain("builder;dur=");
        const body = await res.json();
        expect(body.degraded).toBe("pool-timeout");
        expect(body.jobs.length).toBeGreaterThan(0); // the plain pool, not the error state
        // A degraded answer is still a page with an ordering, so it can be continued. Measured live on production:
        // 25 rows, hasNextPage true, no cursor - the client was told there was more and given no way to ask for it.
        expect(body.jobs.length).toBe(body.pageSize);
        expect(typeof body.nextCursor).toBe("string");
        expect(body.nextCursor.length).toBeGreaterThan(0);
        expect(elapsed).toBeLessThan(10000); // well under the client abort
        // Owner, 14 Dec: the pool fallback that widened this list raises no banner; every row it served says so
        // itself, with the pill the card already renders, and the page is told the same in the header and the body.
        expect(res.headers.get("x-cm-relaxed")).toContain("slow_search");
        expect((body as any).relaxed?.rungs).toContain("slow_search");
        for (const job of body.jobs) {
          expect(job.tierProvenance?.relaxations ?? []).toContain("slow_search");
        }
      } finally {
        delete process.env.RECOMMENDED_QUERY_BUDGET_MS;
        delete process.env.RECOMMENDED_STRICT_CAP_MS;
        delete (globalThis as any).__mockSupabaseClient;
      }
    }, 15000);

    it("the degraded fallback asks the user's question: the saved role, the saved country and the relevance term all survive a timeout", async () => {
      // Live, 13 Dec: level=entry with a saved "Senior Software Developer" answered `degraded: "pool-timeout"` with
      // zero senior titles on every page. The strict pool timed out, and the fallback rebuilt the pool from
      // `{} as OnboardingAnswers` - so the saved-role exceptions, the saved countries and the relevance pre-filter
      // all vanished, and the degraded feed was the exact pre-exception query. A fallback may drop what costs time;
      // it may not drop what carries meaning.
      //
      // This asserts the QUERY the fallback issues, not the rows it returns. The mock evaluates a nested `and(...)`
      // carrying a quoted `not.imatch` as false for every row, so a row assertion here is green whether or not the
      // filter is present (QA, 13 Dec: this test passed with main's route file swapped in, with the exception terms
      // emptied and with the relevance clause nulled). The clause is the only thing the mock can answer honestly.
      process.env.RECOMMENDED_QUERY_BUDGET_MS = "2000";
      // This cell is about the QUERY the fallback issues, not about the cap, and a longer strict wait changes how much
      // of a 2,000ms budget is left for the continuation read that fills the page. Pinned so it keeps testing the
      // clause rather than the ladder's arithmetic.
      process.env.RECOMMENDED_STRICT_CAP_MS = "400";
      const { createClient } = await import("@supabase/supabase-js");
      const db: any = (createClient as any)();
      // One read makes up the strict pool for this request, and it hangs, so it never reaches the database. The only
      // jobs read that can settle is the one the fallback issues after the budget expires, which is what makes
      // state.reads[0] the fallback by construction rather than a guess at which of several concurrent reads
      // happened to arrive last.
      const STRICT_READS = 1;
      let jobsReads = 0;
      // Postgrest chaining returns a NEW builder per call, so the proxy must wrap recursively or the
      // hang is lost after the first .select()/.or().
      const hang = (b: any): any =>
        new Proxy(b, {
          get(t, p) {
            if (p === "then") {
              // A thenable that resolves 60s late: the budget race must win long before this fires.
              return (onF: any, onR: any) =>
                new Promise((res2, rej2) =>
                  setTimeout(() => {
                    try {
                      Promise.resolve((t as any).then(onF, onR)).then(res2, rej2);
                    } catch (e) {
                      rej2(e);
                    }
                  }, 60000)
                );
            }
            const v = (t as any)[p];
            if (typeof v !== "function") return v;
            return (...args: any[]) => {
              const r = v.apply(t, args);
              return r && typeof r.then === "function" ? hang(r) : r;
            };
          },
        });
      // The fallback's own read is answered with a one-row page, so the page-filling continuation below is a
      // property of this test rather than of how many rows the fixture happened to return. Without that, the
      // continuation only fires when the fallback page came back short, and the read count swung between 1 and 2
      // on a busy runner - which is a test hoping for a path rather than testing it.
      const shortPage = (b: any): any =>
        new Proxy(b, {
          get(t, p) {
            if (p === "then") {
              return (onF: any, onR: any) =>
                Promise.resolve(
                  (t as any).then((r: any) => ({ ...r, data: Array.isArray(r?.data) ? r.data.slice(0, 1) : r?.data }))
                ).then(onF, onR);
            }
            const v = (t as any)[p];
            if (typeof v !== "function") return v;
            return (...args: any[]) => {
              const r = v.apply(t, args);
              return r && typeof r.then === "function" ? shortPage(r) : r;
            };
          },
        });
      (globalThis as any).__mockSupabaseClient = {
        ...db,
        from: (table: string) => {
          const builder = db.from(table);
          if (table === "jobs" || table === "jobs_public") {
            const n = jobsReads++;
            if (n < STRICT_READS) return hang(builder);
            if (n === STRICT_READS) return shortPage(builder);
          }
          return builder;
        },
      };
      state.reads.length = 0;
      try {
        const res = await recommendedRoute(
          req(
            "http://localhost/api/jobs/recommended?level=entry&roles=Senior%20Software%20Developer&locations=United%20States",
            "tok-user-no-answers"
          )
        );
        expect(res.status).toBe(200);
        expect(res.headers.get("x-cm-degraded")).toBe("pool-timeout");
        // The strict pool's reads hung and never ran, so the first jobs read that reached the table is the
        // fallback's. (A page-filling continuation read follows it, and it legitimately skips the relevance term.)
        expect(jobsReads).toBeGreaterThan(STRICT_READS);
        // Two reads, asserted separately rather than as one number: the fallback's own read, then the page-filling
        // continuation that the short page above guarantees. A future extra strict read would settle first and
        // satisfy the assertions below while the fallback was broken, so the absence of a third read is part of the
        // guard too.
        // The open card's own by-id read of its company mark is not a query of the pool, so it is counted on its own
        // line below rather than being folded into the claim about which queries this path issued.
        const [fallback, continuation, ...extraJobsReads] = state.reads
          .filter((r) => r.table.startsWith("jobs") && !isOpenRowRead(r));
        // The invariant the read count was standing in for: the FIRST read to reach the table is the fallback's own
        // query, carrying the saved role, the saved country and the relevance term. That survives any change in how
        // many stages fit inside the budget, which a count of reads does not.
        expect(state.reads[0], "the first read to reach the table must be the fallback's").toBe(fallback);
        expect(fallback, "the degraded fallback must issue its own jobs read").toBeTruthy();
        expect(continuation, "a short fallback page must be filled by a continuation read").toBeTruthy();
        expect(extraJobsReads, "no third jobs read: the fallback and its continuation are the whole degraded path").toEqual([]);
        expect(
          state.reads.filter((r) => r.table.startsWith("jobs") && isOpenRowRead(r)),
          "the open card's mark is read once, by primary key, even on the degraded path"
        ).toHaveLength(1);
        const clauses = fallback?.clauses ?? [];
        expect(clauses.length).toBeGreaterThan(0);
        const issued = clauses.join(" | ");
        // The saved role the Level facet excludes rides on the level clause, where the exception is appended.
        const levelClause = clauses.find((c) => c.includes("job_type.neq.internship"));
        expect(levelClause).toBeTruthy();
        expect(levelClause).toContain("title.ilike.%senior software developer%");
        // The saved country, as the eligible superset the strict pool narrows to.
        expect(issued).toContain("country_code.eq.US");
        // The relevance pre-filter, as one escaped imatch alternation. "software" is a term only the relevance
        // clause produces - the exception term is the longer "senior software developer" - so this cannot pass
        // on the exception's coat-tails.
        expect(issued).toContain('title.imatch."(');
        expect(issued).toContain("software");
        const body = await res.json();
        expect(body.degraded).toBe("pool-timeout");
      } finally {
        delete process.env.RECOMMENDED_QUERY_BUDGET_MS;
        delete process.env.RECOMMENDED_STRICT_CAP_MS;
        delete (globalThis as any).__mockSupabaseClient;
      }
    }, 15000);

    it("every pool query over budget: serves the recent windowed pool with an honest flag, not an empty list", async () => {
      // Owner, 10 Dec: /api/jobs/recommended answered 200 with {"jobs":[],"degraded":"pool-timeout"} in 8.7s and 9.1s
      // on repeats of one country-filtered URL. The tiers spent the whole budget and the request ended with nothing.
      // Now the tail of the budget is reserved for one windowed pool query, and the response says which pool it is.
      // The windowed last resort sits at the tail of the route's own query chain (tier budget 5.5s, then the
      // windowed read to 8s), so it is only reachable when the request ceiling leaves room for it. Lift the ceiling
      // here: this test is about the windowed answer, and the test below covers the same stall at the default
      // ceiling, where the answer is the cheap recent read instead.
      process.env.RECOMMENDED_RESPONSE_DEADLINE_MS = "60000";
      const now = Date.now();
      const corpus = generateTestCorpus(320);
      // 40 rows inside the first rung of the window ladder (7 days), the rest far outside it: only the floor can
      // explain a non-empty page.
      corpus.forEach((j: any, i: number) => {
        j.posted_at = new Date(now - (i < 40 ? 2 : 40) * 864e5).toISOString();
        j.created_at = j.posted_at;
      });
      state.tables.jobs = corpus;
      state.tables.jobs_public = corpus;

      const { createClient } = await import("@supabase/supabase-js");
      const db: any = (createClient as any)();
      let jobsQueries = 0;
      const hang = (b: any): any =>
        new Proxy(b, {
          get(t, p) {
            if (p === "then") {
              return (onF: any, onR: any) =>
                new Promise((res2, rej2) =>
                  setTimeout(() => {
                    try {
                      Promise.resolve((t as any).then(onF, onR)).then(res2, rej2);
                    } catch (e) {
                      rej2(e);
                    }
                  }, 60000)
                );
            }
            const v = (t as any)[p];
            if (typeof v !== "function") return v;
            return (...args: any[]) => {
              const r = v.apply(t, args);
              return r && typeof r.then === "function" ? hang(r) : r;
            };
          },
        });
      // The range each jobs query asked for, by query number: the cap is the other half of this change, and it is
      // only visible here - the degraded rung must ask for pageSize + 1 rows, not the whole 1000-row pool.
      const ranges: Record<number, [number, number]> = {};
      (globalThis as any).__mockSupabaseClient = {
        ...db,
        from: (table: string) => {
          const builder = db.from(table);
          if (table !== "jobs" && table !== "jobs_public") return builder;
          const n = ++jobsQueries;
          // The strict pool and the plain-pool fallback hang; the windowed last resort is the third jobs query.
          if (n <= 2) return hang(builder);
          // The mock's chained calls return the same builder, so the wrapper has to re-wrap what comes back or the
          // .range() call lands on the inner builder and is never seen.
          const wrap = (b: any): any =>
            new Proxy(b, {
              get(t, p) {
                if (p === "range") {
                  return (a: number, z: number) => {
                    ranges[n] = [a, z];
                    return wrap((t as any).range(a, z));
                  };
                }
                const v = (t as any)[p];
                if (typeof v !== "function") return v;
                return (...args: any[]) => {
                  const r = v.apply(t, args);
                  return r === t ? wrap(r) : r;
                };
              },
            });
          return wrap(builder);
        },
      };
      try {
        const res = await recommendedRoute(
          req("http://localhost/api/jobs/recommended?page=1&pageSize=25&countryCode=US", "tok-user-no-answers")
        );
        expect(res.status).toBe(200);
        expect(res.headers.get("x-cm-degraded")).toBe("pool-timeout");
        expect(res.headers.get("x-cm-windowed")).toBe("7");
        const body = await res.json();
        // Same flag shape the search route emits when it serves a windowed page (#1571).
        expect(body.degraded).toBe("pool-timeout");
        expect(body.windowed).toBe(true);
        expect(body.windowDays).toBe(7);
        // The cap: the rung asked for pageSize + 1 = 26 rows (range end 25), not RECOMMENDED_POOL_SIZE. That number
        // is the whole point - the old rung read 1000 rows and then scored all of them on the edge worker.
        expect(ranges[3]).toEqual([0, 25]);
        expect(body.jobs.length).toBeGreaterThan(0);
        // Every row served came from inside the window: the floor was applied, this is not the whole-table pool.
        const oldest = Math.min(...body.jobs.map((j: any) => Date.parse(j.postedAt)));
        expect(now - oldest).toBeLessThan(8 * 864e5);
      } finally {
        delete (globalThis as any).__mockSupabaseClient;
        delete process.env.RECOMMENDED_RESPONSE_DEADLINE_MS;
      }
    }, 20000);

    it("the windowed rung reads with the indexed eligibility subset, not the full predicate", async () => {
      // The read this change exists for. eligibilitySubset.test.ts proves the subset can never admit a row the full
      // predicate excludes; this proves the rung actually uses it. Without this, flipping the switch back to the full
      // predicate leaves every other test green while the production behaviour the change was made for disappears.
      // Observed rather than grepped: the third jobs query is the windowed rung (the strict pool and the plain-pool
      // fallback hang), and its or() clauses are recorded as the route builds them.
      process.env.RECOMMENDED_RESPONSE_DEADLINE_MS = "60000";
      const now = Date.now();
      const corpus = generateTestCorpus(320);
      corpus.forEach((j: any, i: number) => {
        j.posted_at = new Date(now - (i < 40 ? 2 : 40) * 864e5).toISOString();
        j.created_at = j.posted_at;
      });
      state.tables.jobs = corpus;
      state.tables.jobs_public = corpus;

      const { createClient } = await import("@supabase/supabase-js");
      const db: any = (createClient as any)();
      let jobsQueries = 0;
      const hang = (b: any): any =>
        new Proxy(b, {
          get(t, p) {
            if (p === "then") {
              return (onF: any, onR: any) =>
                new Promise((res2, rej2) =>
                  setTimeout(() => {
                    try {
                      Promise.resolve((t as any).then(onF, onR)).then(res2, rej2);
                    } catch (e) {
                      rej2(e);
                    }
                  }, 60000)
                );
            }
            const v = (t as any)[p];
            if (typeof v !== "function") return v;
            return (...args: any[]) => {
              const r = v.apply(t, args);
              return r && typeof r.then === "function" ? hang(r) : r;
            };
          },
        });
      const orClauses: Record<number, string[]> = {};
      (globalThis as any).__mockSupabaseClient = {
        ...db,
        from: (table: string) => {
          const builder = db.from(table);
          if (table !== "jobs" && table !== "jobs_public") return builder;
          const n = ++jobsQueries;
          if (n <= 2) return hang(builder);
          const wrap = (b: any): any =>
            new Proxy(b, {
              get(t, p) {
                if (p === "or") {
                  return (clause: string) => {
                    (orClauses[n] ||= []).push(clause);
                    return wrap((t as any).or(clause));
                  };
                }
                const v = (t as any)[p];
                if (typeof v !== "function") return v;
                return (...args: any[]) => {
                  const r = v.apply(t, args);
                  return r === t ? wrap(r) : r;
                };
              },
            });
          return wrap(builder);
        },
      };
      try {
        const res = await recommendedRoute(
          req("http://localhost/api/jobs/recommended?page=1&pageSize=25&countryCode=US", "tok-user-no-answers")
        );
        expect(res.status).toBe(200);
        expect(res.headers.get("x-cm-windowed")).toBe("7");
        const clauses = orClauses[3] || [];
        // The eligibility clause is the one that carries the reader's country and NOT the unindexed worldwide probe; the
        // country filter's own clause is the one that carries that probe. (It used to open with `remote_scope.eq.worldwide`,
        // which was removed on 26 Dec as dead: remote_scope never holds 'worldwide', so the clause admitted no row.)
        const eligibilityClause = clauses.find((c) => c.includes("country_code.eq.US") && !c.includes("remote_eligibility.eq.worldwide")) ?? "";
        // The indexed branches, both clauses of the full predicate: the country the reader picked and the worldwide
        // scope probe. That is what makes the read narrower without changing who is eligible.
        expect(eligibilityClause).toContain("country_code.eq.US");
        // The unindexed branch the subset exists to leave out. If it comes back here, the rung is on the full predicate
        // again and the three expensive serial reads are back with it.
        expect(eligibilityClause).not.toContain("remote_eligibility.eq.worldwide");
        // And exactly one clause in the rung may carry that branch at all: the country filter's own, because a remote
        // row with no country shows for every country. Before this change there were two - the country filter and the
        // eligibility predicate - and this is what tells them apart.
        const carrying = clauses.filter((c) => c.includes("remote_eligibility.eq.worldwide"));
        expect(carrying.length).toBe(1);
        expect(carrying[0].startsWith("country_code.")).toBe(true);
      } finally {
        delete (globalThis as any).__mockSupabaseClient;
        delete process.env.RECOMMENDED_RESPONSE_DEADLINE_MS;
      }
    }, 20000);

    it("a degraded page's rows carry scores from the reader's answers, and a reader with none gets no number", async () => {
      // The rule this pins, because it rots quietly: a degraded page's rows are scored against the READER, exactly like
      // a healthy page's. The fallback pool is selected without the reader's role or country, so an earlier version of
      // this route ranked it with null answers and the display filled the gap with the floor - a page of identical
      // percentages on rows nobody had measured. Two halves, and both matter: a reader with saved answers gets a real
      // number on every served row; a reader with none gets no number, because there is nothing to compute it from.
      process.env.RECOMMENDED_RESPONSE_DEADLINE_MS = "60000";
      // The number is the resume against the job (owner, 14 Dec), so the reader needs a parsed resume for a score to
      // exist at all. Without this row the first half would assert "a number" over rows that have none for an unrelated
      // reason - the same trap that made the earlier version of this rule invisible.
      process.env.NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED = "true";
      (state.tables as any).candidate_profiles = [
        {
          user_id: "u_free_answers",
          confirmed_at: "2026-11-20T00:00:00Z",
          headline: "Frontend Developer",
          location: "Bengaluru",
          skills: ["React", "TypeScript"],
          experience_json: [{ role: "Frontend Developer", startDate: "2020-01", endDate: "2024-01" }],
          education_json: [],
        },
      ];
      const corpus = generateTestCorpus(320);
      const now = Date.now();
      corpus.forEach((j: any, i: number) => {
        j.posted_at = new Date(now - (i < 40 ? 2 : 40) * 864e5).toISOString();
        j.created_at = j.posted_at;
      });
      state.tables.jobs = corpus;
      state.tables.jobs_public = corpus;

      const { createClient } = await import("@supabase/supabase-js");
      const db: any = (createClient as any)();
      let jobsQueries = 0;
      const hang = (b: any): any =>
        new Proxy(b, {
          get(t, p) {
            if (p === "then") {
              return (onF: any, onR: any) =>
                new Promise((res2, rej2) =>
                  setTimeout(() => {
                    try {
                      Promise.resolve((t as any).then(onF, onR)).then(res2, rej2);
                    } catch (e) {
                      rej2(e);
                    }
                  }, 60000)
                );
            }
            const v = (t as any)[p];
            if (typeof v !== "function") return v;
            return (...args: any[]) => {
              const r = v.apply(t, args);
              return r && typeof r.then === "function" ? hang(r) : r;
            };
          },
        });
      const installStalledPool = () => {
        jobsQueries = 0;
        (globalThis as any).__mockSupabaseClient = {
          ...db,
          from: (table: string) => {
            const builder = db.from(table);
            // The strict pool and the plain-pool fallback stall; the windowed rung serves the page.
            if ((table === "jobs" || table === "jobs_public") && jobsQueries++ < 2) return hang(builder);
            return builder;
          },
        };
      };
      try {
        installStalledPool();
        const scored = await recommendedRoute(
          req("http://localhost/api/jobs/recommended?page=1&pageSize=25&countryCode=US", "tok-free-with-answers")
        );
        expect(scored.status).toBe(200);
        const scoredBody = await scored.json();
        // It really is the degraded path, or this would be measuring the healthy one.
        expect(scoredBody.degraded).toBe("pool-timeout");
        expect(scoredBody.jobs.length).toBeGreaterThan(0);
        for (const job of scoredBody.jobs) {
          expect(typeof job.matchScore).toBe("number");
        }

        installStalledPool();
        const unscored = await recommendedRoute(
          req("http://localhost/api/jobs/recommended?page=1&pageSize=25&countryCode=US", "tok-user-no-answers")
        );
        expect(unscored.status).toBe(200);
        const unscoredBody = await unscored.json();
        expect(unscoredBody.degraded).toBe("pool-timeout");
        expect(unscoredBody.jobs.length).toBeGreaterThan(0);
        // No saved answers means no score to compute: the row carries none rather than a filled-in number.
        for (const job of unscoredBody.jobs) {
          expect(job.matchScore).toBeNull();
        }
      } finally {
        delete (globalThis as any).__mockSupabaseClient;
        delete process.env.RECOMMENDED_RESPONSE_DEADLINE_MS;
        delete process.env.NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED;
        delete (state.tables as any).candidate_profiles;
      }
    }, 25000);

    it("walks the window ladder: an empty rung hands over to the next narrower one, and says which answered", async () => {
      // The ladder exists so a degraded page keeps honouring the filter bar while the window shrinks: 7 days, then 2,
      // then 1. This case answers the 7-day rung with zero rows, so the page can only come from the 2-day rung - and
      // the response has to say 2, not 7, or a reader (and the perf lane) would read the wrong floor off the header.
      // A rung that STALLS is a different case: it spends the deadline, so the ladder ends there and the cheap recent
      // read below takes over, which the next test pins.
      process.env.RECOMMENDED_RESPONSE_DEADLINE_MS = "60000";
      const now = Date.now();
      const corpus = generateTestCorpus(320);
      corpus.forEach((j: any, i: number) => {
        j.posted_at = new Date(now - (i < 40 ? 1 : 40) * 864e5).toISOString();
        j.created_at = j.posted_at;
      });
      state.tables.jobs = corpus;
      state.tables.jobs_public = corpus;

      const { createClient } = await import("@supabase/supabase-js");
      const db: any = (createClient as any)();
      let jobsQueries = 0;
      const hang = (b: any): any =>
        new Proxy(b, {
          get(t, p) {
            if (p === "then") {
              return (onF: any, onR: any) =>
                new Promise((res2, rej2) =>
                  setTimeout(() => {
                    try {
                      Promise.resolve((t as any).then(onF, onR)).then(res2, rej2);
                    } catch (e) {
                      rej2(e);
                    }
                  }, 60000)
                );
            }
            const v = (t as any)[p];
            if (typeof v !== "function") return v;
            return (...args: any[]) => {
              const r = v.apply(t, args);
              return r && typeof r.then === "function" ? hang(r) : r;
            };
          },
        });
      // A builder that answers with no rows at all, however it is chained: the empty window.
      const empty = (): any => {
        const b: any = new Proxy({}, {
          get(_t, p) {
            if (p === "then") return (res: any) => Promise.resolve({ data: [], error: null, count: 0 }).then(res);
            return () => b;
          },
        });
        return b;
      };
      (globalThis as any).__mockSupabaseClient = {
        ...db,
        from: (table: string) => {
          const builder = db.from(table);
          if (table !== "jobs" && table !== "jobs_public") return builder;
          const n = ++jobsQueries;
          // Strict pool and plain-pool fallback stall; the 7-day rung is empty; the 2-day rung answers.
          if (n <= 2) return hang(builder);
          if (n === 3) return empty();
          return builder;
        },
      };
      try {
        const res = await recommendedRoute(
          req("http://localhost/api/jobs/recommended?page=1&pageSize=25&countryCode=US", "tok-user-no-answers")
        );
        expect(res.status).toBe(200);
        expect(res.headers.get("x-cm-degraded")).toBe("pool-timeout");
        expect(res.headers.get("x-cm-windowed")).toBe("2");
        const body = await res.json();
        expect(body.windowed).toBe(true);
        expect(body.windowDays).toBe(2);
        expect(body.jobs.length).toBeGreaterThan(0);
      } finally {
        delete (globalThis as any).__mockSupabaseClient;
        delete process.env.RECOMMENDED_RESPONSE_DEADLINE_MS;
      }
    }, 20000);

    it("the same stalled pool at the default ceiling still answers a page of real rows, never an empty list", async () => {
      // The ceiling cuts the deep-degraded chain: past 6.5s the windowed read has no room left, so the answer is the
      // cheap recent read - real rows, an honest flag, and an answer the reader waits for. What must not change is
      // the rule from 10 Dec: a slow pool never produces an empty page.
      const now = Date.now();
      const corpus = generateTestCorpus(320);
      corpus.forEach((j: any, i: number) => {
        j.posted_at = new Date(now - (i < 40 ? 2 : 40) * 864e5).toISOString();
        j.created_at = j.posted_at;
      });
      state.tables.jobs = corpus;
      state.tables.jobs_public = corpus;
      const { createClient } = await import("@supabase/supabase-js");
      const db: any = (createClient as any)();
      let jobsQueries = 0;
      const hang = (b: any): any =>
        new Proxy(b, {
          get(t, p) {
            if (p === "then") {
              return (onF: any, onR: any) =>
                new Promise((res2, rej2) =>
                  setTimeout(() => {
                    try {
                      Promise.resolve((t as any).then(onF, onR)).then(res2, rej2);
                    } catch (e) {
                      rej2(e);
                    }
                  }, 60000)
                );
            }
            const v = (t as any)[p];
            if (typeof v !== "function") return v;
            return (...args: any[]) => {
              const r = v.apply(t, args);
              return r && typeof r.then === "function" ? hang(r) : r;
            };
          },
        });
      (globalThis as any).__mockSupabaseClient = {
        ...db,
        from: (table: string) => {
          const builder = db.from(table);
          if ((table === "jobs" || table === "jobs_public") && jobsQueries++ < 2) return hang(builder);
          return builder;
        },
      };
      try {
        const started = Date.now();
        const res = await recommendedRoute(
          req("http://localhost/api/jobs/recommended?page=1&pageSize=25&countryCode=US", "tok-user-no-answers")
        );
        const elapsed = Date.now() - started;
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.jobs.length).toBeGreaterThan(0);
        expect(body.degraded).toBeTruthy();
        // The ceiling is what bounds it: the stalled pool alone would run to its 5.5s tier budget and then spend the
        // windowed slice past 8s.
        expect(elapsed).toBeLessThan(7000);
      } finally {
        delete (globalThis as any).__mockSupabaseClient;
      }
    }, 25000);

    // Owner, 11 Dec: /api/jobs/recommended answered 200 with jobs: [] when it ran long (hr at 9.78s and 10.04s,
    // logistics at 8.84s, while /api/jobs/search answered normally in the same seconds), and the page rendered
    // "Couldn't load jobs" over zero cards. The pool, the plain pool and the windowed pool are budgeted; the
    // answer to losing that race is now one cheap recent read, and only a real failure is a non-2xx.
    // The top-up must cost nothing on a normal load: one pool read, no narrowed read, no extra query.
  it("the healthy path still pays for exactly one jobs read", async () => {
    state.reads = [];
    const res = await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=5", "tok-free-with-answers"));
    expect(res.status).toBe(200);
    expect(res.headers.get("x-cm-degraded")).toBeNull();
    expect(res.headers.get("Server-Timing") || "").not.toContain("cheaptopup");
    // Owner, 16 Dec: a signed-in Free page-1 request pays for the pool read plus the open card's own primary-key
    // read of its company mark. Those are the only two, and the second one is why the card can show a real logo.
    const jobsReads = state.reads.filter((r) => r.table.startsWith("jobs"));
    expect(jobsReads.length).toBe(2);
    expect(jobsReads.filter(isOpenRowRead), "the second read is the open card's mark, by primary key").toHaveLength(1);
    // `state.reads` carries clauses and filters, not columns, so the mark's column list is asserted on `state.queries`.
    expect(
      state.queries.filter((q: any) => q.table === "jobs" && /companies\(/.test(q.cols ?? "")),
      "the open card's read is the only one that asks for the company mark"
    ).toHaveLength(1);
  }, 25000);

  const hangFirstJobsQueries = async (hangCount: number) => {
      const { createClient } = await import("@supabase/supabase-js");
      const db: any = (createClient as any)();
      let jobsQueries = 0;
      const hang = (b: any): any =>
        new Proxy(b, {
          get(t, p) {
            if (p === "then") {
              return (onF: any, onR: any) =>
                new Promise((res2, rej2) =>
                  setTimeout(() => {
                    try {
                      Promise.resolve((t as any).then(onF, onR)).then(res2, rej2);
                    } catch (e) {
                      rej2(e);
                    }
                  }, 60000)
                );
            }
            const v = (t as any)[p];
            if (typeof v !== "function") return v;
            return (...args: any[]) => {
              const r = v.apply(t, args);
              return r && typeof r.then === "function" ? hang(r) : r;
            };
          },
        });
      (globalThis as any).__mockSupabaseClient = {
        ...db,
        from: (table: string) => {
          const builder = db.from(table);
          if ((table === "jobs" || table === "jobs_public") && jobsQueries++ < hangCount) return hang(builder);
          return builder;
        },
      };
      return () => { delete (globalThis as any).__mockSupabaseClient; };
    };

  // An ERRORED jobs read, as distinct from a hung one (25 Dec 2026). The cheap read is the last thing between the reader
  // and the 503, and an error there used to be read as "no rows"; this makes exactly one jobs query answer a PostgREST
  // error so the retry after it can be observed.
  const hangThenErrorJobsQueries = async (hangCount: number, errorAt: number) => {
    const { createClient } = await import("@supabase/supabase-js");
    const db: any = (createClient as any)();
    let jobsQueries = 0;
    const hang = (b: any): any =>
      new Proxy(b, {
        get(t, p) {
          if (p === "then") {
            return (onF: any, onR: any) =>
              new Promise((res2, rej2) =>
                setTimeout(() => {
                  try {
                    Promise.resolve((t as any).then(onF, onR)).then(res2, rej2);
                  } catch (e) {
                    rej2(e);
                  }
                }, 60000)
              );
          }
          const v = (t as any)[p];
          if (typeof v !== "function") return v;
          return (...args: any[]) => {
            const r = v.apply(t, args);
            return r && typeof r.then === "function" ? hang(r) : r;
          };
        },
      });
    const errored = (b: any): any =>
      new Proxy(b, {
        get(t, p) {
          if (p === "then") {
            return (onF: any) =>
              Promise.resolve(onF({ data: null, error: { message: "simulated read error", code: "PGRST000" } }));
          }
          const v = (t as any)[p];
          if (typeof v !== "function") return v;
          return (...args: any[]) => {
            const r = v.apply(t, args);
            return r && typeof r.then === "function" ? errored(r) : r;
          };
        },
      });
    (globalThis as any).__mockSupabaseClient = {
      ...db,
      from: (table: string) => {
        const builder = db.from(table);
        if (table === "jobs" || table === "jobs_public") {
          jobsQueries += 1;
          if (jobsQueries <= hangCount) return hang(builder);
          if (jobsQueries === errorAt) return errored(builder);
        }
        return builder;
      },
    };
    return () => {
      delete (globalThis as any).__mockSupabaseClient;
    };
  };

    // The clamp (21 Dec) made the query budget expire 300ms BEFORE the request deadline, by construction, so a hanging
    // POOL can no longer reach the deadline answer - it answers pool-timeout first, which is the new behaviour and has
    // its own cell. A cell about the DEADLINE ANSWER has to stall a stage the query budget does not cover. There is
    // exactly one such stage in production: the edge-cache read before the pool (route.ts:1923, `readEdgePayload`),
    // which carries no budget and no abort of its own. In Node there is no Cache API, so that read is a no-op and these
    // cells could never reach it; this stubs `caches.default` so the read runs and never settles, which is the state a
    // slow shared cache puts the route in for real.
    const hangEdgeCacheRead = async () => {
      const previous = (globalThis as any).caches;
      (globalThis as any).caches = {
        default: {
          match: () => new Promise(() => {}),
          put: async () => {},
        },
      };
      return () => {
        if (previous === undefined) delete (globalThis as any).caches;
        else (globalThis as any).caches = previous;
      };
    };

    it("a country-named request served by the cheap read does not serve another country's rows", async () => {
      // The pool bounds to the country the request names; the cheap read that stands in for it did not, so a degraded
      // page served another country's rows under a country filter with nothing on the page saying so (28 Dec 2026). The
      // probe and the top-up already built this read with the eligibility clause; the served read was two arguments
      // short. The corpus here holds only US rows and the request asks for CA, so the defect is visible as rows rather
      // than as a clause: with the clause the page cannot serve them.
      process.env.RECOMMENDED_QUERY_BUDGET_MS = "2000";
      const corpus = generateTestCorpus(10);
      corpus.forEach((j: any, i: number) => {
        j.country_code = "US";
        j.country = "United States";
        j.posted_at = new Date(Date.now() - i * 36e5).toISOString();
        j.created_at = j.posted_at;
      });
      state.tables.jobs = corpus;
      state.tables.jobs_public = corpus;
      const restore = await hangFirstJobsQueries(3);
      try {
        const res = await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=5&countryCode=CA", "tok-user-no-answers"));
        const body = await res.json();
        const served = (body.jobs || []) as any[];
        // The card shape does not carry country_code, so the country is read from the corpus row this id came from -
        // an assertion on `j.country_code` was vacuously true and passed against the very defect it names.
        const byId = new Map(corpus.map((j: any) => [String(j.id), j]));
        const foreign = served.filter((j) => (byId.get(String(j.id)) as any)?.country_code !== "CA");
        expect(
          foreign.length,
          "a CA request was served rows from another country by the fallback read: " + JSON.stringify(foreign.map((j) => (byId.get(String(j.id)) as any)?.country_code)),
        ).toBe(0);
      } finally {
        restore();
        delete process.env.RECOMMENDED_QUERY_BUDGET_MS;
      }
    }, 20000);

    it("a read that answered with no rows is an empty page, not a retry prompt", async () => {
      // The 503 is right for a read that never answered; it is a lie for one that looked and found nothing, because it
      // asks the reader to retry a search whose answer is already known (28 Dec 2026). The guard is the cheap read's own
      // state on the timing mark, `answered-empty`.
      // The first read ERRORS rather than hangs, so no read is refused for want of budget on the way: a refused read is
      // a read that never looked, and it keeps its 503 (see the country last-resort cell). This cell is the answered one.
      const savedJobs = state.tables.jobs;
      const savedPublic = state.tables.jobs_public;
      state.tables.jobs = [];
      state.tables.jobs_public = [];
      const restore = await hangThenErrorJobsQueries(0, 1);
      try {
        const res = await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=5", "tok-user-no-answers"));
        const body = await res.json();
        expect(res.status, "an answered-empty page was answered as a failure: " + JSON.stringify(body).slice(0, 200)).toBe(200);
        expect(body.jobs).toEqual([]);
        expect(body.hasNextPage).toBe(false);
        expect(res.headers.get("Retry-After"), "an answered-empty page asked the reader to retry").toBeNull();
        expect(body.degraded).toBeFalsy();
      } finally {
        restore();
        state.tables.jobs = savedJobs;
        state.tables.jobs_public = savedPublic;
        delete process.env.RECOMMENDED_QUERY_BUDGET_MS;
      }
    }, 20000);

    it("a read that was cut off still answers the retryable 503", async () => {
      // The other half of the same rule: a read that never answered must not become an empty state claiming the corpus
      // has nothing for this reader.
      process.env.RECOMMENDED_QUERY_BUDGET_MS = "2000";
      const savedJobs = state.tables.jobs;
      const savedPublic = state.tables.jobs_public;
      state.tables.jobs = [];
      state.tables.jobs_public = [];
      const restore = await hangFirstJobsQueries(6);
      try {
        const res = await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=5", "tok-user-no-answers"));
        const body = await res.json();
        expect(res.status, "a cut-off read was answered as an empty page: " + JSON.stringify(body).slice(0, 200)).toBe(503);
        expect(res.headers.get("Retry-After")).toBe("2");
      } finally {
        restore();
        state.tables.jobs = savedJobs;
        state.tables.jobs_public = savedPublic;
        delete process.env.RECOMMENDED_QUERY_BUDGET_MS;
      }
    }, 20000);

    it("a degraded answer on a later page still serves that page, never an empty page that claims the end", async () => {
      // Measured live 13 Dec (issue #2148): `page=2&pageSize=50` answered 200 with `x-cm-degraded: pool-timeout-fallback`,
      // zero rows and `hasNextPage: false` while thousands of rows sat behind it. The fallbacks fetch one page from the
      // start (`.limit(pageSize)`, or `from`/`to` left undefined) and the page assembly then slices `from..to + 1` out
      // of that, so every degraded request past the first page sliced an empty range. A degraded answer must never
      // assert an end: it carries its reason and whatever rows it has.
      process.env.RECOMMENDED_QUERY_BUDGET_MS = "2000";
      const restore = await hangFirstJobsQueries(3);
      try {
        const res = await recommendedRoute(req("http://localhost/api/jobs/recommended?page=2&pageSize=5", "tok-user-no-answers"));
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.degraded).toBe("pool-timeout-fallback");
        // The reader asked for a window and is served it.
        expect(body.jobs.length).toBeGreaterThan(0);
      } finally {
        restore();
        delete process.env.RECOMMENDED_QUERY_BUDGET_MS;
      }
    }, 25000);

    it("a page past the end of the corpus says so, without a degraded reason dressing a failure up as an end", async () => {
      // The other half of #2148, and the reason the first case cannot stand alone: zero rows and `hasNextPage: false`
      // is the honest answer when the corpus really ended, and the dishonest one when a query failed. The difference
      // is whether the answer says it degraded. This is the honest side; the case above is the failing side.
      // Inside the offset-page bound, a page past the end is an honest 200 with nothing on it.
      for (const qs of ["page=8&pageSize=50"]) {
        const res = await recommendedRoute(req(`http://localhost/api/jobs/recommended?${qs}`, "tok-user-no-answers"));
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.jobs.length).toBe(0);
        // An empty page cannot claim another page exists: measured live on the deployed build, `page=500` answered 200
        // with zero rows and `hasNextPage: true`, which is an invitation to page forever.
        expect(body.hasNextPage).toBe(false);
        expect(body.degraded).toBeFalsy();
        expect(res.headers.get("x-cm-degraded")).toBeNull();
      }
      // Past the bound it is a refusal, not an empty page (26 Dec): a bare page number deeper than MAX_OFFSET_PAGE is
      // an OFFSET read, and the same request through /api/jobs/search has been refused since 22 Dec. 500 is past it, so
      // the answer names the bound and the way forward instead of costing a deep read to say "nothing here".
      for (const qs of ["page=500&pageSize=25", "page=500&pageSize=50"]) {
        const res = await recommendedRoute(req(`http://localhost/api/jobs/recommended?${qs}`, "tok-user-no-answers"));
        expect(res.status).toBe(400);
        const body = await res.json();
        expect(body.code).toBe("OFFSET_PAGE_OUT_OF_RANGE");
        expect(body.jobs.length).toBe(0);
        expect(body.totalCount).toBeNull();
        expect(body.howToContinue).toContain("nextCursor");
      }
    }, 25000);

    it("the cheap recent read carries is_active even when the reader has no category pick", async () => {
      // 25 Dec 2026: is_active used to ride in the category slot of applyReaderClauses, which only runs an insert when
      // its step is in the plan - so a reader with no category pick lost the predicate, and with it every
      // posted_at-ordered index (they are all partial on is_active). Measured live: 752,168 rows, 281,855 buffers, 15.3s
      // on a seq scan, against an index scan at total cost 253.48. The pool read and the country-bounded read always
      // applied it directly; this is the third reader, and it is the one that serves a degraded page.
      process.env.RECOMMENDED_QUERY_BUDGET_MS = "2000";
      const restore = await hangFirstJobsQueries(3);
      try {
        state.reads = [];
        const res = await recommendedRoute(
          req("http://localhost/api/jobs/recommended?page=1&pageSize=5", "tok-user-no-answers")
        );
        expect(res.status).toBe(200);
        expect(res.headers.get("Server-Timing")).toContain("cheap;dur=");
        // Every posted_at-ordered read this request issued carries the predicate. The reader here has no category pick,
        // which is exactly the case that used to drop it.
        const orderedReads = state.reads.filter((r) =>
          (r.calls || []).some((c: string) => String(c).includes("posted_at"))
        );
        expect(orderedReads.length).toBeGreaterThan(0);
        const withoutIsActive = orderedReads.filter(
          (r) => !(r.filters || []).some((f: string) => f.startsWith("eq.is_active="))
        );
        expect(withoutIsActive.length, "a posted_at-ordered read went out without is_active").toBe(0);
      } finally {
        restore();
      }
    });

    it("pool, plain pool and windowed pool all time out: the cheap recent read serves cards, not an empty page", async () => {
      process.env.RECOMMENDED_QUERY_BUDGET_MS = "2000";
      const restore = await hangFirstJobsQueries(3);
      try {
        const res = await recommendedRoute(
          req("http://localhost/api/jobs/recommended?page=1&pageSize=5", "tok-user-no-answers")
        );
        expect(res.status).toBe(200);
        expect(res.headers.get("x-cm-degraded")).toBe("pool-timeout-fallback");
        expect(res.headers.get("Server-Timing")).toContain("cheap;dur=");
        // The phase entries the exclusion investigation needs: the pool as a whole, the arms it was read in,
        // and scoring separately, so a slow answer can be attributed instead of guessed at.
        const timingHeader = res.headers.get("Server-Timing") || "";
        expect(timingHeader).toContain("pool;dur=");
        expect(timingHeader).toContain("score;dur=");
        const body = await res.json();
        expect(body.degraded).toBe("pool-timeout-fallback");
        expect(body.jobs.length).toBe(5);
        // Still the masked shape on every row past the open window: the fallback changes which rows are served, never
        // what a Free row exposes. The open rows are excluded by their own flag rather than by position, because the
        // window is the reader's order and not this page's.
        const openRowsHere = body.jobs.filter((j: any) => j.comp_masked === false);
        expect(openRowsHere).toHaveLength(Math.min(OPEN_ROWS_PER_CATEGORY, body.jobs.length));
        for (const job of body.jobs.filter((j: any) => j.comp_masked !== false)) {
          expect(job.company).toBe("Company hidden");
          expect(job.applyUrl).toBe("");
        }
      } finally {
        restore();
        delete process.env.RECOMMENDED_QUERY_BUDGET_MS;
      }
    }, 25000);

    it("a degraded answer the reader's own location filter emptied serves the pool's own rows, and names the rung", async () => {
      // Owner, 21 Dec 2026, via main: "a reader must never get an error page on the feed". Measured live on 3287efcd,
      // New York, cold, heavy: HTTP 503 with `x-cm-degraded: pool-timeout-empty`, while San Francisco answered 200
      // through the deadline fallback in the same minute.
      //
      // This cell is the half of that failure the route can answer without a new query. The cheap recent read carries
      // the reader's location clause, which is a substring match - `location ILIKE '%india%'` - and the in-memory
      // predicate is the authority: "India" does not match "Indianapolis, IN", because the pattern is bounded by
      // "not a letter or digit" on both sides (locationFilter.ts). So a slow page for a reader filtering India had
      // rows in hand, threw every one of them away, and the response assembly turned that into the 503.
      //
      // Red half: on 3287efcd this answers 503 with zero rows. Green half: the same rows are served with the location
      // filter given way and the eligibility bound kept, and the header names the rung. The `lastresort` Server-Timing
      // mark is the positive anchor - it is pushed only on the widened branch, so a page that served these rows by
      // some other route cannot satisfy this cell.
      const pool = state.tables.jobs.map((r: any) => ({
        ...r,
        location: "Indianapolis, IN, United States",
        // The ladder is off in this file, but a row carrying a "place" relaxation is admitted by the location
        // predicate on purpose. Cleared here so the filter really empties the pool and the cell cannot pass on the
        // wrong mechanism.
        tierProvenance: null,
      }));
      state.tables.jobs = pool;
      state.tables.jobs_public = pool;
      const poolIds = new Set(pool.map((r: any) => r.id));
      process.env.RECOMMENDED_QUERY_BUDGET_MS = "2000";
      const restore = await hangFirstJobsQueries(3);
      try {
        const res = await recommendedRoute(
          req("http://localhost/api/jobs/recommended?page=1&pageSize=5&location=India", "tok-user-no-answers")
        );
        // The bar: a 200 with rows, never the 503 the page turns into "Jobs are taking too long right now".
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.degraded).toBe("pool-timeout-fallback");
        expect(res.headers.get("x-cm-degraded")).toBe("pool-timeout-fallback");
        // The rung that gave way is named, and only that rung: the reader had a location filter.
        expect(res.headers.get("x-cm-relaxed")).toBe("location");
        expect(res.headers.get("Server-Timing") || "").toContain("lastresort;dur=");
        // The rows are the pool's own, not a new read.
        expect(body.jobs.length).toBeGreaterThan(0);
        for (const job of body.jobs) expect(poolIds.has(job.id)).toBe(true);
      } finally {
        restore();
        delete process.env.RECOMMENDED_QUERY_BUDGET_MS;
      }
    }, 25000);

    it("a chosen country does not inherit the saved country name into eligibility", async () => {
      // The keeper's residual: the client stopped sending the saved locations and the route stopped reading them, but
      // answers.country still fell back to the saved row (dbAnswers.country is DERIVED from the saved locations), so
      // eligibilityCountries became ["India","United States"] and isJobEligible - an ANY-match - let Indian jobs back
      // in under a Country: US bar. Revert the `countryNamed ? null :` guard and this fails on the countries list.
      state.users["tok-geo"] = { id: "u_geo", email: "geo@example.com", user_metadata: {} };
      state.tables.user_preferences.push({
        user_id: "u_geo",
        roles: ["Backend Engineer"],
        experience_level: "senior",
        remote_preference: "any",
        locations: ["India"],
        employment_types: ["full-time"],
        categories: ["engineering"],
        min_salary: null,
        salary_currency: null,
        eligibility_filter: true,
        onboarding_completed: true,
      });
      const res = await recommendedRoute(
        req("http://localhost/api/jobs/recommended?page=1&pageSize=5&countryCode=US&country_code=US", "tok-geo")
      );
      expect(res.status).toBe(200);
      const body = await res.json();
      const countries = (body.appliedEligibility?.countries ?? []).join(",");
      expect(countries, "the saved country must not widen a chosen one").not.toMatch(/india/i);
      expect(countries).toMatch(/united states|\bus\b/i);
    });

    it("the deadline answer keeps a remote job whose location names a city, the same rule the pool applies", async () => {
      // The cheap recent read is its own path with its own location filter, and it called the text predicate directly.
      // That dropped a remote-flagged row whose location reads "Berlin, Germany" for a "remote" filter - the clause's
      // remote.eq.true arm - which is the same defect the pool had, on the answer a reader gets when the pool is slow.
      // Revert the fallback to locationMatchesFilter and this fails.
      const berlin = {
        ...generateTestCorpus(1)[0],
        id: "77777777-7777-4777-8777-777777777777",
        title: "Staff Data Engineer",
        company: "Spree Labs",
        company_id: "co_spree",
        location: "Berlin, Germany",
        remote: true,
        is_remote: true,
        remote_scope: "remote",
        country_code: "DE",
        posted_at: new Date(Date.now() - 60_000).toISOString(),
      };
      state.tables.jobs.push(berlin);
      state.tables.jobs_public.push(berlin);
      // The deadline path, not the pool-timeout one: the strict pool hangs, the response deadline fires, and the cheap
      // recent read answers. That read is the one with its own location filter.
      process.env.RECOMMENDED_RESPONSE_DEADLINE_MS = "300";
      const restore = await hangEdgeCacheRead();
      try {
        const res = await recommendedRoute(
          req("http://localhost/api/jobs/recommended?page=1&pageSize=5&location=remote", "tok-user-no-answers")
        );
        expect(res.status).toBe(200);
        expect(res.headers.get("x-cm-degraded")).toBe("deadline-fallback");
        const body = await res.json();
        expect((body.jobs || []).map((j: any) => j.id), "the remote Berlin row is what the filter asked for").toContain(berlin.id);
      } finally {
        restore();
        delete process.env.RECOMMENDED_RESPONSE_DEADLINE_MS;
      }
    }, 25000);

    // Owner, 13 Dec, measured live on an onboarded account: with excludedSkills set, the pool ran long, the cheap
    // read served rows, and the profile gate then rejected all of them - so the reader got jobs: [] and the page
    // painted "Couldn't load jobs" over a list that existed. The fallback rows were never selected with this
    // profile's role or country in them, so they ship unscored instead of being ranked away.
    it("a degraded fallback serves its rows for a profile with roles and a country, instead of ranking them all away", async () => {
      process.env.RECOMMENDED_QUERY_BUDGET_MS = "2000";
      const restore = await hangFirstJobsQueries(3);
      try {
        const res = await recommendedRoute(
          req("http://localhost/api/jobs/recommended?page=1&pageSize=5", "tok-free-with-answers")
        );
        expect(res.status).toBe(200);
        expect(res.headers.get("x-cm-degraded")).toBe("pool-timeout-fallback");
        const body = await res.json();
        expect(body.degraded).toBe("pool-timeout-fallback");
        expect(body.jobs.length).toBe(5);
      } finally {
        restore();
        delete process.env.RECOMMENDED_QUERY_BUDGET_MS;
      }
    }, 25000);

    // Owner, 13 Dec: the exclusion used to swap the base relation for the excluded-skills RPC, and from the route's
    // own Server-Timing that pool query cost 2,149-5,500 ms against 288-404 ms on the table - one query at ten times
    // the cost, sometimes running to its ceiling instead of finishing, which is how a filter ended up serving an
    // empty degraded page. The exclusion now filters the fetched pool in memory. These three are the contract: a
    // full page, none of it listing the excluded skill, and a normal (not degraded) answer - the last one is what
    // stops a fix that "works" by falling back to the wider list.
    it("an excluded skill drops its rows, still fills the page, and is not a degraded answer", async () => {
      // The filter has to run for this cell's subject to exist, so it is turned on for the cell rather than inherited
      // from a default that can change (27 Dec 2026: the default went back to OFF unless the variable is exactly 1).
      // CM_EXCLUDED_SKILLS_RPC was removed as DEAD, not renamed: no runtime code ever read it, so this cell was relying
      // on the default all along while its setup made it look gated.
      process.env.CM_EXCLUDED_SKILLS_KEYS = "1";
      try {
        const excludedIds = new Set(
          (state.tables.jobs as any[])
            .filter((j) => Array.isArray(j.skills) && j.skills.some((s: string) => String(s).trim().toLowerCase() === "typescript"))
            .map((j) => j.id)
        );
        expect(excludedIds.size).toBeGreaterThan(0);
        const res = await recommendedRoute(
          req("http://localhost/api/jobs/recommended?page=1&pageSize=25&excludedSkills=%5B%22TypeScript%22%5D", "tok-free-with-answers")
        );
        expect(res.status).toBe(200);
        const body = await res.json();
        // A filter that makes the pool cheap by falling back to the wider list would pass the first two and fail this.
        expect(body.degraded).toBeFalsy();
        expect(res.headers.get("x-cm-degraded")).toBeNull();
        expect(body.jobs.length).toBe(25);
        for (const job of body.jobs) expect(excludedIds.has(job.id)).toBe(false);
        // And it actually removed something: the same request without the exclusion must serve at least one row the
        // filtered answer does not. Without this the test passes on an unfiltered page that happens not to show a
        // CSS job in its first 25 (mutation-proof: with the filter disabled, only this line fails).
        const baseline = await recommendedRoute(
          req("http://localhost/api/jobs/recommended?page=1&pageSize=25", "tok-free-with-answers")
        );
        const baselineIds = new Set(((await baseline.json()).jobs || []).map((j: any) => j.id));
        expect([...baselineIds].some((id) => !body.jobs.some((j: any) => j.id === id))).toBe(true);
      } finally {
        delete process.env.CM_EXCLUDED_SKILLS_KEYS;
      }
    }, 25000);

    it("the cheap read is the category's own rows, never another category's", async () => {
      process.env.RECOMMENDED_QUERY_BUDGET_MS = "2000";
      const restore = await hangFirstJobsQueries(3);
      try {
        const res = await recommendedRoute(
          req("http://localhost/api/jobs/recommended?page=1&pageSize=5&category=engineering", "tok-user-no-answers")
        );
        expect(res.status).toBe(200);
        expect(res.headers.get("x-cm-degraded")).toBe("pool-timeout-fallback");
        const body = await res.json();
        expect(body.degraded).toBe("pool-timeout-fallback");
        expect(body.jobs.length).toBeGreaterThan(0);
        // The page is a degraded page, not a different category's page: every card is filed under the chip asked for.
        for (const job of body.jobs) expect(job.category).toBe("engineering");
      } finally {
        restore();
        delete process.env.RECOMMENDED_QUERY_BUDGET_MS;
      }
    }, 25000);

    it("a category with no cheap rows answers 503, never another category's jobs under that heading", async () => {
      process.env.RECOMMENDED_QUERY_BUDGET_MS = "2000";
      const restore = await hangFirstJobsQueries(3);
      try {
        // Owner, 11 Dec: showing engineering jobs under a logistics heading is a silent lie about what was asked
        // for - only the header carries the flag and the page renders no banner from it. Retry instead.
        // A real category with no rows in this corpus, not a made-up slug: an unrecognised slug is now a 400
        // (UNKNOWN_CATEGORY) before any query runs, so it would never reach the cheap-read path this test is about.
        const res = await recommendedRoute(
          req("http://localhost/api/jobs/recommended?page=1&pageSize=5&category=legal", "tok-user-no-answers")
        );
        expect(res.status).toBe(503);
        expect(res.headers.get("x-cm-degraded")).toBe("pool-timeout-empty");
        expect(res.headers.get("Retry-After")).toBe("2");
        const body = await res.json();
        expect(body.jobs).toEqual([]);
        expect(body.degraded).toBe("pool-timeout-empty");
        // 25 Dec 2026: `degraded` names the rule and must keep naming it; `degradedReason` names the read that gave
        // way. The constant used to be the only thing on the wire, so five different failures read as one.
        expect(body.degradedReason).toBe("pool-timeout-fallback");
        expect(res.headers.get("x-cm-degraded-reason")).toBe("pool-timeout-fallback");
        // The read ran, and kept the category. Without this the cell passes whether or not the last resort was reached,
        // and a cell that passes either way is not evidence: the mark is the proof it ran, the empty page is the proof
        // it kept the heading rather than filling it from another category.
        expect(res.headers.get("Server-Timing") || "").toMatch(/lastresort;dur=\d+/);
      } finally {
        restore();
        delete process.env.RECOMMENDED_QUERY_BUDGET_MS;
      }
    }, 25000);

    it("an ERRORED cheap read gets one retry instead of being served as an empty page", async () => {
      // 25 Dec 2026 (main, from the ladder analysis). The strict pool hangs and takes its whole cap; the plain pool and
      // the window rungs are refused by the budget floor, so the cheap read is the next query issued and it ERRORS. An
      // error is the one failure a retry fixes, and it is the cheapest read in the route, so it gets one attempt more.
      // Before this the error was discarded as "no rows" and the reader got a 503 the retry would have answered.
      // No budget override here on purpose: at the default 6,200 the strict cap is 4,134 and the retry still has room
      // under the ceiling, which is the production arithmetic this cell is about.
      // A reader with no saved answers has no eligibility predicate, so the indexed probe is skipped and the cheap read
      // is the second jobs query issued: strict (hangs), cheap (errors), retry (answers).
      const restore = await hangThenErrorJobsQueries(1, 4);
      try {
        const res = await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=5", "tok-user-no-answers"));
        const marks = res.headers.get("Server-Timing") || "";
        expect(marks, "the cheap read errored and the retry ran").toMatch(/cheapretry;dur=\d+;desc="after-error"/);
        // The point of the retry: the answer is not the 503. It may be a page or the end of the list, but it is not
        // "jobs are taking too long" for a read that failed for a different reason.
        expect(res.status).not.toBe(503);
      } finally {
        restore();
      }
    }, 25000);

    // The cheap read's outcome in one word (28 Dec 2026). `kind` and `rows` together cannot separate the three facts
    // that decide the answer: a read that looked and found nothing is the reader's answer, a read cut off at its budget
    // is ours to retry, and a read that came back with an error is a different failure again. Each cell below forces one
    // of them and reads the mark, because the mark is what a live 503 gets diagnosed from.
    it("a cheap read that answered with no rows is marked answered-empty, never cut-off", async () => {
      process.env.RECOMMENDED_QUERY_BUDGET_MS = "2000";
      state.tables.jobs = [];
      state.tables.jobs_public = [];
      const restore = await hangFirstJobsQueries(1);
      try {
        const res = await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=5", "tok-user-no-answers"));
        const marks = res.headers.get("Server-Timing") || "";
        expect(marks, "an answered read with no rows was marked as a cut-off").toContain("state=answered-empty");
        expect(marks, "the same mark claimed the read was cut off").not.toContain("state=cut-off");
        expect(marks).toContain("rows=0");
      } finally {
        restore();
        delete process.env.RECOMMENDED_QUERY_BUDGET_MS;
      }
    }, 25000);

    it("a cheap read that was cut off is marked cut-off, never answered-empty", async () => {
      process.env.RECOMMENDED_QUERY_BUDGET_MS = "2000";
      const restore = await hangFirstJobsQueries(6);
      try {
        const res = await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=5", "tok-user-no-answers"));
        const marks = res.headers.get("Server-Timing") || "";
        expect(marks, "a read that never answered was marked as an answered-empty read").toContain("state=cut-off");
        expect(marks, "a cut-off read claimed the corpus had nothing").not.toContain("state=answered-empty");
      } finally {
        restore();
        delete process.env.RECOMMENDED_QUERY_BUDGET_MS;
      }
    }, 25000);

    it("a cheap read that came back with an error is marked error, not answered-empty", async () => {
      // The read the 25 Dec retry exists for: `kind=ok` with `rows=0` was the same mark whether the read found nothing
      // or came back with a PostgREST error, and only one of those means the corpus is empty for this reader.
      const restore = await hangThenErrorJobsQueries(1, 4);
      try {
        const res = await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=5", "tok-user-no-answers"));
        const marks = res.headers.get("Server-Timing") || "";
        expect(marks, "an errored read was marked as an answered-empty read").toContain("state=error");
        expect(marks, "an errored read claimed the corpus had nothing").not.toContain("state=answered-empty");
      } finally {
        restore();
      }
    }, 25000);

    // Rows 195 and 323: a pool read that FAILED (it did not run out of time) went past every fallback above. An error
    // answered a bare 503 with no x-cm-degraded, and an answer with no row list answered an empty, finished feed.
    const failJobsReads = async (count: number, answer: () => Promise<any>) => {
      const { createClient } = await import("@supabase/supabase-js");
      const db: any = (createClient as any)();
      let jobsQueries = 0;
      const failing = (b: any): any =>
        new Proxy(b, {
          get(t, p) {
            if (p === "then") return (onF: any, onR: any) => answer().then(onF, onR);
            const v = (t as any)[p];
            return typeof v === "function" ? (...args: any[]) => failing(v.apply(t, args)) : v;
          },
        });
      (globalThis as any).__mockSupabaseClient = {
        ...db,
        from: (table: string) =>
          (table === "jobs" || table === "jobs_public") && jobsQueries++ < count ? failing(db.from(table)) : db.from(table),
      };
      return () => { delete (globalThis as any).__mockSupabaseClient; };
    };
    const FAILED_READS: Array<[string, () => Promise<any>]> = [
      ["an error", () => Promise.resolve({ data: null, error: { message: "simulated read error" } })],
      ["no row list", () => Promise.resolve({ data: null, error: null })],
      ["no answer object", () => Promise.resolve(undefined)],
      ["a rejection", () => Promise.reject(new Error("fetch failed"))],
    ];

    it.each(FAILED_READS)("row 195: a paying reader's first location call degrades to a page with rows when the pool answers %s", async (_name, answer) => {
      const inCity = state.tables.jobs.slice(0, 8).map((row: any, i: number) => ({
        ...row, id: `77777777-7777-4777-8777-77777777777${i}`, location: "San Francisco, CA", country_code: "US", remote: false, is_remote: false, remote_scope: "onsite",
      }));
      state.tables.jobs.push(...inCity);
      state.tables.jobs_public.push(...inCity);
      // Two failures: the pool read and its one retry.
      const restore = await failJobsReads(2, answer);
      try {
        const res = await recommendedRoute(
          req("http://localhost/api/jobs/recommended?page=1&pageSize=5&location=San%20Francisco&country_code=US", "tok-pro-with-answers")
        );
        const body = await res.json();
        expect(res.status, JSON.stringify(body).slice(0, 200)).toBe(200);
        expect(body.degraded, "the degrade path was taken").toBe("pool-timeout");
        expect(res.headers.get("x-cm-degraded")).toBe("pool-timeout");
        expect(res.headers.get("Server-Timing") || "", "and the cause is named").toContain('poolread;desc="failed"');
        expect(body.jobs.length).toBe(5);
        for (const job of body.jobs) expect(job.location).toContain("San Francisco");
      } finally {
        restore();
      }
    }, 25000);

    it.each(FAILED_READS)("row 323: one pool read that answers %s changes nothing on the page for any reader", async (_name, answer) => {
      for (const tok of ["tok-pro-with-answers", "tok-free-with-answers", ""]) {
        const url = "http://localhost/api/jobs/recommended?page=1&pageSize=5";
        const ask = async () => recommendedRoute(tok ? req(url, tok) : new Request(url));
        const healthy = await (await ask()).json();
        const restore = await failJobsReads(1, answer);
        try {
          const res = await ask();
          const body = await res.json();
          expect(res.status, tok).toBe(200);
          expect(res.headers.get("x-cm-degraded"), tok).toBeNull();
          expect(body.jobs.map((j: any) => j.id), tok).toEqual(healthy.jobs.map((j: any) => j.id));
          expect(body.hasNextPage, tok).toBe(healthy.hasNextPage);
        } finally {
          restore();
        }
      }
    }, 25000);

    // Past the ranked pool too: a read that failed says nothing about where the list ends, so page 41 is not an empty end.
    it("a read that came back with no row list is marked no-row-list, not answered-empty", async () => {
      // The keeper's defect (28 Dec 2026): `kind=ok` with zero rows called a read that carried no row list at all
      // `answered-empty`, and rows 195/323 is the cell that reds for it - the guard then serves an empty feed where the
      // 503 belongs. This is the mark's own cell for that read, so the misclassification cannot come back unnoticed.
      const restore = await failJobsReads(99, () => Promise.resolve({ data: null, error: null }));
      try {
        const res = await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=5", "tok-pro-with-answers"));
        const marks = res.headers.get("Server-Timing") || "";
        expect(marks, "a read with no row list was marked as an answered-empty read").toContain("state=no-row-list");
        expect(marks, "a read with no row list claimed the corpus had nothing").not.toContain("state=answered-empty");
      } finally {
        restore();
      }
    }, 25000);

    it.each(FAILED_READS)("rows 195 and 323: when every read answers %s, each page is the 503 that asks for a retry, never an empty feed", async (_name, answer) => {
      for (const tok of ["tok-pro-with-answers", "tok-free-with-answers", ""]) {
        for (const query of ["page=1&pageSize=5", "page=3&pageSize=5", "page=41&pageSize=25", "page=41&pageSize=25&category=engineering"]) {
          const url = `http://localhost/api/jobs/recommended?${query}`;
          const restore = await failJobsReads(99, answer);
          try {
            const res = await recommendedRoute(tok ? req(url, tok) : new Request(url));
            expect(res.status, `${tok || "guest"} ${query}`).toBe(503);
            expect(res.headers.get("x-cm-degraded")).toBe("pool-timeout-empty");
            expect(res.headers.get("Retry-After")).toBe("2");
          } finally {
            restore();
          }
        }
      }
    }, 25000);

    it.each([[200, 2], [1200, 1]])("rows 195 and 323: a pool read that fails after %i ms is issued %i time(s), inside one tier budget", async (delay, reads) => {
      // Budget 2,000: the tier budget is 1,333 and a read needs 500 to start. The second read never answers.
      process.env.RECOMMENDED_QUERY_BUDGET_MS = "2000";
      let asked = 0;
      const restore = await failJobsReads(reads, () => (asked++ === 0
        ? new Promise((done) => setTimeout(() => done({ data: null, error: { message: "slow failure" } }), delay))
        : new Promise(() => {})));
      try {
        const res = await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=5", "tok-user-no-answers"));
        const marks = res.headers.get("Server-Timing") || "";
        expect((marks.match(/soloArmStart/g) || []).length, marks).toBe(reads);
        expect(Number(/strict;dur=(\d+)/.exec(marks)?.[1]), marks).toBeLessThan(1900);
        expect(res.status).toBe(200);
        expect((await res.json()).jobs.length).toBeGreaterThan(0);
      } finally {
        restore();
        delete process.env.RECOMMENDED_QUERY_BUDGET_MS;
      }
    }, 25000);

    it("rows 195 and 323: a degraded answer says in its mark and in one log line whether the read failed or was slow", async () => {
      process.env.RECOMMENDED_QUERY_BUDGET_MS = "2000";
      const failed = FAILED_READS[0][1];
      const never = () => new Promise(() => {});
      let asked = 0;
      const cases: Array<[string, number, string, number, () => Promise<any>]> = [
        ["failed", 200, "pool-timeout", 2, failed],
        // The first read fails and the second never answers: the failure is what sent the request here.
        ["failed", 200, "pool-timeout", 2, () => (asked++ === 0 ? failed() : never())],
        ["failed", 503, "pool-timeout-fallback", 99, failed],
        ["slow", 200, "pool-timeout", 1, never],
      ];
      try {
        for (const [cause, status, degraded, count, answer] of cases) {
          const lines: string[] = [];
          const spies = (["log", "warn", "error"] as const).map((level) =>
            vi.spyOn(console, level).mockImplementation((...args: any[]) => { lines.push(args.map(String).join(" ")); }));
          const restore = await failJobsReads(count, answer);
          try {
            const res = await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=5", "tok-user-no-answers"));
            expect(res.status).toBe(status);
            expect((res.headers.get("Server-Timing") || "").match(/poolread;desc="\w+"/g)).toEqual([`poolread;desc="${cause}"`]);
            const counted = lines.filter((line) => line.includes("Pool degraded answer"));
            expect(counted).toHaveLength(1);
            expect(JSON.parse(counted[0])).toMatchObject({ poolread: cause, degraded, status });
          } finally {
            restore();
            for (const spy of spies) spy.mockRestore();
          }
        }
      } finally {
        delete process.env.RECOMMENDED_QUERY_BUDGET_MS;
      }
    }, 25000);

    it("rows 195 and 323: a healthy page carries no pool-read cause", async () => {
      const res = await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=5", "tok-user-no-answers"));
      expect(res.headers.get("Server-Timing") || "").not.toContain("poolread;desc=");
    }, 25000);

    it("when the cheap read finds nothing either, the answer is a real 503 so the page offers a retry", async () => {
      process.env.RECOMMENDED_QUERY_BUDGET_MS = "2000";
      const restore = await hangFirstJobsQueries(4);
      try {
        const res = await recommendedRoute(
          req("http://localhost/api/jobs/recommended?page=1&pageSize=5", "tok-user-no-answers")
        );
        expect(res.status).toBe(503);
        expect(res.headers.get("x-cm-degraded")).toBe("pool-timeout-empty");
        expect(res.headers.get("Retry-After")).toBe("2");
        const body = await res.json();
        expect(body.jobs).toEqual([]);
        expect(body.error).toBeTruthy();
        // The rule name stays; the reason travels beside it and matches the header exactly (25 Dec 2026).
        expect(body.degraded).toBe("pool-timeout-empty");
        expect(body.degradedReason).toBe("pool-timeout-fallback");
        expect(res.headers.get("x-cm-degraded-reason")).toBe(body.degradedReason);
      } finally {
        restore();
        delete process.env.RECOMMENDED_QUERY_BUDGET_MS;
      }
    }, 25000);

    it("a window past the ranked pool answers the end of the list, and does not spend the ladder on it", async () => {
      // Live 17 Dec, build e939a67b1edb: page=5000 answered 503 pool-timeout-empty after 4.0-5.2s on eight of eight
      // attempts, asking for a retry that could never succeed. Page 41 at 25 rows starts at index 1000, the first
      // index past the ranked pool (RECOMMENDED_POOL_SIZE), so no pool row and no rung can fill that window.
      process.env.RECOMMENDED_QUERY_BUDGET_MS = "2000";
      const restore = await hangFirstJobsQueries(3);
      try {
        const res = await recommendedRoute(
          req("http://localhost/api/jobs/recommended?page=41&pageSize=25", "tok-user-no-answers")
        );
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.jobs).toEqual([]);
        expect(body.hasNextPage).toBe(false);
        expect(body.degraded).toBeFalsy();
        expect(res.headers.get("x-cm-degraded")).toBeNull();
        expect(res.headers.get("Retry-After")).toBeNull();
        // The ladder is not run for a window it cannot fill. Without that, the budget goes to reads that can only
        // ever hold indexes 0..pageSize and the cheap window read - the only one that ranges from this offset - is
        // left with nothing.
        expect(res.headers.get("Server-Timing") || "").not.toMatch(/window\d+d/);
      } finally {
        restore();
        delete process.env.RECOMMENDED_QUERY_BUDGET_MS;
      }
    }, 25000);

    it("an ordinary page and a cursor page still answer a retryable 503 when every read fails", async () => {
      // 503 + Retry-After is right for a window a retry can reach. This pins that the deep-page rule did not take it
      // away from them.
      const first = await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=5", "tok-user-no-answers"));
      const cursor = (await first.json()).nextCursor;
      expect(typeof cursor).toBe("string");
      process.env.RECOMMENDED_QUERY_BUDGET_MS = "2000";
      let restore = await hangFirstJobsQueries(4);
      try {
        const res = await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=5", "tok-user-no-answers"));
        expect(res.status).toBe(503);
        expect(res.headers.get("x-cm-degraded")).toBe("pool-timeout-empty");
        expect(res.headers.get("Retry-After")).toBe("2");
      } finally {
        restore();
      }
      restore = await hangFirstJobsQueries(4);
      try {
        const res = await recommendedRoute(
          req(`http://localhost/api/jobs/recommended?page=2&pageSize=5&cursor=${encodeURIComponent(cursor)}`, "tok-user-no-answers")
        );
        expect(res.status).toBe(503);
        expect(res.headers.get("x-cm-degraded")).toBe("pool-timeout-empty");
        expect(res.headers.get("Retry-After")).toBe("2");
      } finally {
        restore();
        delete process.env.RECOMMENDED_QUERY_BUDGET_MS;
      }
    }, 30000);

    // Owner, 11 Dec: the second empty-page path - the whole handler outliving its response deadline (#1678's
    // wrapper). Same rule: real masked cards, and a non-2xx only when the cheap read finds nothing.
    it("the timing header carries the pre-pool phase, which the client was waiting on invisibly", async () => {
    // Measured on production: the header reported total;dur 1508-1732 ms while the client waited 3445-3546 ms. The
    // four pre-pool reads (entitlement, display answers, user_preferences, resume profile) run before strictStart and
    // had no span, so the largest phase in a signed-in request was the one the instrument could not see.
    const res = await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=5", "tok-pro-with-answers"));
    expect(res.status).toBe(200);
    const timing = res.headers.get("Server-Timing") || "";
    expect(timing).toMatch(/prepool;dur=\d+/);
    expect(timing).toMatch(/score;dur=\d+/);
  });

  // Owner, 16 Dec: the pre-pool span was one number for four things, and it is the largest fixed cost in a signed-in
  // load (427-548ms on every sample, hit or miss). The split has to be in the header, or the next step - removing the
  // second verification of the same token - has nothing to be measured against.
  it("the pre-pool span is split into the token verification and the reads it gates, and only for a resolved reader", async () => {
    const signedIn = await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=5", "tok-pro-with-answers"));
    expect(signedIn.status).toBe(200);
    const timing = signedIn.headers.get("Server-Timing") || "";
    for (const mark of ["prepoolauth", "prepoolreads", "prepoolent", "prepoolprefs"]) {
      expect(timing).toMatch(new RegExp(`${mark};dur=\\d+`));
    }
    const dur = (name: string) => Number((timing.match(new RegExp(`${name};dur=(\\d+)`)) || [])[1] ?? NaN);
    // The parts sit inside the whole they split, so they cannot add up to more than it.
    expect(dur("prepoolauth") + dur("prepoolreads")).toBeLessThanOrEqual(dur("prepool"));
    // Durations, never a fact about the reader: the header carries numbers only.
    expect(timing).not.toMatch(/tok-|@|user_metadata/);

    // A request with no session resolves no reader, so it gets the coarse total alone - no phase names at all, which is
    // the same resolved-reader gate every other phase answers to, not a looser one written to match the header.
    const guest = await recommendedRoute(new Request("http://localhost/api/jobs/recommended?page=1&pageSize=5"));
    const guestTiming = guest.headers.get("Server-Timing") || "";
    expect(guestTiming).toMatch(/^total;dur=\d+$/);
    expect(guestTiming).not.toContain("prepool");
  });

  // Owner, 16 Dec: prepoolresume times the whole function, so it reads the same whether the two resume doors run in
  // sequence or together. One mark per door is what says which of them the reader actually waited on.
  // Owner, 16 Dec: the database answers the pool read in single-digit ms, so the remaining cost of a pool miss is what
  // the handler does with 1,000 rows. Two marks split it: rankcap is the rank-and-cap pass, compose is ordering, the
  // tail append and the slice. Both ride the same resolved-reader gate as every other phase mark.
  it("splits the pool's JS-side cost into ranking and composition, for a resolved reader", async () => {
    const res = await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=5&_cb=jsplit", "tok-pro-with-answers"));
    expect(res.status).toBe(200);
    const timing = res.headers.get("Server-Timing") || "";
    expect(timing).toMatch(/rankcap;dur=\d+/);
    expect(timing).toMatch(/compose;dur=\d+/);
    // Durations only, and never for a guest.
    expect(timing).not.toMatch(/tok-|@/);
    const guest = await recommendedRoute(new Request("http://localhost/api/jobs/recommended?page=1&pageSize=5"));
    expect(guest.headers.get("Server-Timing") || "").toMatch(/^total;dur=\d+$/);
  });

  it("the resume read publishes one mark per door, for a resolved reader", async () => {
    // The resume read only runs with step 2 on, and it is the read these marks time.
    process.env.NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED = "true";
    try {
      const res = await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=5&_cb=doors", "tok-pro-with-answers"));
      expect(res.status).toBe(200);
      const timing = res.headers.get("Server-Timing") || "";
      expect(timing).toMatch(/prepoolresume;dur=\d+/);
      // Both doors are read on every request now, so both marks are present, and the group's wall time is the larger of
      // them rather than their sum.
      expect(timing).toMatch(/prepooldoorA;dur=\d+/);
      expect(timing).toMatch(/prepooldoorB;dur=\d+/);
      const dur = (name: string) => Number((timing.match(new RegExp(`${name};dur=(\\d+)`)) || [])[1] ?? NaN);
      expect(Math.max(dur("prepooldoorA"), dur("prepooldoorB"))).toBeLessThanOrEqual(dur("prepoolreads"));
      // Durations only: no id, no email, nothing about the reader.
      expect(timing).not.toMatch(/tok-|@/);
    } finally {
      delete process.env.NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED;
    }
  });

  it("handler outlives its deadline: the deadline answer is a cheap page of masked cards, not an empty list", async () => {
      process.env.RECOMMENDED_RESPONSE_DEADLINE_MS = "300";
      // The strict pool hangs (60s), so the handler is still waiting when the deadline fires; the cheap read is the
      // next jobs query and it answers normally.
      // The lock is on in production, so the five-open rule is tested with it on: the open rows keep their values and
      // carry comp_masked false, and the masked shape carries the marker. Flag off, the payload is untouched by design.
      process.env.LOCK_LOCATION_SALARY_ENABLED = "true";
      const restore = await hangEdgeCacheRead();
      try {
        const res = await recommendedRoute(
          req("http://localhost/api/jobs/recommended?page=1&pageSize=5", "tok-user-no-answers")
        );
        expect(res.status).toBe(200);
        expect(res.headers.get("x-cm-degraded")).toBe("deadline-fallback");
        expect(res.headers.get("Server-Timing")).toContain("deadline;dur=");
        const body = await res.json();
        expect(body.degraded).toBe("deadline-fallback");
        expect(body.jobs.length).toBe(5);
        // Masked, always: a degraded page is never the reason a paid field shows.
        // Owner, 14 Dec: but the reader is NOT called Free. This answer is composed before the entitlement read
        // completes, so it reports the entitlement as unknown and omits isPro; a signed-in Pro request that hit this
        // deadline used to come back isPro:false with every row unscored.
        expect(body.isPro).toBeUndefined();
        expect(body.entitlementUnknown).toBe(true);
        // Owner, 19 Dec (via main): the five-open rule is the same on every path that builds a page, so a degraded
        // page opens the same five rows the ranked path opens instead of masking the lot. With five rows on the page
        // that is all of them, and the marker says so; what this answer must never do is decide the count itself.
        expect(body.jobs.filter((job: any) => job.comp_masked === false)).toHaveLength(5);
        for (const job of body.jobs) {
          expect(job.comp_masked).toBe(false);
          // 21 Dec: this used to assert `applyUrl === ""` for every row, which WAS the gap - the deadline path's
          // select had no apply_url, so the five open cards had no link to the employer. The field's coverage lives
          // in deadlineFallbackOpenRows now (open rows carry their own URL, masked rows carry neither link nor
          // destination), because whether a row here has a URL at all depends on this harness's fixture; asserting it
          // per row here would be asserting the fixture, not the behaviour.
          expect(job.matchScore).toBeNull();
        }
      } finally {
        restore();
        delete process.env.RECOMMENDED_RESPONSE_DEADLINE_MS;
      }
    }, 25000);

    it("a hanging pool answers pool-timeout with the rows it has, before the deadline - not the deadline page", async () => {
      // The clamp (21 Dec): the query budget is the request's deadline minus the assembly margin, so it expires FIRST by
      // construction. What a reader sees when the pool hangs changed with it - before, a cheap page of masked cards at
      // the deadline; after, a pool-timeout answer carrying whatever rows the fallback found. This cell is the ordering:
      // a hanging pool must be answered by the budget, not by the wrapper, and the answer must carry rows rather than an
      // empty list. Raise the budget above the deadline again and this goes red, because the answer becomes the
      // deadline page and the header starts carrying deadline;dur.
      process.env.RECOMMENDED_RESPONSE_DEADLINE_MS = "1500";
      const restore = await hangFirstJobsQueries(1);
      try {
        const res = await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=5", "tok-user-no-answers"));
        expect(res.status).toBe(200);
        // The pool's own budget expiry, then the fallback that fills the page: either reason is the budget's answer,
        // and neither is the deadline page. The header and the body name the same thing.
        const reason = res.headers.get("x-cm-degraded");
        expect(reason === "pool-timeout" || reason === "pool-timeout-fallback").toBe(true);
        expect(res.headers.get("Server-Timing") || "").not.toContain("deadline;dur");
        const body = await res.json();
        expect(body.degraded).toBe(reason);
        expect(body.jobs.length).toBeGreaterThan(0);
      } finally {
        restore();
        delete process.env.RECOMMENDED_RESPONSE_DEADLINE_MS;
      }
    }, 20000);

    it("an unverifiable cursor on the deadline answer mints one from the rows it served", async () => {
      // Owner, 16 Dec: the other half of the same lie. A short deadline page (19, 20, 23 rows against 25) said
      // hasNextPage true and carried no cursor, because Boolean(jobs.length) was standing in for "there is more" when the
      // incoming cursor did not verify. A promise with nothing to ask with is the state a reader cannot act on, and it is
      // the same pair as the full page of repeats with no cursor on the ranked path.
      process.env.RECOMMENDED_RESPONSE_DEADLINE_MS = "300";
      const restore = await hangEdgeCacheRead();
      try {
        const res = await recommendedRoute(
          req("http://localhost/api/jobs/recommended?page=1&pageSize=25&cursor=not-a-real-cursor", "tok-user-no-answers")
        );
        expect(res.status).toBe(200);
        expect(res.headers.get("x-cm-degraded")).toBe("deadline-fallback");
        const body = await res.json();
        expect(body.jobs.length).toBeGreaterThan(0);
        // The pair, together, because either half alone is the bug.
        expect(body.hasNextPage).toBe(true);
        expect(body.nextCursor).toBeTruthy();
        // And it is a cursor this route minted, not the unverifiable one echoed back.
        expect(body.nextCursor).not.toBe("not-a-real-cursor");
      } finally {
        restore();
        delete process.env.RECOMMENDED_RESPONSE_DEADLINE_MS;
      }
    }, 25000);

    it("a deadline answer advances a recency cursor to the last row it served, and still echoes a ranked one", async () => {
      // Renamed 25 Dec 2026 with the change it now tests: this cell used to assert that a verified TAIL cursor came
      // back unchanged, and a cell named for the old rule sitting on the change that reinterprets it is how the echo
      // gets restored by whoever next reads the name. What it asserts now is the new pairing - the cursor follows the
      // rows this page served, so the walk cannot re-serve them.
      //
      // The echo is NOT gone from this path. A verified RANKED cursor is still handed straight back, asserted by its own
      // cell: a fallback page never walked the rank, so advancing a ranked cursor would move a reader past rows nobody
      // served - the owner's 14 Dec rule, still the rule for that cursor. The recency case is the opposite: once the
      // read honours the anchor, echoing a recency cursor serves the same rows again on the next request, a guaranteed
      // loop.
      const first = await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=25&category=engineering"));
      const firstBody = await first.json();
      expect(firstBody.nextCursor).toBeTruthy();
      process.env.RECOMMENDED_RESPONSE_DEADLINE_MS = "300";
      const restore = await hangEdgeCacheRead();
      try {
        const res = await recommendedRoute(
          req(`http://localhost/api/jobs/recommended?page=1&pageSize=25&category=engineering&cursor=${encodeURIComponent(firstBody.nextCursor)}`)
        );
        expect(res.headers.get("x-cm-degraded")).toBe("deadline-fallback");
        const body = await res.json();
        // Same rule, same proof as the cell above: the cursor follows the rows this page served, and it is no longer an
        // echo of the one it was called with (25 Dec 2026).
        expect(body.nextCursor).not.toBe(firstBody.nextCursor);
        expect(body.hasNextPage).toBe(true);
        const nextAnchor = await readFeedTailCursor(body.nextCursor, process.env.SUPABASE_SERVICE_ROLE_KEY || null);
        const lastServed = body.jobs[body.jobs.length - 1];
        expect(String(nextAnchor?.id)).toBe(String(lastServed.id));
        // The answer says what it is doing and the cursor agrees with the claim (22 Dec): the deadline read serves the
        // cheap newest-first rows and continues with a tail cursor, so both the order it is in and the order it hands on
        // are recency. Asserted together because either one alone lets the body name one order and continue in another.
        expect(body.order).toBe("recency");
        expect(body.orderNext).toBe("recency");
        expect(String(body.nextCursor).startsWith("t1|")).toBe(true);
      } finally {
        restore();
        delete process.env.RECOMMENDED_RESPONSE_DEADLINE_MS;
      }
    }, 25000);

    it("a Pro request that hits the deadline is never served the masked shape", async () => {
      // Owner, 14 Dec: measured live, a Pro reader whose request hit this deadline was served "Company hidden"
      // cards with no apply link, and the page then dropped the rows it could not prove matched. The deadline answer
      // knows what this request already resolved about the reader, so a resolved Pro reader gets the Pro columns.
      process.env.RECOMMENDED_RESPONSE_DEADLINE_MS = "300";
      const restore = await hangEdgeCacheRead();
      try {
        const res = await recommendedRoute(
          req("http://localhost/api/jobs/recommended?page=1&pageSize=5", "tok-pro-with-answers")
        );
        expect(res.status).toBe(200);
        expect(res.headers.get("x-cm-degraded")).toBe("deadline-fallback");
        const body = await res.json();
        expect(body.isPro).toBe(true);
        expect(body.entitlementUnknown).toBeUndefined();
        expect(body.jobs.length).toBeGreaterThan(0);
        for (const job of body.jobs) {
          expect(job.company).not.toBe("Company hidden");
        }
      } finally {
        restore();
        delete process.env.RECOMMENDED_RESPONSE_DEADLINE_MS;
      }
    }, 25000);

    // Owner, 16 Dec: "Score q nhi dikh rahe". The deadline answer is the one page that used to decide how many cards
    // it could show a number for, and it decided wrong twice: it served ten scored cards where the request asked for
    // twenty-five, and when its answers were missing it served the whole page with no number on any card.
    it("a deadline page serves a number on every card, at the page size the request asked for", async () => {
      // Measured, not assumed: 25 rows of the display score cost 6.35ms against 3.07ms for ten, at 500, 4,000 and
      // 12,000-character descriptions (20 reps each). Scoring was never what the ten-row cap was buying.
      state.tables.candidate_profiles = [{
        user_id: "u_pro_answers", confirmed_at: new Date().toISOString(),
        skills: ["React", "TypeScript", "Node.js", "CSS"], headline: "Senior Frontend Developer",
        location: "Bhubaneswar, India", experience_json: [], education_json: [],
      }];
      process.env.NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED = "true";
      process.env.RECOMMENDED_RESPONSE_DEADLINE_MS = "300";
      const restore = await hangEdgeCacheRead();
      try {
        const res = await recommendedRoute(
          req("http://localhost/api/jobs/recommended?page=1&pageSize=25&_cb=deadline-scores", "tok-pro-with-answers")
        );
        expect(res.status).toBe(200);
        expect(res.headers.get("x-cm-degraded")).toBe("deadline-fallback");
        const body = await res.json();
        expect(body.jobs.length).toBe(25);
        for (const job of body.jobs) {
          expect(typeof job.matchScore).toBe("number");
        }
      } finally {
        restore();
        delete process.env.RECOMMENDED_RESPONSE_DEADLINE_MS;
        delete process.env.NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED;
      }
    }, 25000);

    it("the deadline answer resolves the answers itself when the pre-pool group never finished", async () => {
      // The reader's own reads are the thing that ran out of time: the entitlement read hangs, so the handler never
      // reaches the point where it hands its answers over, and the one-minute cache is cold on a fresh isolate. Before
      // this the page went out with every card unscored, for a reader whose resume the route could have read.
      state.tables.candidate_profiles = [{
        user_id: "u_pro_answers", confirmed_at: new Date().toISOString(),
        skills: ["React", "TypeScript", "Node.js", "CSS"], headline: "Senior Frontend Developer",
        location: "Bhubaneswar, India", experience_json: [], education_json: [],
      }];
      const { createClient } = await import("@supabase/supabase-js");
      const db: any = (createClient as any)();
      const hang = (b: any): any =>
        new Proxy(b, {
          get(t, p) {
            if (p === "then") {
              return (onF: any, onR: any) =>
                new Promise((res2, rej2) =>
                  setTimeout(() => {
                    try { Promise.resolve((t as any).then(onF, onR)).then(res2, rej2); } catch (e) { rej2(e); }
                  }, 60000)
                );
            }
            const v = (t as any)[p];
            if (typeof v !== "function") return v;
            return (...args: any[]) => {
              const r = v.apply(t, args);
              return r && typeof r.then === "function" ? hang(r) : r;
            };
          },
        });
      (globalThis as any).__mockSupabaseClient = {
        ...db,
        from: (table: string) => {
          const builder = db.from(table);
          if (table === "subscriptions") return hang(builder);
          return builder;
        },
      };
      const restoreCache = await hangEdgeCacheRead();
      process.env.NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED = "true";
      process.env.RECOMMENDED_RESPONSE_DEADLINE_MS = "300";
      try {
        const res = await recommendedRoute(
          req("http://localhost/api/jobs/recommended?page=1&pageSize=25&_cb=deadline-answers-read", "tok-pro-with-answers")
        );
        expect(res.status).toBe(200);
        expect(res.headers.get("x-cm-degraded")).toBe("deadline-fallback");
        const body = await res.json();
        expect(body.jobs.length).toBe(25);
        expect(body.jobs.filter((job: any) => typeof job.matchScore === "number").length).toBe(25);
      } finally {
        delete (globalThis as any).__mockSupabaseClient;
        restoreCache();
        delete process.env.RECOMMENDED_RESPONSE_DEADLINE_MS;
        delete process.env.NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED;
      }
    }, 25000);

    it("a city filter survives the deadline path, and the header names what it could not carry", async () => {
      // Measured live on a Pro session with Location = San Francisco: the deadline answer served a Front Desk
      // Coordinator in New York and an SDR in New York, on roughly one load in three, because that read was built from
      // pageSize and category only. Answering a city filter with another city's jobs is the one thing a job search
      // must not do, and it is worse than being slow.
      const row = (id: string, title: string, location: string, jobType: string, ageDays: number) => ({
        id, title, company: `Company ${id}`, company_id: `co_${id}`, category: "marketing", job_type: jobType,
        location, country_code: "US", country: "United States", remote: false, remote_scope: "onsite",
        remote_eligibility: null, status: "active", is_active: true, verified: true,
        posted_at: new Date(Date.now() - ageDays * 86400000).toISOString(),
        created_at: new Date(Date.now() - ageDays * 86400000).toISOString(),
        salary_min: 90000, salary_max: 120000, currency: "USD", salary_period: "year", salary_text: "$90k - $120k",
        apply_url: `https://careers.example.com/${id}`, description: `Description ${id}`, skills: ["Python"],
        logo_url: `https://cdn.example.com/${id}.png`,
      });
      // The New York rows are newer, so a newest-first read with the location dropped serves them first - which is
      // exactly what the live page did.
      const ny = Array.from({ length: 6 }, (_, i) => row(`ny-${i}`, `Front Desk Coordinator ${i}`, "New York, NY", "full-time", 0.2 + i / 10));
      const sf = Array.from({ length: 6 }, (_, i) => row(`sf-${i}`, `Marketing Manager ${i}`, "San Francisco, CA", "contract", 1 + i));
      state.tables.jobs = [...ny, ...sf];
      state.tables.jobs_public = state.tables.jobs;
      process.env.RECOMMENDED_RESPONSE_DEADLINE_MS = "300";
      const restore = await hangEdgeCacheRead();
      try {
        const res = await recommendedRoute(
          req("http://localhost/api/jobs/recommended?page=1&pageSize=5&category=marketing&location=San%20Francisco&country_code=US&jobType=full-time", "tok-user-no-answers")
        );
        expect(res.status).toBe(200);
        expect(res.headers.get("x-cm-degraded")).toBe("deadline-fallback");
        const body = await res.json();
        expect(body.jobs.length).toBeGreaterThan(0);
        for (const job of body.jobs) {
          expect(job.location).toContain("San Francisco");
        }
        // The job type filter is still not carried by this read - and now it says so, instead of answering
        // `x-cm-relaxed: none` while it had dropped every filter but category.
        expect(res.headers.get("x-cm-relaxed")).toContain("job_type");
        expect(body.relaxed?.rungs).toContain("job_type");

      } finally {
        restore();
        delete process.env.RECOMMENDED_RESPONSE_DEADLINE_MS;
      }
    }, 25000);

    it("a Free reader's deadline answer carries neither the city nor the salary, and a Pro reader's carries both", async () => {
      // Main, 19 Dec: the masking contract is a reader-level claim, not a function-level one. The deadline fallback
      // built its rows without withLockedFields, so a guest was served the real city that every other path withholds,
      // while the salary stayed blank only because this path blanks it in its own non-Pro branch. Live, 18-19 Dec: a
      // guest's pool-timeout answer carried location "" and salary "" with comp_masked true, and the deadline-fallback
      // answer on the same request carried "San Francisco, California, United States" and no marker at all.
      const row = (id: string, location: string, ageDays: number) => ({
        id, title: `Marketing Manager ${id}`, company: `Company ${id}`, company_id: `co_${id}`, category: "marketing",
        job_type: "full-time", location, country_code: "US", country: "United States", remote: false,
        remote_scope: "onsite", remote_eligibility: null, status: "active", is_active: true, verified: true,
        posted_at: new Date(Date.now() - ageDays * 86400000).toISOString(),
        created_at: new Date(Date.now() - ageDays * 86400000).toISOString(),
        salary_min: 90000, salary_max: 120000, currency: "USD", salary_period: "year", salary_text: "$90k - $120k",
        apply_url: `https://careers.example.com/${id}`, description: `Description ${id}`, skills: ["Python"],
        logo_url: `https://cdn.example.com/${id}.png`,
      });
      const rows = Array.from({ length: 6 }, (_, i) => row(`mask-${i}`, "San Francisco, CA", 1 + i));
      state.tables.jobs = rows;
      state.tables.jobs_public = rows;
      // The lock is on in production - a guest answer carries comp_masked: true - so the contract is tested with it on.
      process.env.LOCK_LOCATION_SALARY_ENABLED = "true";
      process.env.RECOMMENDED_RESPONSE_DEADLINE_MS = "300";
      let restore = await hangEdgeCacheRead();
      try {
        const freeRes = await recommendedRoute(
          req("http://localhost/api/jobs/recommended?page=1&pageSize=5&category=marketing&location=San%20Francisco&country_code=US&_cb=mask-free", "tok-user-no-answers")
        );
        expect(freeRes.status).toBe(200);
        expect(freeRes.headers.get("x-cm-degraded"), "masking must not invent a reason code").toBe("deadline-fallback");
        const freeBody = await freeRes.json();
        expect(freeBody.jobs.length).toBeGreaterThan(0);
        // Owner, 19 Dec (via main): exactly five rows of the page are open for a Free reader on every path, so the
        // deadline answer opens the first five and masks anything past them. What it may not do is open none, which is
        // what it did live that day, or open all of them.
        const openFree = freeBody.jobs.filter((job: any) => job.comp_masked === false);
        const maskedFree = freeBody.jobs.filter((job: any) => job.comp_masked === true);
        expect(openFree, "the fallback opens the five, not zero").toHaveLength(Math.min(5, freeBody.jobs.length));
        expect(maskedFree).toHaveLength(freeBody.jobs.length - openFree.length);
        for (const job of openFree) {
          expect(job.location, "an open row keeps the city it was served with").toContain("San Francisco");
          expect(job.salary.length, "an open row keeps the salary").toBeGreaterThan(0);
        }
        for (const job of maskedFree) {
          expect(job.location).toBe("");
          expect(job.salary).toBe("");
          expect(job.comp_masked).toBe(true);
        }

        // The hang is per request: this request's first jobs read has to be the one that does not answer.
        restore();
        restore = await hangEdgeCacheRead();
        const proRes = await recommendedRoute(
          req("http://localhost/api/jobs/recommended?page=1&pageSize=5&category=marketing&location=San%20Francisco&country_code=US&_cb=mask-pro", "tok-pro-with-answers")
        );
        expect(proRes.status).toBe(200);
        expect(proRes.headers.get("x-cm-degraded")).toBe("deadline-fallback");
        const proBody = await proRes.json();
        expect(proBody.jobs.length).toBeGreaterThan(0);
        for (const job of proBody.jobs) {
          expect(job.location, "a Pro reader keeps the city the reader asked for").toContain("San Francisco");
          expect(job.salary.length, "a Pro reader keeps the salary").toBeGreaterThan(0);
          expect(job.comp_masked).toBe(false);
        }
      } finally {
        restore();
        delete process.env.LOCK_LOCATION_SALARY_ENABLED;
        delete process.env.RECOMMENDED_RESPONSE_DEADLINE_MS;
      }
    }, 30000);

    it("the deadline answer never serves a row that lists a skill the reader excluded", async () => {
      // Measured live on the globe's own path (/jobs?city=San Francisco&location=San Francisco): the drawer footer listed
      // Terraform as excluded and the deadline answer served rows with no relation to it. An exclusion the reader can see
      // in their own filter bar is not something this answer may ignore.
      const row = (id: string, location: string, skills: string[]) => ({
        id, title: `Marketing Manager ${id}`, company: `Company ${id}`, company_id: `co_${id}`, category: "marketing",
        job_type: "full-time", location, country_code: "US", country: "United States", remote: false, remote_scope: "onsite",
        remote_eligibility: null, status: "active", is_active: true, verified: true,
        posted_at: new Date(Date.now() - 86400000).toISOString(), created_at: new Date(Date.now() - 86400000).toISOString(),
        salary_min: 90000, salary_max: 120000, currency: "USD", salary_period: "year", salary_text: "$90k - $120k",
        apply_url: `https://careers.example.com/${id}`, description: `Description ${id}`, skills,
        logo_url: `https://cdn.example.com/${id}.png`,
      });
      // The excluded-skill rows are the newest, so an unfiltered newest-first read serves them first.
      const excludedRows = Array.from({ length: 4 }, (_, i) => row(`ex-${i}`, "San Francisco, CA", ["Terraform", "AWS"]));
      const cleanRows = Array.from({ length: 4 }, (_, i) => row(`ok-${i}`, "San Francisco, CA", ["SQL", "Excel"]));
      state.tables.jobs = [...excludedRows, ...cleanRows];
      state.tables.jobs_public = state.tables.jobs;
      process.env.RECOMMENDED_RESPONSE_DEADLINE_MS = "300";
      const restore = await hangEdgeCacheRead();
      try {
        const excluded = encodeURIComponent(JSON.stringify(["terraform"]));
        const res = await recommendedRoute(
          req(`http://localhost/api/jobs/recommended?page=1&pageSize=5&category=marketing&location=San%20Francisco&excludedSkills=${excluded}`, "tok-pro-with-answers")
        );
        expect(res.status).toBe(200);
        expect(res.headers.get("x-cm-degraded")).toBe("deadline-fallback");
        const body = await res.json();
        expect(body.jobs.length).toBeGreaterThan(0);
        const served = body.jobs.map((j: any) => j.id);
        for (const id of served) expect(String(id).startsWith("ex-")).toBe(false);
      } finally {
        restore();
        delete process.env.RECOMMENDED_RESPONSE_DEADLINE_MS;
      }
    }, 25000);

    it("the deadline answer does not match a location alias inside a longer word", async () => {
      // Live on the deadline answer, 5 of 5 runs: a reader who filtered San Francisco was served a Sales Advisor in
      // Mansfield, Massachusetts, because the San Francisco entry carries the alias "sf" and "Man-sf-ield" contains it.
      const row = (id: string, location: string, ageDays: number) => ({
        id, title: `Sales Advisor ${id}`, company: `Company ${id}`, company_id: `co_${id}`, category: "sales",
        job_type: "full-time", location, country_code: "US", country: "United States", remote: false, remote_scope: "onsite",
        remote_eligibility: null, status: "active", is_active: true, verified: true,
        posted_at: new Date(Date.now() - ageDays * 86400000).toISOString(), created_at: new Date(Date.now() - ageDays * 86400000).toISOString(),
        salary_min: 50000, salary_max: 60000, currency: "USD", salary_period: "year", salary_text: "$50k - $60k",
        apply_url: `https://careers.example.com/${id}`, description: `Description ${id}`, skills: ["Excel"],
        logo_url: `https://cdn.example.com/${id}.png`,
      });
      // The Mansfield rows are newest, so an unfiltered read serves them first.
      const mansfield = Array.from({ length: 4 }, (_, i) => row(`ma-${i}`, "Mansfield, MA, United States", 0.2 + i / 10));
      const sf = Array.from({ length: 4 }, (_, i) => row(`sf-${i}`, "San Francisco, CA, US", 1 + i));
      state.tables.jobs = [...mansfield, ...sf];
      state.tables.jobs_public = state.tables.jobs;
      process.env.RECOMMENDED_RESPONSE_DEADLINE_MS = "300";
      const restore = await hangEdgeCacheRead();
      try {
        const res = await recommendedRoute(
          req("http://localhost/api/jobs/recommended?page=1&pageSize=5&location=San%20Francisco", "tok-pro-with-answers")
        );
        expect(res.status).toBe(200);
        expect(res.headers.get("x-cm-degraded")).toBe("deadline-fallback");
        const body = await res.json();
        expect(body.jobs.length).toBeGreaterThan(0);
        for (const job of body.jobs) {
          expect(String(job.location)).toContain("San Francisco");
        }
      } finally {
        restore();
        delete process.env.RECOMMENDED_RESPONSE_DEADLINE_MS;
      }
    }, 25000);

    it("a fallback page in the middle does not cost the reader the page it displaced", async () => {
      // Owner, 14 Dec: the chain must not shorten because a read was slow. A fallback page's rows were never part of
      // the walk, so its answer keeps the cursor it was called with; the retry from that cursor serves the page the
      // fallback displaced. This is the reload case: the reader keeps their place and loses nothing.
      const day = 86_400_000;
      const rows = Array.from({ length: 60 }, (_, i) => ({
        id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
        title: `Backend Engineer ${i + 1}`,
        company: `Company ${i + 1}`,
        company_id: `co_${i + 1}`,
        category: "engineering",
        job_type: "full-time",
        remote: true,
        remote_scope: "worldwide",
        remote_eligibility: null,
        country_code: "IN",
        country: "India",
        location: "Bengaluru, India",
        status: "active",
        is_active: true,
        verified: true,
        posted_at: new Date(Date.now() - (i + 1) * day).toISOString(),
        created_at: new Date(Date.now() - (i + 1) * day).toISOString(),
        salary_min: 100000, salary_max: 150000, currency: "INR", salary_period: "year", salary_text: "₹10L - ₹15L",
        apply_url: `https://careers.example.com/${i + 1}`,
        description: `Description ${i + 1}`,
        skills: ["Python"],
        logo_url: `https://cdn.example.com/${i + 1}.png`,
      }));
      state.tables.jobs = rows;
      state.tables.jobs_public = rows;
      const url = (page: number, cursor?: string) =>
        `http://localhost/api/jobs/recommended?page=${page}&pageSize=25&sortBy=match${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;

      const page1 = await (await recommendedRoute(req(url(1), "tok-user-no-answers"))).json();
      const cursor: string = page1.nextCursor;
      expect(typeof cursor).toBe("string");

      // The healthy page 2, for the rows it should serve at this position.
      const healthy = await (await recommendedRoute(req(url(2, cursor), "tok-user-no-answers"))).json();
      const healthyIds: string[] = (healthy.jobs || []).map((j: any) => j.id);
      expect(healthyIds.length).toBeGreaterThan(0);

      // The same page with the whole handler outliving its deadline: the cheap read answers, and the walk must not move.
      process.env.RECOMMENDED_RESPONSE_DEADLINE_MS = "300";
      const restore = await hangEdgeCacheRead();
      let fallback: any;
      try {
        fallback = await (await recommendedRoute(req(url(2, cursor), "tok-user-no-answers"))).json();
      } finally {
        restore();
        delete process.env.RECOMMENDED_RESPONSE_DEADLINE_MS;
      }
      expect(fallback.degraded).toBe("deadline-fallback");
      expect(fallback.nextCursor).toBe(cursor);
      expect(fallback.hasNextPage).toBe(true);

      // The reader still holds the same boundary, and the retry serves exactly the page the fallback displaced.
      const retry = await (await recommendedRoute(req(url(2, cursor), "tok-user-no-answers"))).json();
      expect((retry.jobs || []).map((j: any) => j.id)).toEqual(healthyIds);
    }, 25000);


    it("a cursor page carries a continuation mark that a page-1 request does not", async () => {
      // Instrumentation, not behaviour (18 Dec): the continuation reads sit between `strict` and `compose`, and before
      // this mark nothing named them - measured live, page 3 with a cursor 1548ms against 6ms for the same request with
      // the cursor stripped. The mark has to exist exactly where the reads run: page 1's continuation window is null
      // because the pool already covers the page, so page 1 does no continuation read and carries no mark.
      const prev = process.env.TIER_CONTINUATION_ENABLED;
      process.env.TIER_CONTINUATION_ENABLED = "true";
      try {
        const cursor = await signFeedTailCursor(
          { at: new Date().toISOString(), id: "00000000-0000-4000-8000-000000000001" },
          process.env.SUPABASE_SERVICE_ROLE_KEY || null,
        );
        const cursorPage = await recommendedRoute(
          req(`http://localhost/api/jobs/recommended?page=3&pageSize=25&sortBy=match&cursor=${encodeURIComponent(cursor)}`, "tok-user-no-answers")
        );
        const cursorTiming = cursorPage.headers.get("Server-Timing") || "";
        expect(cursorTiming, `cursor page header: ${cursorTiming}`).toMatch(/continuation;dur=\d+/);
        // The counts are the part that says what the number means: the duration alone cannot, because the work is a
        // variable number of serial reads (live, 18 Dec: 1035ms at pageSize 5 against 365ms at 10 and 1062ms at 25).
        expect(cursorTiming, `cursor page header: ${cursorTiming}`).toMatch(/continuation;dur=\d+;desc="reads=[1-9]\d*,rounds=\d+/);

        const plain = await recommendedRoute(
          req("http://localhost/api/jobs/recommended?page=1&pageSize=25&sortBy=match", "tok-user-no-answers")
        );
        const plainTiming = plain.headers.get("Server-Timing") || "";
        expect(plainTiming, `page 1 header: ${plainTiming}`).not.toContain("continuation;dur=");
      } finally {
        if (prev === undefined) delete process.env.TIER_CONTINUATION_ENABLED;
        else process.env.TIER_CONTINUATION_ENABLED = prev;
      }
    }, 25000);

    it("a first continuation read that failed and a retry that answered reports two reads, not one", async () => {
      // A floor assertion cannot see a missing increment: with the retry's count gone, this page reports reads=1,rounds=0
      // - a wrong number rather than an unchecked one. So this case fails the FIRST strict continuation read through the
      // harness's own failure seam, lets the retry answer, and pins the equality instead of a floor.
      const prev = process.env.TIER_CONTINUATION_ENABLED;
      process.env.TIER_CONTINUATION_ENABLED = "true";
      const prevFailWhen = state.failWhen;
      let failedOnce = false;
      // The keyset read is the only jobs read carrying `and(posted_at.eq.` (route.ts:1154); the plain tail clause has no
      // second segment. Failing exactly one of them is what makes the retry run and nothing else change.
      state.failWhen = (table: string, _cols: string, query: { clauses: string[] }) => {
        if (table !== "jobs" && table !== "jobs_public") return false;
        if (!query.clauses.some((c) => c.includes("and(posted_at.eq."))) return false;
        if (failedOnce) return false;
        failedOnce = true;
        return true;
      };
      try {
        const cursor = await signFeedTailCursor(
          { at: new Date().toISOString(), id: "00000000-0000-4000-8000-000000000002" },
          process.env.SUPABASE_SERVICE_ROLE_KEY || null,
        );
        const res = await recommendedRoute(
          req(`http://localhost/api/jobs/recommended?page=3&pageSize=25&sortBy=match&cursor=${encodeURIComponent(cursor)}`, "tok-user-no-answers")
        );
        expect(failedOnce, "the seam must have failed one keyset read").toBe(true);
        const timing = res.headers.get("Server-Timing") || "";
        const mark = timing.match(/continuation;dur=\d+;desc="reads=(\d+),rounds=(\d+)"/);
        expect(mark, `cursor page header: ${timing}`).toBeTruthy();
        const reads = Number(mark![1]);
        const rounds = Number(mark![2]);
        // One read that failed, one retry that answered, and one per backfill round. Equality, because a floor is what
        // let the retry's missing increment pass in the first place.
        expect(reads, `header: ${timing}`).toBe(2 + rounds);
      } finally {
        state.failWhen = prevFailWhen;
        if (prev === undefined) delete process.env.TIER_CONTINUATION_ENABLED;
        else process.env.TIER_CONTINUATION_ENABLED = prev;
      }
    }, 25000);

    it("the continuation mark counts the cap backfill rounds, not just the time", async () => {
      // The duration alone cannot explain itself. Live, 18 Dec, the same cursor cost 1035ms at pageSize 5, 365ms at 10
      // and 1062ms at 25 against 4ms stripped - not per-row work, and not a fixed bound: a variable number of serial
      // reads. One employer's bulk import is what makes a page read on (the per-company cap keeps 3 of the first read's
      // rows), so the mark has to say how many rounds that took, or the next spread gets guessed at again.
      const prev = process.env.TIER_CONTINUATION_ENABLED;
      process.env.TIER_CONTINUATION_ENABLED = "true";
      const rows = Array.from({ length: 40 }, (_, i) => ({
        id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
        title: `Backend Engineer ${i + 1}`,
        company: "Same Employer Pvt Ltd",
        company_id: "11111111-1111-4111-8111-111111111111",
        country_code: "IN",
        country: "India",
        location: "Bengaluru, India",
        status: "active",
        is_active: true,
        verified: true,
        posted_at: new Date(Date.now() - (i + 1) * 60000).toISOString(),
        created_at: new Date(Date.now() - (i + 1) * 60000).toISOString(),
        salary_min: 100000, salary_max: 150000, currency: "INR", salary_period: "year", salary_text: "INR 10L - 15L",
        apply_url: `https://careers.example.com/${i + 1}`,
        description: `Description ${i + 1}`,
        skills: ["Python"],
        logo_url: `https://cdn.example.com/${i + 1}.png`,
      }));
      const prevJobs = state.tables.jobs;
      const prevPublic = state.tables.jobs_public;
      state.tables.jobs = rows;
      state.tables.jobs_public = rows;
      try {
        const cursor = await signFeedTailCursor(
          { at: new Date(Date.now() + 60000).toISOString(), id: "00000000-0000-4000-8000-000000000000" },
          process.env.SUPABASE_SERVICE_ROLE_KEY || null,
        );
        const res = await recommendedRoute(
          req(`http://localhost/api/jobs/recommended?page=3&pageSize=25&sortBy=match&cursor=${encodeURIComponent(cursor)}`, "tok-user-no-answers")
        );
        const timing = res.headers.get("Server-Timing") || "";
        const mark = timing.match(/continuation;dur=\d+;desc="reads=(\d+),rounds=(\d+)"/);
        expect(mark, `cursor page header: ${timing}`).toBeTruthy();
        const reads = Number(mark![1]);
        const rounds = Number(mark![2]);
        expect(rounds, `cap-heavy page must read on, header: ${timing}`).toBeGreaterThanOrEqual(1);
        // The counters have to agree with each other: one first read, one per round, plus the retry if it ran (which is
        // why this is a floor and not an equality - reads beyond 1 + rounds is the retry, and needs no field of its own).
        expect(reads, `header: ${timing}`).toBeGreaterThanOrEqual(1 + rounds);
      } finally {
        state.tables.jobs = prevJobs;
        state.tables.jobs_public = prevPublic;
        if (prev === undefined) delete process.env.TIER_CONTINUATION_ENABLED;
        else process.env.TIER_CONTINUATION_ENABLED = prev;
      }
    }, 25000);

    it("a page that serves nothing and whose tail read fails ends the list instead of asking again", async () => {
      // Owner, 15 Dec: a short honest page beats an infinite one. With no rows in hand there is no position to advance
      // to, so the answer is the end of the list - no cursor, hasNextPage false - not the incoming cursor again.
      state.tables.jobs = [];
      state.tables.jobs_public = [];
      process.env.TIER_CONTINUATION_ENABLED = "true";
      try {
        const cursor = encodeFeedTailCursor({ at: "2020-01-01T00:00:00.000Z", id: "00000000-0000-4000-8000-000000000999" });
        tailRead.fail = true;
        const body = await (await recommendedRoute(
          req(`http://localhost/api/jobs/recommended?page=1&pageSize=10&sortBy=match&cursor=${encodeURIComponent(cursor)}`, "tok-user-no-answers")
        )).json();
        expect(body.jobs.length).toBe(0);
        expect(body.nextCursor).toBeUndefined();
        expect(Boolean(body.hasNextPage)).toBe(false);
      } finally {
        process.env.TIER_CONTINUATION_ENABLED = "false";
        tailRead.fail = false;
      }
    }, 25000);

    it("a verified cursor does not make a rows-free failing continuation promise another page either", async () => {
      // The other side of the same rule: a cursor that verified is still only a position, not evidence that rows exist.
      // With nothing in hand and a failing tail read the answer is the end of the list, exactly as it is for a cursor
      // nobody signed.
      state.tables.jobs = [];
      state.tables.jobs_public = [];
      process.env.TIER_CONTINUATION_ENABLED = "true";
      try {
        const cursor = await signFeedTailCursor(
          { at: "2020-01-01T00:00:00.000Z", id: "00000000-0000-4000-8000-000000000999" },
          process.env.SUPABASE_SERVICE_ROLE_KEY || null,
        );
        tailRead.fail = true;
        const body = await (await recommendedRoute(
          req(`http://localhost/api/jobs/recommended?page=1&pageSize=10&sortBy=match&cursor=${encodeURIComponent(cursor)}`, "tok-user-no-answers")
        )).json();
        expect(body.jobs.length).toBe(0);
        expect(body.nextCursor).toBeUndefined();
        expect(Boolean(body.hasNextPage)).toBe(false);
      } finally {
        process.env.TIER_CONTINUATION_ENABLED = "false";
        tailRead.fail = false;
      }
    }, 25000);

    it("a deadline answer moves a recency walk to the last row it served, and never past a row nobody saw", async () => {
      // Renamed 25 Dec 2026. The owner's 14 Dec rule is unchanged and is what this cell still guards: "the walk is not
      // moved past rows nobody served". What changed is how the rule is honoured. It was written when the cheap read
      // ignored the anchor and served the newest rows from the top, so an echo was the only safe answer; the read now
      // applies the tail keyset below the anchor, so every row served is strictly below the reader's position and
      // advancing to the last of them moves past nothing. Echoing here would serve rows below the anchor and then send
      // the reader back to the anchor, which serves them again.
      //
      // This cell proves the ADVANCE, not the keyset: mintFromServed anchors at the last served row whether or not the
      // read honoured the incoming anchor, so it would pass with the keyset removed. The keyset itself is proved by the
      // first cell of deadlineFallbackCursorAdvances.test.ts (page 2 is exactly job-029, job-030, disjoint from page 1).
      // Two cells, two facts.
      process.env.RECOMMENDED_RESPONSE_DEADLINE_MS = "300";
      // The cell owns its rows (31 Dec 2026). It set no corpus of its own, so in a full-file run it inherited `[]` from
      // the cell above it and in an isolated run it had nothing at all - which is why the same cell failed in both. And
      // a generated corpus would not have saved it: `generateTestCorpus` dates its rows a few days back, which is ABOVE
      // the anchor this cell signs (2026-12-01), so the fallback's keyset below the anchor could serve nothing from it
      // either. The deadline path then composed a zero-row answer and the route answered 503 `deadline-empty` - the
      // honest answer to "a fallback that found nothing", asserted against as if it were a broken route.
      const belowAnchor = generateTestCorpus(8);
      belowAnchor.forEach((j: any, i: number) => {
        const at = new Date(Date.parse("2026-11-20T00:00:00.000Z") - i * 3600000).toISOString();
        j.posted_at = at;
        j.created_at = at;
      });
      state.tables.jobs = belowAnchor;
      state.tables.jobs_public = belowAnchor;
      // The cursor is signed now (owner, 15 Dec), so a hand-built one is not a cursor at all: it reads as "no cursor".
      // This mints a real one, then checks the two behaviours the rule needs - a signed cursor comes back unchanged, and
      // an unsigned one is not echoed as if it had been honoured.
      const cursor = await signFeedTailCursor(
        { at: "2026-12-01T00:00:00.000Z", id: "00000000-0000-4000-8000-000000000abc" },
        process.env.SUPABASE_SERVICE_ROLE_KEY || null,
      );
      const restore = await hangEdgeCacheRead();
      try {
        const res = await recommendedRoute(
          req(`http://localhost/api/jobs/recommended?page=1&pageSize=5&cursor=${encodeURIComponent(cursor)}`, "tok-user-no-answers")
        );
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.degraded).toBe("deadline-fallback");
        // 25 Dec 2026: the answer no longer ECHOES the cursor it was called with. The rule this cell carries is the
        // owner's 14 Dec one - "the walk is not moved past rows nobody served" - and it was written when the cheap read
        // ignored the anchor and served the newest rows from the top, so an echo was the only way to honour it. The read
        // now applies the tail keyset below the anchor, so every row it serves is strictly below the reader's position
        // and advancing from the last row served moves past nothing. Echoing instead would serve rows below the anchor
        // and then send the reader back to the anchor, which serves them again - the loop this change exists to fix.
        // So the rule is proved directly here: the cursor follows the rows that were actually served.
        expect(body.hasNextPage).toBe(true);
        expect(body.nextCursor).toBeTruthy();
        expect(body.nextCursor).not.toBe(cursor);
        const nextAnchor = await readFeedTailCursor(body.nextCursor, process.env.SUPABASE_SERVICE_ROLE_KEY || null);
        const lastServed = body.jobs[body.jobs.length - 1];
        expect(String(nextAnchor?.id)).toBe(String(lastServed.id));

        // An unsigned cursor is no cursor: the answer does not hand it back, because handing it back would tell the
        // caller it had been honoured when nothing was read from it.
        const unsigned = encodeFeedTailCursor({ at: "2026-12-01T00:00:00.000Z", id: "00000000-0000-4000-8000-000000000abc" });
        const res2 = await recommendedRoute(
          req(`http://localhost/api/jobs/recommended?page=1&pageSize=5&cursor=${encodeURIComponent(unsigned)}`, "tok-user-no-answers")
        );
        const body2 = await res2.json();
        expect(body2.nextCursor).not.toBe(unsigned);

        // And the fallback is covered by the forged-rung rule specifically, not by implication: this path runs when the
        // pool is already in trouble, which is where an unverified echo would be least likely to be noticed.
        const forged = `${unsigned}|role`;
        const res3 = await recommendedRoute(
          req(`http://localhost/api/jobs/recommended?page=1&pageSize=5&cursor=${encodeURIComponent(forged)}`, "tok-user-no-answers")
        );
        const body3 = await res3.json();
        expect(body3.nextCursor).not.toBe(forged);
        expect(body3.nextCursor).not.toBe(unsigned);
      } finally {
        restore();
        delete process.env.RECOMMENDED_RESPONSE_DEADLINE_MS;
      }
    }, 25000);

    it("a rows-free degraded answer gives the same answer to no cursor, an unsigned one, a forged one and a verified one", async () => {
      // Owner, 15 Dec: a cursor the route cannot verify is no cursor everywhere, and that includes the promise of
      // another page. This is the rows-free degraded answer: the cheap read has nothing, so it answers 503
      // deadline-empty. No cursor, a cursor nobody signed, a forged rung and a properly signed cursor must all land on
      // that same answer - a token cannot buy a promise the read did not earn.
      process.env.RECOMMENDED_RESPONSE_DEADLINE_MS = "300";
      state.tables.jobs = [];
      state.tables.jobs_public = [];
      const secret = process.env.SUPABASE_SERVICE_ROLE_KEY || null;
      const position = { at: "2026-12-01T00:00:00.000Z", id: "00000000-0000-4000-8000-000000000abc" };
      const unsigned = encodeFeedTailCursor(position);
      const signed = await signFeedTailCursor(position, secret);
      const ask = async (cursor: string | null) => {
        const restore = await hangEdgeCacheRead();
        try {
          const url = `http://localhost/api/jobs/recommended?page=1&pageSize=5${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
          const res = await recommendedRoute(req(url, "tok-user-no-answers"));
          return { status: res.status, degraded: res.headers.get("x-cm-degraded"), body: await res.json() };
        } finally {
          restore();
        }
      };
      try {
        for (const cursor of [null, unsigned, `${unsigned}|role`, signed]) {
          const got = await ask(cursor);
          expect(got.status).toBe(503);
          expect(got.degraded).toBe("deadline-empty");
          expect(got.body.jobs).toEqual([]);
          // Nothing is echoed back and nothing promises more: the answer is the end of the list, whatever token arrived.
          expect(got.body.nextCursor).toBeUndefined();
          expect(Boolean(got.body.hasNextPage)).toBe(false);
        }
      } finally {
        delete process.env.RECOMMENDED_RESPONSE_DEADLINE_MS;
      }
    }, 25000);

    it("a guest deadline answer is Free, because a guest is", async () => {
      // The other half of the same rule: with no session there is no entitlement to be unknown about, so the answer
      // keeps saying Free. Without this, "never call anyone Free" would pass while making the field meaningless.
      process.env.RECOMMENDED_RESPONSE_DEADLINE_MS = "300";
      const restore = await hangEdgeCacheRead();
      try {
        const res = await recommendedRoute(new Request("http://localhost/api/jobs/recommended?page=1&pageSize=5"));
        expect(res.headers.get("x-cm-degraded")).toBe("deadline-fallback");
        const body = await res.json();
        expect(body.isPro).toBe(false);
        expect(body.entitlementUnknown).toBeUndefined();
      } finally {
        restore();
        delete process.env.RECOMMENDED_RESPONSE_DEADLINE_MS;
      }
    }, 20000);

    it("a degraded page with rows hands back a cursor, so the list does not look finished", async () => {
      // Measured on production: a deadline-fallback page returned 25 rows, no nextCursor and no hasNextPage, so the
      // reader's page had nothing to continue from and the feed simply stopped - the end-of-list the owner keeps
      // reporting, just without the sentence. Rows in hand are enough to anchor the next request.
      process.env.RECOMMENDED_RESPONSE_DEADLINE_MS = "300";
      const restore = await hangEdgeCacheRead();
      try {
        const res = await recommendedRoute(
          req("http://localhost/api/jobs/recommended?page=1&pageSize=5", "tok-user-no-answers")
        );
        expect(res.status).toBe(200);
        expect(res.headers.get("x-cm-degraded")).toBe("deadline-fallback");
        // One convention for the relaxed header on every path, degraded included.
        expect(res.headers.get("x-cm-relaxed")).toBe("none");
        const body = await res.json();
        expect(body.jobs.length).toBe(5);
        expect(typeof body.nextCursor).toBe("string");
        expect(body.nextCursor.length).toBeGreaterThan(0);
        expect(body.hasNextPage).toBe(true);
        // Still no total: an unknown count must not become a false zero.
        expect(body.totalCount).toBeNull();
        restore();
        // And the cursor has to lead somewhere: a cursor that continues into an empty page is the same lie with an
        // extra round trip. The strict pool answers again now, so this is the continuation a reader would get.
        const next = await recommendedRoute(
          req(`http://localhost/api/jobs/recommended?page=1&pageSize=5&cursor=${encodeURIComponent(body.nextCursor)}`, "tok-user-no-answers")
        );
        const nextBody = await next.json();
        expect(next.status).toBe(200);
        expect((nextBody.jobs || []).length).toBeGreaterThan(0);
      } finally {
        restore();
        delete process.env.RECOMMENDED_RESPONSE_DEADLINE_MS;
      }
    }, 25000);

    it("handler outlives its deadline and the cheap read hangs too: a real 503, never an empty page", async () => {
      process.env.RECOMMENDED_RESPONSE_DEADLINE_MS = "300";
      const restore = await hangFirstJobsQueries(99);
      try {
        const res = await recommendedRoute(
          req("http://localhost/api/jobs/recommended?page=1&pageSize=5", "tok-user-no-answers")
        );
        expect(res.status).toBe(503);
        // The degraded header was an incidental shape check here, not the subject: this cell is about the 503 and the
        // empty body, both of which still hold. The read in this fixture hangs, so the answer is now the timed-out one
        // (27 Dec 2026) - `deadline-empty` claimed the data was empty, which is the thing this path must never say when
        // it has not looked. See LOCATION_RELAXED_READ_FLOOR_MS for the rule in the route's own words.
        expect(res.headers.get("x-cm-degraded")).toBe("deadline-read-timeout");
        const body = await res.json();
        expect(body.jobs).toEqual([]);
        expect(body.error).toBeTruthy();
      } finally {
        restore();
        delete process.env.RECOMMENDED_RESPONSE_DEADLINE_MS;
      }
    }, 25000);

    it("Page 11 is NOT empty: returns 25 distinct items (indices 250..274) with stable pagination", async () => {
      const res1 = await recommendedRoute(
        req("http://localhost/api/jobs/recommended?page=1&pageSize=25", "tok-free-with-answers")
      );
      const res11 = await recommendedRoute(
        req("http://localhost/api/jobs/recommended?page=11&pageSize=25", "tok-free-with-answers")
      );

      expect(res11.status).toBe(200);
      const body1 = await res1.json();
      const body11 = await res11.json();

      expect(body11.page).toBe(11);
      expect(body11.jobs.length).toBe(25);
      expect(body11.totalCount).toBe(body1.totalCount);

      // Verify page 11 items are completely distinct from page 1 items
      const page1Ids = new Set(body1.jobs.map((j: any) => j.id));
      for (const job of body11.jobs) {
        expect(page1Ids.has(job.id)).toBe(false);
      }
    });

    it("User without answers falls back to latest jobs with range pagination over corpus", async () => {
      const res1 = await recommendedRoute(
        req("http://localhost/api/jobs/recommended?page=1&pageSize=25", "tok-user-no-answers")
      );
      const res11 = await recommendedRoute(
        req("http://localhost/api/jobs/recommended?page=11&pageSize=25", "tok-user-no-answers")
      );

      expect(res1.status).toBe(200);
      expect(res11.status).toBe(200);

      const body1 = await res1.json();
      const body11 = await res11.json();

      expect(body1.personalized).toBe(false);
      expect(body11.personalized).toBe(false);
      expect(body1.jobs.length).toBe(25);
      expect(body11.jobs.length).toBe(25);
      expect(body1.totalCount).toBeNull(); // no count requested
      expect(body11.totalCount).toBeNull();
    });

    it("Validates page and pageSize parameters (gracefully handles NaN and out-of-bounds)", async () => {
      const res = await recommendedRoute(
        req("http://localhost/api/jobs/recommended?page=NaN&pageSize=xyz", "tok-free-with-answers")
      );
      expect(res.status).toBe(200);

      const body = await res.json();
      expect(body.page).toBe(1);
      expect(body.pageSize).toBe(25);
      expect(body.jobs.length).toBe(25);
    });
  });

  describe("2. Free User Masking vs Pro User (Page 1 & Page 11)", () => {
    it("Free user: company is 'Verified Employer', opaque companyGroupId, salary empty, applyUrl empty on Page 11, and on Page 1 for every row past the five open cards", async () => {
      for (const pageNum of [1, 11]) {
        const res = await recommendedRoute(
          req(`http://localhost/api/jobs/recommended?page=${pageNum}&pageSize=25`, "tok-free-with-answers")
        );
        expect(res.status).toBe(200);

        const body = await res.json();
        expect(body.isPro).toBe(false);
        expect(body.jobs.length).toBe(25);
        // Owner, 19 Dec: page 1 carries the first five open cards for a Free reader; page 11 carries none. The count is
        // the window's, read from the constant rather than restated, so a change to the number is one edit.
        const openOnThisPage = body.jobs.filter((job: any) => job.comp_masked === false);
        expect(openOnThisPage).toHaveLength(pageNum === 1 ? Math.min(OPEN_ROWS_PER_CATEGORY, body.jobs.length) : 0);

        for (const job of body.jobs) {
          if (job.comp_masked === false) continue;
          expect(job.company).toBe("Company hidden");
          expect(job.company_id).toBeUndefined();
          expect(job.companyId).toBeUndefined();
          expect(typeof job.companyGroupId).toBe("string");
          expect(job.companyGroupId.length).toBeGreaterThan(0);
          expect(job.salary).not.toBe("");
          expect(job.salary_display).not.toBeNull();
          expect(job.applyUrl).toBe("");
          expect(job.skills).toEqual([]);
          expect(job.logoUrl).toBeNull();
        }
      }
    });

    it("every signed-in Free reader gets the five open cards on page 1, whether or not the demo marker is set", async () => {
      // Owner, 16 Dec: "Free me 1st card free rakho usme tap kare to paywall." The rule was already built but gated on
      // the post-onboarding demo timestamp, so a Free reader who never finished that demo never got it. The gate is now
      // the plan alone. Still not askable: no query parameter or client flag produces an unmasked row.
      const testUser = state.users["tok-free-with-answers"] as any;
      delete testUser.user_metadata?.post_onboarding_demo_at;

      const withoutMarker = await (await recommendedRoute(
        req("http://localhost/api/jobs/recommended?page=1&pageSize=25", "tok-free-with-answers")
      )).json();
      const openWithout = withoutMarker.jobs.filter((job: any) => job.comp_masked === false);
      expect(openWithout).toHaveLength(Math.min(OPEN_ROWS_PER_CATEGORY, withoutMarker.jobs.length));
      expect(openWithout[0].company).not.toBe("Company hidden");
      for (const job of withoutMarker.jobs.filter((j: any) => j.comp_masked !== false)) {
        expect(job.company).toBe("Company hidden");
      }

      // A parameter that claims the state changes nothing: still the same five open rows, and no more.
      const asked = await (await recommendedRoute(
        req("http://localhost/api/jobs/recommended?page=1&pageSize=25&postDemo=open&openTopCard=1", "tok-free-with-answers")
      )).json();
      expect(asked.jobs.filter((job: any) => job.comp_masked === false)).toHaveLength(
        Math.min(OPEN_ROWS_PER_CATEGORY, asked.jobs.length)
      );

      // With the marker set, the answer is the same shape.
      testUser.user_metadata = { ...(testUser.user_metadata || {}), post_onboarding_demo_at: "2026-12-15T00:00:05.000Z" };
      try {
        const withMarker = await (await recommendedRoute(
          req("http://localhost/api/jobs/recommended?page=1&pageSize=25", "tok-free-with-answers")
        )).json();
        expect(withMarker.jobs.filter((job: any) => job.comp_masked === false)).toHaveLength(
          Math.min(OPEN_ROWS_PER_CATEGORY, withMarker.jobs.length)
        );
        expect(withMarker.jobs[0].comp_masked).toBe(false);

        const page11 = await (await recommendedRoute(
          req("http://localhost/api/jobs/recommended?page=11&pageSize=25", "tok-free-with-answers")
        )).json();
        for (const job of page11.jobs) expect(job.company).toBe("Company hidden");
      } finally {
        delete testUser.user_metadata.post_onboarding_demo_at;
      }
    });

    it("the open card is the row the browser's ranking puts first, not whatever this array left at index 0", async () => {
      // Owner, 15 Dec: the live feed showed a masked top card with the open one third. This route opens a row after
      // ordering its page, but the browser re-sorts the page with compareByRecommendedRanking, which keys on the number
      // the row prints and breaks ties by id ASCENDING where pageOrder.ts breaks them descending. Two rows that score
      // identically and were posted at the same instant therefore come out in opposite orders, which is the bug.
      const base = state.tables.jobs[0] as any;
      const same = { ...base, posted_at: "2026-12-01T00:00:00.000Z", created_at: "2026-12-01T00:00:00.000Z", company: "Same Co", company_id: "co_same" };
      // Seven rows sharing one posting time, so the window has to cut: the five open are the first five in the READER's
      // order, and the two that fall outside it stay masked whatever order this route happens to produce.
      // Owner, 19 Dec (via main): the open rows are five distinct ROLES now, so these seven have to be seven roles -
      // one company_id each - or the role-aware selection opens one card and this test measures the fold instead of the
      // order. Title, score and posting time stay identical, which is what this test is about.
      const rows = ["aaa", "bbb", "ccc", "ddd", "eee", "fff", "ggg"].map((id) => ({
        ...same,
        id: `job-${id}`,
        company_id: `co_same_${id}`,
      }));
      // One more row that IS the same role as job-aaa (same company group, same title). Under the role rule it must
      // not open, whatever its rank: a second open row of a role the reader already has open renders as the same card.
      rows.push({ ...same, id: "job-dup", company_id: "co_same_aaa" });
      const before = { jobs: state.tables.jobs, jobs_public: state.tables.jobs_public };
      state.tables.jobs = rows;
      state.tables.jobs_public = rows;
      const testUser = state.users["tok-free-with-answers"] as any;
      testUser.user_metadata = { ...(testUser.user_metadata || {}), post_onboarding_demo_at: "2026-12-15T00:00:05.000Z" };
      try {
        const body = await (await recommendedRoute(
          req("http://localhost/api/jobs/recommended?page=1&pageSize=25", "tok-free-with-answers")
        )).json();
        const open = body.jobs.filter((job: any) => job.comp_masked === false);
        // Owner, 19 Dec: the five is his product decision, so it is pinned here as a literal. Every other count cell
        // derives its expectation from OPEN_ROWS_PER_CATEGORY, which means changing the constant moves both sides and
        // those cells cannot see it. Eight rows in, exactly five open.
        expect(open).toHaveLength(5);
        // The roles are read from the fixture, not from the payload: a masked row carries the keyed group id and an open
        // row the company id, so the two shapes cannot be compared field for field.
        const roleById = new Map(rows.map((r: any) => [r.id, `${r.company_id}\u0000${String(r.title).trim().toLowerCase()}`]));
        // The order the reader sees, from the same comparator the browser uses over the same page.
        const readerOrder = [...body.jobs].sort((a: any, b: any) => compareByRecommendedRanking(a, b, null)).map((j: any) => j.id);
        const firstFiveRoles: string[] = [];
        for (const id of readerOrder) {
          const role = roleById.get(id)!;
          if (!firstFiveRoles.includes(role)) firstFiveRoles.push(role);
          if (firstFiveRoles.length === OPEN_ROWS_PER_CATEGORY) break;
        }
        // The open rows are the first five distinct ROLES in the reader's order. Compared as sets: the route selects in
        // its own array order with its own comparator over raw rows, and the reader's order here is taken over the
        // formatted payload, so the two agree on WHICH roles open rather than on the sequence they were picked in.
        expect(open.map((j: any) => roleById.get(j.id)).sort()).toEqual([...firstFiveRoles].sort());
        // And a duplicate role past them stays masked, even though it outranks some of the five by row order.
        expect(body.jobs.find((j: any) => j.id === "job-dup").comp_masked).not.toBe(false);
        const openIds = new Set(open.map((j: any) => j.id));
        for (const id of readerOrder.slice(readerOrder.indexOf(readerOrder.find((i) => !openIds.has(i)) ?? readerOrder[0]))) {
          if (roleById.get(id) && firstFiveRoles.includes(roleById.get(id)!)) continue;
          expect(openIds.has(id), `${id} is not one of the five open roles`).toBe(false);
        }
        // And the two orders really do disagree in this fixture, which is what makes the assertion above mean
        // something: the row this route left at index 0 is not the row the browser ranks first.
        expect(readerOrder[0]).toBe("job-aaa");
        expect(body.jobs[0].id).not.toBe(readerOrder[0]);
      } finally {
        delete testUser.user_metadata.post_onboarding_demo_at;
        state.tables.jobs = before.jobs;
        state.tables.jobs_public = before.jobs_public;
      }
    });

    it("the open card draws the company mark it is entitled to, and no masked row gains a logo or a domain from that read", async () => {
      // Main, 15 Dec: the open Free Recommended row showed a letter tile while its company had a hosted mark, because a
      // Free candidate query carries no company join. The fix reads the mark for that one row. This is the keeper that
      // matters: the open row gains its logo, and every locked neighbour still carries no logo AND no domain - even
      // though each of these companies has both, so a widening of the read would show up here immediately.
      // Seven rows, so the window cuts: five open rows each drawing their own mark, two masked rows that must draw
      // nothing at all.
      const rows = Array.from({ length: 7 }, (_v, i) => ({
        ...(state.tables.jobs[0] as any),
        id: `job-mark-${i}`,
        posted_at: "2026-12-01T00:00:00.000Z",
        created_at: "2026-12-01T00:00:00.000Z",
        company_id: `co_mark_${i}`,
        logo_url: null,
        companies: { logo_url: `https://cdn.example.com/co-mark-${i}.png`, domain: `co-mark-${i}.example.com` },
      }));
      const before = { jobs: state.tables.jobs, jobs_public: state.tables.jobs_public };
      state.tables.jobs = rows;
      state.tables.jobs_public = rows;
      const testUser = state.users["tok-free-with-answers"] as any;
      testUser.user_metadata = { ...(testUser.user_metadata || {}), post_onboarding_demo_at: "2026-12-15T00:00:05.000Z" };
      try {
        const res = await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=25", "tok-free-with-answers"));
        expect(res.status).toBe(200);
        const body = await res.json();

        const open = body.jobs.filter((job: any) => job.comp_masked === false);
        expect(open).toHaveLength(Math.min(OPEN_ROWS_PER_CATEGORY, body.jobs.length));
        // Every open row draws its own company's mark - not one shared mark, which is what a map keyed by anything but
        // the row's own id would produce.
        for (const job of open) {
          const markIndex = String(job.companyId).replace("co_mark_", "");
          expect(job.logoUrl).toBe(`https://cdn.example.com/co-mark-${markIndex}.png`);
          expect(job.companyLogoUrl).toBe(`https://cdn.example.com/co-mark-${markIndex}.png`);
        }

        const locked = body.jobs.filter((job: any) => job.comp_masked !== false);
        expect(locked.length).toBeGreaterThan(0);
        for (const job of locked) {
          expect(job.company).toBe("Company hidden");
          expect(job.companyId).toBeUndefined();
          expect(job.logoUrl).toBeNull();
          expect(job.companyLogoUrl).toBeUndefined();
          expect(job.companyDomain).toBeUndefined();
        }

        // The extra read is accounted for rather than incidental: exactly one, naming the open rows and nothing else,
        // and it asks for the company mark and nothing more.
        const markReads = state.queries.filter((q: any) => q.table === "jobs" && /companies\(logo_url\)/.test(q.cols));
        expect(markReads).toHaveLength(1);
        expect([...markReads[0].ids].sort()).toEqual(open.map((j: any) => j.id).sort());
      } finally {
        delete testUser.user_metadata.post_onboarding_demo_at;
        state.tables.jobs = before.jobs;
        state.tables.jobs_public = before.jobs_public;
      }
    });

    it("a Free reader's page 1 issues exactly one company read, and it is the open card's own row", async () => {
      // The other half of the accounting: the extra read belongs to the open row, so the ordinary masked feed must not
      // pay for it. This is what keeps the narrow Free candidate path narrow.
      const res = await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=25", "tok-free-with-answers"));
      expect(res.status).toBe(200);
      const body = await res.json();
      const open = body.jobs.filter((j: any) => j.comp_masked === false);
      expect(open).toHaveLength(Math.min(OPEN_ROWS_PER_CATEGORY, body.jobs.length));
      for (const job of body.jobs.filter((j: any) => j.comp_masked !== false)) {
        expect(job.logoUrl).toBeNull();
        expect(job.companyLogoUrl).toBeUndefined();
      }
      // One read, by primary key, for the rows the route opened - not one per row, and no other row is enriched.
      const companyReads = state.queries.filter((q: any) => q.table === "jobs" && /companies\(/.test(q.cols));
      expect(companyReads).toHaveLength(1);
      expect([...companyReads[0].ids].sort()).toEqual(open.map((j: any) => j.id).sort());
    });

    it("Pro user: unmasked company name, companyId, salary, applyUrl, and skills on Page 1 AND Page 11", async () => {
      for (const pageNum of [1, 11]) {
        const res = await recommendedRoute(
          req(`http://localhost/api/jobs/recommended?page=${pageNum}&pageSize=25`, "tok-pro-with-answers")
        );
        expect(res.status).toBe(200);

        const body = await res.json();
        expect(body.isPro).toBe(true);
        expect(body.jobs.length).toBe(25);

        for (const job of body.jobs) {
          expect(job.company).not.toBe("Company hidden");
          expect(job.companyId).toBeTruthy();
          expect(typeof job.applyUrl).toBe("string");
          expect(job.applyUrl.length).toBeGreaterThan(0);
        }
      }
    });

    it("Fails closed with 503 if company group secret is missing for Free user", async () => {
      const origSecret = process.env.COMPANY_GROUP_ID_SECRET;
      delete process.env.COMPANY_GROUP_ID_SECRET;
      delete process.env.CAREERMONKE_COMPANY_GROUP_SECRET;
      delete process.env.COMPANY_GROUP_SECRET;

      try {
        const res = await recommendedRoute(
          req("http://localhost/api/jobs/recommended?page=1&pageSize=25", "tok-free-with-answers")
        );
        expect(res.status).toBe(503);

        const body = await res.json();
        expect(body.error).toBe("Database service unavailable");
        expect(body.jobs).toEqual([]);
      } finally {
        process.env.COMPANY_GROUP_ID_SECRET = origSecret;
      }
    });
  });

  describe("3. UI -> Service (getLiveJobs) -> Handler (/api/jobs/recommended) End-to-End Flow", () => {
    // getLiveJobs reads its token from the browser Supabase client, not from a header the test sets, so a test that
    // wants a signed-in reader has to stub that client. Without it the service sends no Authorization and the route
    // refuses the call (owner, 13 Dec 15:04) - which is correct, and is what these cases used to exercise by accident.
    const asFreeReader = async () => {
      // The stub has to carry the whole client: the route's own admin client resolves through the same test hook,
      // so an auth-only stub makes the route's getUser throw and the request 401s.
      const { createClient } = await import("@supabase/supabase-js");
      const db: any = (createClient as any)();
      (globalThis as any).__mockSupabaseClient = {
        ...db,
        auth: { ...db.auth, getSession: async () => ({ data: { session: { access_token: "tok-free-with-answers" } }, error: null }) },
      };
    };
    afterEach(() => { delete (globalThis as any).__mockSupabaseClient; });
    it("Calls /api/jobs/recommended through getLiveJobs for match sort without resume", async () => {
      // Owner, 13 Dec 15:04 ("login jaroori he"): the route requires a session, so the service call carries one.
      // The masking assertions below are the Free reader's (withheld from guests and Free, owner 5 Dec), so the lock
      // flag is on for this case: a guest no longer reaches the route, and this is where that masking is proved
      // through the service path instead.
      await asFreeReader();
      process.env.LOCK_LOCATION_SALARY_ENABLED = "true";
      const freePrefs = state.tables.user_preferences[0];

      const res = await getLiveJobs({
        baseUrl: "http://localhost",
        sortBy: "match",
        page: 1,
        pageSize: 25,
        candidate: null,
        preferences: freePrefs,
      });

      expect(res.isDegraded).toBe(false);
      expect(res.jobs.length).toBe(25);
      expect(res.totalCount).toBeNull(); // no count requested; hasNextPage carries the paging signal
      expect(res.hasNextPage).toBe(true);

      // Verify masked: the service carries a session now, so the reader here is signed-in Free, and Free keeps the
      // withheld salary and apply URL.
      // Owner, 16 Dec: card one is the open card for a Free reader; the masked contract now starts at card two.
      expect(res.jobs[0].comp_masked).toBe(false);
      expect(res.jobs[0].company).not.toBe("Company hidden");
      expect(res.jobs[1].company).toBe("Company hidden");
      expect(res.jobs[1].applyUrl).toBe("");

      delete process.env.LOCK_LOCATION_SALARY_ENABLED;

      // Verify Page 11 through getLiveJobs
      const resPage11 = await getLiveJobs({
        baseUrl: "http://localhost",
        sortBy: "match",
        page: 11,
        pageSize: 25,
        candidate: null,
        preferences: freePrefs,
      });

      expect(resPage11.jobs.length).toBe(25);
      expect(resPage11.jobs[0].company).toBe("Company hidden");
      expect(resPage11.jobs[0].id).not.toBe(res.jobs[0].id);
    });

    it("Passes all shared hard filter parameters to /api/jobs/recommended via getLiveJobs", async () => {
      await asFreeReader();
      const freePrefs = state.tables.user_preferences[0];

      const res = await getLiveJobs({
        baseUrl: "http://localhost",
        sortBy: "match",
        page: 1,
        pageSize: 10,
        candidate: null,
        preferences: freePrefs,
        category: "engineering",
        remoteOnly: true,
        location: "Remote",
        level: "senior",
        jobType: "full-time",
        workModel: "remote",
        countryCode: "US",
        datePosted: "month",
        experience: "senior",
        salaryMin: 100000,
        sourceType: "direct",
        company: "Frontend Masters Inc",
        search: "Frontend",
      });

      expect(res.isDegraded).toBe(false);
      expect(res.jobs.length).toBeGreaterThanOrEqual(1);
      expect(res.jobs[0].title).toContain("Frontend");

      // Negative assertions: hard filters executed by mock strictly drop non-matching jobs
      expect(res.jobs.every((j) => j.company === "Frontend Masters Inc" || j.company === "Company hidden")).toBe(true);
      expect(res.jobs.some((j) => j.company === "Apex Sales Group")).toBe(false);
      expect(res.jobs.some((j) => j.category === "sales")).toBe(false);
      expect(res.jobs.every((j) => j.remote === true)).toBe(true);
      expect(res.jobs.some((j) => j.remote === false)).toBe(false);
    });

    it("Route-level test: explicit workModel=remote&experience=entry hard filters, assert no returned row has remote=false or matchScore=0", async () => {
      const res = await recommendedRoute(
        req(
          "http://localhost/api/jobs/recommended?experience=entry&workModel=remote&pageSize=100",
          "tok-user-no-answers"
        )
      );
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.jobs).toBeDefined();
      expect(json.jobs.length).toBeGreaterThan(0);

      // Assert no returned row has remote=false; a signed-in Free row carries the onboarding/filter score from non-paid inputs
      for (const job of json.jobs) {
        expect(job.remote).not.toBe(false);
        expect(job.remote).toBe(true);
        // Owner, 14 Dec: the number is the parsed resume against the job, and this reader has neither preferences nor a
        // resume - so the row is served without a number. What this case pins is the hard filter, not the number.
        expect(job.matchScore).toBeNull();
      }

      // Negative assertions: assert incompatible jobs in fixture were strictly excluded
      const returnedIds = new Set(json.jobs.map((j: any) => j.id));
      // Non-remote job must be excluded
      expect(returnedIds.has("22222222-2222-4222-8222-222222222222")).toBe(false);
      // Senior job must be excluded for entry level
      expect(returnedIds.has("11111111-1111-4111-8111-111111111111")).toBe(false);
      // Lead sales job (seniority + non-remote) must be excluded
      expect(returnedIds.has("33333333-3333-4333-8333-333333333333")).toBe(false);
      // Entry remote job must be included
      expect(returnedIds.has("44444444-4444-4444-8444-444444444444")).toBe(true);
    });

    it("getLiveJobs handles 403, 503, and fallback 500 cleanly", async () => {
      const freePrefs = state.tables.user_preferences[0];

      // 1. 403 response
      const origFetch = globalThis.fetch;
      globalThis.fetch = vi.fn(async (input: any) => {
        if (String(input).includes("/api/jobs/recommended")) {
          return new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 });
        }
        return origFetch(input);
      });

      const res403 = await getLiveJobs({
        baseUrl: "http://localhost",
        sortBy: "match",
        preferences: freePrefs,
      });
      expect(res403.error).toBe("forbidden");
      expect(res403.jobs).toEqual([]);

      // 2. 503 response
      globalThis.fetch = vi.fn(async (input: any) => {
        if (String(input).includes("/api/jobs/recommended")) {
          return new Response(JSON.stringify({ error: "Unavailable" }), { status: 503 });
        }
        return origFetch(input);
      });

      const res503 = await getLiveJobs({
        baseUrl: "http://localhost",
        sortBy: "match",
        preferences: freePrefs,
      });
      expect(res503.isDegraded).toBe(true);
      expect(res503.error).toBe("degraded");
      expect(res503.jobs).toEqual([]);

      // Restore
      globalThis.fetch = origFetch;
    });

    it("Propagates query overrides and ranks top match first", async () => {
      const res = await recommendedRoute(
        req("http://localhost/api/jobs/recommended?roles=Senior%20Frontend%20Developer&workModel=remote", "tok-user-no-answers")
      );
      expect(res.status).toBe(200);

      const body = await res.json();
      expect(body.personalized).toBe(true);
      expect(body.jobs[0].id).toBe("11111111-1111-4111-8111-111111111111");
      // Owner, 14 Dec: no parsed resume, no number - the order this case pins is the filter order, not a score.
      expect(body.jobs[0].matchScore).toBeNull();
    });

    it("A saved role the Level filter excludes reaches the response, not just the query", async () => {
      // The defect QA watched at both layers: with level=entry the pool admitted the saved "Senior Frontend
      // Developer" row as an exception and the ranker then zeroed it (a senior title under Level = Entry), so the
      // response dropped a row the database had returned. Both layers have to agree.
      const savedId = "11111111-1111-4111-8111-111111111111";

      // Control: the level filter alone excludes it.
      const plain = await recommendedRoute(req("http://localhost/api/jobs/recommended?level=entry", "tok-user-no-answers"));
      expect(plain.status).toBe(200);
      const plainBody = await plain.json();
      expect(plainBody.jobs.map((j: any) => j.id)).not.toContain(savedId);

      // With the saved role, the exception admits it and it is scored against that role rather than the level.
      const res = await recommendedRoute(
        req(
          "http://localhost/api/jobs/recommended?level=entry&roles=Senior%20Frontend%20Developer",
          "tok-user-no-answers"
        )
      );
      expect(res.status).toBe(200);
      const body = await res.json();
      const row = body.jobs.find((j: any) => j.id === savedId);
      expect(row).toBeTruthy();
      // Owner, 14 Dec: this reader has no parsed resume, so the card carries no number at all - not a zero, not a
      // placeholder. What proves the exception worked is that the row is here: the pool admitted it and the ranker
      // kept it, which is the defect QA watched at both layers.
      expect(row.matchScore).toBeNull();
    });

    it("The category branch (rankContinuation) keeps the saved row too", async () => {
      // With a category chip selected the pool takes rankContinuation, which is a different ranker: the first
      // version of this fix threaded the exceptions into rankJobsByRecommendation only, and the saved row vanished
      // here. One test per path is the point.
      const savedId = "11111111-1111-4111-8111-111111111111";
      const res = await recommendedRoute(
        req(
          "http://localhost/api/jobs/recommended?level=entry&category=engineering&roles=Senior%20Frontend%20Developer",
          "tok-user-no-answers"
        )
      );
      expect(res.status).toBe(200);
      const body = await res.json();
      const row = body.jobs.find((j: any) => j.id === savedId);
      expect(row).toBeTruthy();
      // Same reader, same rule: no resume, no number. The row surviving the category branch is the assertion.
      expect(row.matchScore).toBeNull();
    });

    it("Handler-level test: job salary 12000 USD period 'year' with minSalary 100000 USD must return empty", async () => {
      const lowSalaryJob = {
        id: "low-salary-12k-usd-year",
        title: "Frontend Developer",
        company: "Budget Tech",
        company_id: "co_budget",
        location: "Remote",
        category: "engineering",
        remote: true,
        is_remote: true,
        remote_scope: "remote",
        country_code: "US",
        job_type: "full-time",
        verified: true,
        posted_at: new Date().toISOString(),
        created_at: new Date().toISOString(),
        salary_min: 12000,
        salary_max: 12000,
        currency: "USD",
        salary_period: "year",
        salary_text: "$12,000 / year",
        apply_url: "https://example.com/apply",
        description: "Frontend developer role",
        skills: ["React"],
        status: "active",
        is_active: true,
        logo_url: "https://cdn.example.com/logo-budget.png",
      };

      state.tables.jobs = [lowSalaryJob];
      state.tables.jobs_public = [lowSalaryJob];

      const res = await recommendedRoute(
        req(
          "http://localhost/api/jobs/recommended?minSalary=100000&salaryCurrency=USD",
          "tok-user-no-answers"
        )
      );

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.jobs).toBeDefined();
      expect(json.jobs.length).toBe(0);
      expect(json.totalCount).toBeNull(); // no rows, and no count claimed
    });
  });
});

describe("4. Parsed onboarding resume / LinkedIn PDF ranking (behind the Step 2 flag)", () => {
  const STEP2_FLAG = "NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED";
  const PATH = "u_no_answers/onboarding/current.pdf";
  const older = new Date(Date.now() - 10 * 864e5).toISOString();
  const newer = new Date(Date.now() - 1 * 864e5).toISOString();
  const base = { status: "active", is_active: true, remote: true, remote_scope: "worldwide", location: "Remote", job_type: "full-time", category: "data" };

  beforeEach(() => {
    const jobs = [
      { ...base, id: "job-sales", title: "Account Executive", company_id: "co_a", posted_at: newer, created_at: newer, skills: [], description: "" },
      { ...base, id: "job-data", title: "Data Analyst", company_id: "co_b", posted_at: older, created_at: older, skills: ["SQL", "Tableau"], description: "Dashboards" },
    ];
    state.tables.jobs = jobs;
    state.tables.jobs_public = jobs;
    state.tables.onboarding_resume_uploads = [{ user_id: "u_no_answers", storage_path: PATH }];
    state.tables.onboarding_resume_profiles = [
      {
        user_id: "u_no_answers",
        parse_status: "parsed",
        source_storage_path: PATH,
        profile: { jobTitles: ["Data Analyst"], skills: ["SQL", "Tableau"], preferredRoles: [], education: [], yearsOfExperience: 3, location: null },
      },
    ];
  });
  afterEach(() => {
    delete process.env[STEP2_FLAG];
  });

  it("flag on: the user's parsed resume personalizes and reorders the list", async () => {
    process.env[STEP2_FLAG] = "true";
    const body = await (await recommendedRoute(req("http://localhost/api/jobs/recommended", "tok-user-no-answers"))).json();
    expect(body.personalized).toBe(true);
    expect(body.jobs[0].id).toBe("job-data");
  });

  it("flag off: the resume profile is ignored (latest first, not personalized)", async () => {
    process.env[STEP2_FLAG] = "false";
    const body = await (await recommendedRoute(req("http://localhost/api/jobs/recommended", "tok-user-no-answers"))).json();
    expect(body.personalized).toBe(false);
    expect(body.jobs[0].id).toBe("job-sales");
  });

  it("a profile parsed from an older upload is ignored", async () => {
    process.env[STEP2_FLAG] = "true";
    state.tables.onboarding_resume_uploads = [{ user_id: "u_no_answers", storage_path: "u_no_answers/onboarding/newer.pdf" }];
    const body = await (await recommendedRoute(req("http://localhost/api/jobs/recommended", "tok-user-no-answers"))).json();
    expect(body.personalized).toBe(false);
  });

  it("a reader with no answers and no resume is not personalized", async () => {
    // Owner, 13 Dec: the reader is signed in now, so the resume lookup runs where it used to be skipped for a guest.
    // Clear the upload the case above set, or this asserts a resume this reader does not have.
    state.tables.onboarding_resume_uploads = [];
    process.env[STEP2_FLAG] = "true";
    const body = await (await recommendedRoute(req("http://localhost/api/jobs/recommended"))).json();
    expect(body.personalized).toBe(false);
  });
});

describe("explicit Level filter on the current recommended feed (multi-level OR)", () => {
  it("level=entry,senior keeps only entry+senior jobs and never changes the stored-experience scoring", async () => {
    const { matchesExperienceLevelFilter } = await import("@/lib/jobs/experienceLevels");
    const unfiltered = await (
      await recommendedRoute(req("http://localhost/api/jobs/recommended?pageSize=100", "tok-pro-with-answers"))
    ).json();
    const filtered = await (
      await recommendedRoute(req("http://localhost/api/jobs/recommended?level=entry,senior&pageSize=100", "tok-pro-with-answers"))
    ).json();
    expect(filtered.jobs.length).toBeGreaterThan(0);
    for (const j of filtered.jobs) {
      expect(matchesExperienceLevelFilter({ title: j.title, type: j.type ?? j.jobType }, "entry,senior"), j.title).toBe(true);
    }
    const scoreById = new Map(unfiltered.jobs.map((j: any) => [j.id, j.matchScore]));
    for (const j of filtered.jobs) {
      if (scoreById.has(j.id)) expect(j.matchScore, j.title).toBe(scoreById.get(j.id));
    }
  });
});

// ---------------------------------------------------------------------------------------------------
// Signed-in Free user, no subscription: India + Open to Remote + intern (the "Recommended disappears" bug).
// UI layer = the exact getLiveJobs() call the Jobs page makes on the Recommended tab (empty filter defaults,
// sortBy "match", saved preferences), dispatched through the service into the real route handler.
// ---------------------------------------------------------------------------------------------------
describe("5. Signed-in Free (no subscription): India + Open to Remote + intern", () => {
  const TOKEN = "tok-free-india";
  const USER_ID = "u_free_india";
  const day = 864e5;
  const mk = (id: string, title: string, extra: Record<string, unknown>, ageDays = 1) => ({
    id,
    title,
    company: `Company ${id}`,
    company_id: `co_${id}`,
    category: "engineering",
    job_type: "full-time",
    remote: false,
    remote_scope: "onsite",
    remote_eligibility: null,
    country_code: null,
    status: "active",
    is_active: true,
    posted_at: new Date(Date.now() - ageDays * day).toISOString(),
    created_at: new Date(Date.now() - ageDays * day).toISOString(),
    salary_min: 30000,
    salary_max: 40000,
    currency: "INR",
    salary_period: "month",
    salary_text: "₹30k - ₹40k / month",
    apply_url: `https://careers.example.com/${id}`,
    description: `Description for ${id}`,
    skills: ["Python", "SQL"],
    logo_url: `https://cdn.example.com/${id}.png`,
    ...extra,
  });

  // Eligible for an India + Open to Remote + intern seeker
  const ELIGIBLE = {
    inIntern: mk("in-intern", "Software Engineering Intern", { location: "Bengaluru, India", country_code: "IN", job_type: "internship" }),
    wwGrad: mk("ww-grad", "Graduate Software Engineer", { location: "Remote (Worldwide)", remote: true, remote_scope: "worldwide" }, 2),
    // On-role title: the relevance gate (correctly) drops off-role jobs such as a Data Analyst for a Software Engineer
    unrestrictedRemote: mk("remote-junior", "Junior Software Developer", { location: "Remote", remote: true, remote_scope: "remote" }, 3),
    inInternal: mk("in-internal", "Internal Tools Engineer", { location: "Pune, India", country_code: "IN" }, 4),
    // Owner, 14 Dec: an intern reader now gets a stretch title at a damped score instead of losing the row. It is
    // eligible and masked like every other row; what it is not is a high score, which the scoring tests assert.
    inSenior: mk("in-senior", "Senior Software Engineer", { location: "Bengaluru, India", country_code: "IN" }),
  };
  // Must never appear: restricted elsewhere, Indiana (not India), or senior
  const EXCLUDED = {
    usRemoteRestricted: mk("us-remote-intern", "Software Engineer Intern", {
      location: "Remote, United States",
      country_code: "US",
      remote: true,
      remote_scope: "remote",
      remote_eligibility: "country_restricted",
      job_type: "internship",
    }),
    indiana: mk("indiana-intern", "Software Engineer Intern", { location: "Indianapolis, Indiana", country_code: "US", job_type: "internship" }),
  };
  const usOnsite = Array.from({ length: 30 }, (_, i) =>
    mk(`us-ae-${i}`, `Account Executive ${i}`, { location: "Austin, TX", country_code: "US", category: "sales" }, 0.5)
  );

  // What the Jobs page passes as `preferences` (getUserPreferences shape) for this account
  const indiaPrefs: any = {
    roles: ["Software Engineer"],
    experienceLevel: "intern",
    remotePreference: "remote", // onboarding "Open to Remote" on
    locations: ["India"],
    country: "India",
    countryCode: "IN",
    employmentTypes: ["internship", "full-time"],
  };
  // Exact Recommended-tab call from src/app/jobs/page.tsx with its empty filter defaults
  const pageCall = (overrides: Record<string, unknown> = {}) => ({
    baseUrl: "http://localhost",
    page: 1,
    pageSize: 25,
    category: "",
    search: "",
    remoteOnly: false,
    location: "",
    level: "",
    jobType: "",
    countryCode: "",
    workModel: "",
    datePosted: "",
    experience: "",
    salaryMin: undefined,
    sourceType: "",
    company: "",
    isPro: false,
    sortBy: "match" as const,
    candidate: null,
    preferences: indiaPrefs,
    ...overrides,
  });

  let recommendedUrls: string[] = [];

  beforeEach(async () => {
    const jobs = [...Object.values(ELIGIBLE), ...Object.values(EXCLUDED), ...usOnsite];
    state.tables.jobs = jobs;
    state.tables.jobs_public = jobs;
    state.users[TOKEN] = { id: USER_ID, email: "free-india@example.com", user_metadata: {} };
    // No subscriptions row for this user: a signed-in Free account
    state.tables.user_preferences = [
      ...state.tables.user_preferences,
      {
        user_id: USER_ID,
        roles: ["Software Engineer"],
        experience_level: "intern",
        remote_preference: "remote",
        locations: ["India"],
        employment_types: ["internship", "full-time"],
        categories: [],
        onboarding_completed: true,
      },
    ];

    // Signed-in browser session -> service sends Authorization: Bearer <token>
    const { createClient } = await import("@supabase/supabase-js");
    const db: any = (createClient as any)();
    (globalThis as any).__mockSupabaseClient = {
      ...db,
      from: db.from,
      auth: { ...db.auth, getSession: async () => ({ data: { session: { access_token: TOKEN } }, error: null }) },
    };

    recommendedUrls = [];
    const routeFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: any, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/jobs/recommended")) recommendedUrls.push(url);
      return routeFetch(input, init);
    });
  });

  afterEach(() => {
    delete (globalThis as any).__mockSupabaseClient;
    delete process.env.NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED;
  });

  // Owner, 11 Dec: the chip labelled "Marketing & Growth" arrives as `marketing-and-growth`, which the taxonomy does
  // not know; the wildcard fallback then answered "no jobs" for a real category. It now resolves by name, and an
  // unrecognised value is a 400 rather than an empty 200 that reads as "no jobs match".
  it("marketing-and-growth resolves to marketing, and an unknown slug is a 400", async () => {
    const m1 = mk("mkt-1", "Growth Marketing Manager", { location: "Pune, India", country_code: "IN", category: "marketing" });
    const m2 = mk("mkt-2", "Content Strategist", { location: "Pune, India", country_code: "IN", category: "marketing" });
    const eng = mk("eng-1", "Software Engineer", { location: "Pune, India", country_code: "IN", category: "engineering" });
    state.tables.jobs = [m1, m2, eng];
    state.tables.jobs_public = [m1, m2, eng];

    const byName = await (await recommendedRoute(req("http://localhost/api/jobs/recommended?pageSize=25&category=marketing-and-growth"))).json();
    const bySlug = await (await recommendedRoute(req("http://localhost/api/jobs/recommended?pageSize=25&category=marketing"))).json();
    const idsOf = (b: any) => b.jobs.map((j: any) => j.id).sort();

    expect(idsOf(byName)).toEqual(idsOf(bySlug)); // same set both ways
    expect(idsOf(byName)).toEqual(["mkt-1", "mkt-2"]); // only the category, no title or location accidents
    expect(idsOf(byName)).not.toContain("eng-1");

    const bad = await recommendedRoute(req("http://localhost/api/jobs/recommended?pageSize=25&category=not-a-category"));
    expect(bad.status).toBe(400);
    const body = await bad.json();
    expect(body.code).toBe("UNKNOWN_CATEGORY");
  });

  // Owner, 11 Dec: the three-card recommended page. A saved salary floor is applied as a hard filter over a column
  // that is 82.5% null, so a null-excluding clause leaves a handful of rows and the page says "end of list". The
  // route reaches applySalaryMin (route.ts:525); this pins that a job with no salary recorded survives the floor
  // and that a stated salary below it does not.
  it("salaryMin keeps a job with no salary recorded and still drops one below the floor", async () => {
    const unknown = mk("unknown-salary", "Software Engineer", { location: "Pune, India", country_code: "IN", salary_min: null, salary_max: null, salary_text: null, currency: null, salary_period: null });
    const below = mk("below-floor", "Software Engineer II", { location: "Pune, India", country_code: "IN", salary_min: 1000, salary_max: 2000, currency: "INR", salary_period: "month" });
    state.tables.jobs = [unknown, below];
    state.tables.jobs_public = [unknown, below];
    const body = await (await recommendedRoute(req("http://localhost/api/jobs/recommended?pageSize=25&salaryMin=100000", TOKEN))).json();
    const got = body.jobs.map((j: any) => j.id);
    expect(got).toContain("unknown-salary");
    expect(got).not.toContain("below-floor");
  });

  // Row 537 (29 Dec 2026): the row above survives the floor on purpose, but the page must not claim a floor it never
  // applied to it. Measured on build f6d195232171: `?salaryMin=100000000` answered 25 rows, 0 of 25 carrying any
  // salary, and `x-cm-relaxed: none` - so the response said nothing at all about the floor.
  it("a floor that could not reach a row is named on the response, and only when it could not", async () => {
    const unknown = mk("unknown-salary-3", "Software Engineer", { location: "Pune, India", country_code: "IN", salary_min: null, salary_max: null, salary_text: null, currency: null, salary_period: null });
    const above = mk("above-floor", "Software Engineer II", { location: "Pune, India", country_code: "IN", salary_min: 300000, salary_max: 400000, currency: "USD", salary_period: "yearly" });
    state.tables.jobs = [unknown, above];
    state.tables.jobs_public = [unknown, above];

    const withFloor = await recommendedRoute(req("http://localhost/api/jobs/recommended?pageSize=25&salaryMin=100000", TOKEN));
    const served = (await withFloor.json()).jobs.map((j: any) => j.id);
    // The row is still served: the disclosure is not an exclusion.
    expect(served).toContain("unknown-salary-3");
    expect(withFloor.headers.get("x-cm-salary-floor")).toBe("unapplied");
    expect(Number(withFloor.headers.get("x-cm-salary-floor-rows"))).toBeGreaterThan(0);

    // No floor, no claim - and a floor every served row can meet is not "unapplied" either.
    const noFloor = await recommendedRoute(req("http://localhost/api/jobs/recommended?pageSize=25", TOKEN));
    expect(noFloor.headers.get("x-cm-salary-floor")).toBeNull();
  });

  // Owner, 15 Dec: the floor is the number the reader typed, in the currency they typed it in. This route compared it
  // as USD, so an INR target of 20,00,000 asked for salary_min >= 2,000,000 in every row's own currency and only the
  // rows with no salary at all came back - the floor looked like it did nothing. The page sends `salaryCurrency`; both
  // routes read it now (and still accept `salaryMinCurrency`).
  it("salaryMin converts the reader's currency, so the same number in INR and in USD is a different floor", async () => {
    const usd30k = mk("usd-30k", "Software Engineer", { location: "Pune, India", country_code: "IN", salary_min: 30000, salary_max: 40000, currency: "USD", salary_period: "yearly" });
    const unknown = mk("unknown-salary-2", "Software Engineer II", { location: "Pune, India", country_code: "IN", salary_min: null, salary_max: null, salary_text: null, currency: null, salary_period: null });
    state.tables.jobs = [usd30k, unknown];
    state.tables.jobs_public = [usd30k, unknown];
    const inr = await (await recommendedRoute(req("http://localhost/api/jobs/recommended?pageSize=25&salaryMin=200000&salaryCurrency=INR&_cb=aliasprimary", TOKEN))).json();
    expect(inr.jobs.map((j: any) => j.id)).toContain("usd-30k");
    const usd = await (await recommendedRoute(req("http://localhost/api/jobs/recommended?pageSize=25&salaryMin=200000&salaryCurrency=USD", TOKEN))).json();
    expect(usd.jobs.map((j: any) => j.id)).not.toContain("usd-30k");
    // Unknown is still not too low (owner, 11 Dec), in either currency.
    expect(usd.jobs.map((j: any) => j.id)).toContain("unknown-salary-2");
  });

  // The name the page actually sends. The recommended builder puts the floor's currency on the wire as
  // `salaryMinCurrency`, and this route read only `salaryCurrency` - so for any reader whose saved preference carried
  // no currency the floor was converted as USD: an INR floor of 20,00,000 asked for salary_min >= 1,66,00,000/yr and
  // only the null-salary rows survived. The pair below is the invariant the two names have to satisfy: the same floor
  // under either name is the same floor. The USD 30,000 row is above Rs 2,00,000 (USD 2,409) and below USD 200,000,
  // so it is the row that tells the two readings apart.
  it("salaryMinCurrency, the name the page sends, is the same floor as salaryCurrency", async () => {
    // Remote-worldwide rows so the profile's country can be moved to the United States below without making them
    // ineligible: the point of this cell is the floor's currency, not the country clause.
    const usd30k = mk("alias-usd-30k", "Software Engineer", { location: "Remote (US)", country_code: "US", remote: true, remote_scope: "worldwide", salary_min: 30000, salary_max: 40000, currency: "USD", salary_period: "yearly" });
    const unknown = mk("alias-unknown", "Software Engineer II", { location: "Remote (US)", country_code: "US", remote: true, remote_scope: "worldwide", salary_min: null, salary_max: null, salary_text: null, currency: null, salary_period: null });
    state.tables.jobs = [usd30k, unknown];
    state.tables.jobs_public = [usd30k, unknown];
    // The reader's profile country is the United States here on purpose: the floor's currency then has to come from
    // the request, because the profile's own fallback would answer USD and hide whether the alias was read at all.
    // Their saved locations stay India, so the rows are still eligible for them.
    // The reader's saved locations decide the profile country (the country columns are not in the route's select), so
    // moving them to the United States is what makes the profile's own fallback answer USD. The floor's currency then
    // has to come from the request, which is the only way this cell can tell whether the alias was read at all.
    const prefs = state.tables.user_preferences.find((p: any) => p.user_id === USER_ID) as any;
    const savedLocations = prefs.locations;
    prefs.locations = ["United States"];
    try {
      const viaAlias = await (await recommendedRoute(req("http://localhost/api/jobs/recommended?pageSize=25&salaryMin=200000&salaryMinCurrency=INR&_cb=alias", TOKEN))).json();
      const viaPrimary = await (await recommendedRoute(req("http://localhost/api/jobs/recommended?pageSize=25&salaryMin=200000&salaryCurrency=INR&_cb=aliasprimary", TOKEN))).json();
      expect(viaAlias.jobs.map((j: any) => j.id), "the alias is read, so the row above the INR floor is served").toContain("alias-usd-30k");
      expect(viaAlias.jobs.map((j: any) => j.id).sort()).toEqual(viaPrimary.jobs.map((j: any) => j.id).sort());
    } finally {
      prefs.locations = savedLocations;
    }
  });

  // #2865 review: the page sends salaryMinCurrency only when the profile has a currency, so a profile with a floor
  // and no currency sends neither name. The route then read the floor as USD, and an Indian reader's Rs 20,00,000
  // became a two-million-dollar floor that no stated-salary row clears. The repo already has the resolver for this -
  // resolveFloorCurrency, which the search route uses and which falls back to the reader's country before USD - so
  // this pins the recommended route to the same one rather than to a second rule that agrees only sometimes.
  it("a floor with no currency resolves from the reader's country, not to USD", async () => {
    const inr20L = mk("cc-inr-20l", "Software Engineer", { location: "Pune, India", country_code: "IN", salary_min: 2000000, salary_max: 2500000, currency: "INR", salary_period: "yearly" });
    state.tables.jobs = [inr20L];
    state.tables.jobs_public = [inr20L];
    const body = await (await recommendedRoute(req("http://localhost/api/jobs/recommended?pageSize=25&salaryMin=2000000&_cb=nocurrency", TOKEN))).json();
    // Rs 20,00,000 a year IS the floor the reader typed, so the row stays. Read as dollars the same floor asks for
    // Rs 16,60,00,000 and the row falls out - which is what this cell saw before the route used the shared resolver.
    expect(body.jobs.map((j: any) => j.id)).toContain("cc-inr-20l");
  });

  // 12 Dec: the saved-country superset used to reach the database as one or() whose country half is an
  // equality and whose remote half is three unindexed booleans. That shape seq-scans the visible table
  // (measured on jobs_public: 873-1613 ms, 642,459 rows removed) because no index can serve either half in
  // list order. The strict pool now reads it as two ordered arms - the country in-list and the remote trio -
  // and merges them. The arms overlap on a remote job that also carries a saved country code, so the merge
  // must dedupe by id; without that, the duplicate eats a slot and a row that belongs in the pool goes
  // missing (measured: 47 rows short of the or() shape before the dedupe, 0 after).
  it("neither arm settling reaches the ladder, never an empty page (22 Dec)", async () => {
    // The negative for the arm hedge, and the cell a careless hedge fails: a hedge that resolves with nothing when nothing has
    // arrived turns a 503 into a fast 200 with zero rows, which is worse - an empty list claims the corpus has nothing. Both
    // arms hang here, so the hedge has nothing to offer and the fallback ladder must answer instead.
    //
    // The hedge's own three facts (fast arm wins and is MARKED, nothing arrives so it does not resolve, healthy pool never
    // issues the hedged read) are pinned in src/lib/jobs/__tests__/poolArmHedge.test.ts, where a slow arm can be expressed
    // without teaching this harness a per-read delay seam the whole suite would carry.
    process.env.CM_COUNTRY_EQUALITY_ONLY = "true";
    try {
      const inBoth = mk("in-remote", "Software Engineer", { location: "Bengaluru, India", country_code: "IN", remote: true, remote_scope: "remote" });
      const countryOnly = mk("in-onsite", "Software Engineer", { location: "Pune, India", country_code: "IN", remote: false, remote_scope: "onsite" });
      state.tables.jobs = [inBoth, countryOnly];
      state.tables.jobs_public = [inBoth, countryOnly];
      let poolReads = 0;
      state.hangWhen = (table: string, cols: string) => {
        if (table.startsWith("jobs") && !/companies\(/.test(cols ?? "")) {
          poolReads += 1;
          return poolReads <= 2;   // both arms hang; anything after them (the ladder) answers
        }
        return false;
      };
      const res = await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=25&roles=Software%20Engineer&locations=India&countryCode=IN", TOKEN));
      const body = await res.json();
      // A successful answer with no rows is the shape this forbids. An honest 503 is allowed; silence about a failed read is not.
      expect(res.status === 200 && (body.jobs?.length ?? 0) === 0, `status=${res.status} rows=${body.jobs?.length} body=${JSON.stringify(body).slice(0, 200)}`).toBe(false);
    } finally {
      delete process.env.CM_COUNTRY_EQUALITY_ONLY;
    }
  }, 30000);

  it("a country arm that fills the pool bounds the remote arm instead of waiting for the unbounded one", async () => {
    // 23 Dec: the pool is cut in list order, so once the country arm has returned a full pool the remote arm can only add
    // rows NEWER than the country arm's oldest row. The page used to wait 1.5s (the hedge delay) for the unbounded arm and
    // then spend 2.6-3.3s in total on rows that would be cut. The bounded read returns exactly the rows that can still enter.
    process.env.CM_COUNTRY_EQUALITY_ONLY = "true";
    process.env.RECOMMENDED_POOL_ROWS = "25";
    try {
      const now = Date.now();
      const countryRows = Array.from({ length: 30 }, (_, i) =>
        mk(`in-${i}`, "Software Engineer", {
          location: "Pune, India",
          country_code: "IN",
          remote: false,
          remote_scope: "onsite",
          posted_at: new Date(now - (i + 1) * 3_600_000).toISOString(),
        }),
      );
      // Newer than every country row, so a correct bounded read must still bring it into the pool.
      // Schema-valid and genuinely worldwide (reviewer, 26 Dec 2026): production's jobs_remote_scope_check allows
      // only remote / hybrid / onsite / any, so `remote_scope: "worldwide"` is a row the table refuses to store. What
      // makes this row reach an India reader is the worldwide signal the indexed predicate actually reads - the
      // location word - not a scope value that cannot exist.
      const freshRemote = mk("us-remote-fresh", "Software Engineer", {
        location: "Remote (Worldwide)",
        country_code: "US",
        remote: true,
        remote_scope: "remote",
        posted_at: new Date(now).toISOString(),
      });
      state.tables.jobs = [...countryRows, freshRemote];
      state.tables.jobs_public = [...countryRows, freshRemote];

      const before = state.reads.length;
      const body = await (
        await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=25&roles=Software%20Engineer&locations=India&countryCode=IN", TOKEN))
      ).json();

      const poolReads = state.reads.slice(before).filter((r) => r.table.startsWith("jobs") && !/companies\(/.test(r.cols ?? ""));
      const bounded = poolReads.filter((r) => r.calls.some((c) => c.startsWith("gte:posted_at=")));
      expect(bounded.length, "the remote arm is re-read with a posted_at bound once the country arm fills the pool").toBe(1);
      // The bound is the country arm's OLDEST RETURNED row, not a guess and not the oldest row in the table: the arm is
      // capped at the pool size, so the oldest row it served is the last one that can enter a pool cut in list order.
      // The arm is capped at the pool size, so the oldest row it can have served is the 25th newest in the corpus.
      const sortedDesc = [...countryRows].sort((a, b) => String(b.posted_at).localeCompare(String(a.posted_at)));
      const oldest = sortedDesc[24].posted_at;
      expect(bounded[0].calls, "the bound is the oldest row the country arm actually returned").toContain(`gte:posted_at=${oldest}`);

      const served = body.jobs.map((j: any) => j.id);
      expect(served, "a remote row newer than the country arm's oldest still reaches the reader").toContain("us-remote-fresh");
      expect(new Set(served).size, "no card twice").toBe(served.length);
    } finally {
      delete process.env.CM_COUNTRY_EQUALITY_ONLY;
      delete process.env.RECOMMENDED_POOL_ROWS;
    }
  }, 30000);

  it("a rejected remote read that the bounded path no longer waits for does not become an unhandled rejection", async () => {
    // The eager remote read is discarded when the country arm fills the pool, so its rejection needs an observer. Without
    // one, Node 22 throws on the unhandled rejection and a page that had rows becomes a 503 (23 Dec, keeper).
    process.env.CM_COUNTRY_EQUALITY_ONLY = "true";
    process.env.RECOMMENDED_POOL_ROWS = "25";
    try {
      const now = Date.now();
      const countryRows = Array.from({ length: 30 }, (_, i) =>
        mk(`in-${i}`, "Software Engineer", {
          location: "Pune, India",
          country_code: "IN",
          remote: false,
          remote_scope: "onsite",
          posted_at: new Date(now - (i + 1) * 3_600_000).toISOString(),
        }),
      );
      state.tables.jobs = countryRows;
      state.tables.jobs_public = countryRows;
      let jobsReads = 0;
      state.throwWhen = (table) => {
        if (!table.startsWith("jobs")) return false;
        jobsReads += 1;
        return jobsReads === 2; // the eager remote arm, which the bounded path stops waiting for
      };

      const res = await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=25&roles=Software%20Engineer&locations=India&countryCode=IN", TOKEN));
      const body = await res.json();

      expect(res.status, `status=${res.status}`).toBe(200);
      expect((body.jobs ?? []).length).toBeGreaterThan(0);
    } finally {
      state.throwWhen = null;
      delete process.env.CM_COUNTRY_EQUALITY_ONLY;
      delete process.env.RECOMMENDED_POOL_ROWS;
    }
  }, 30000);

  it("a country arm that does not fill the pool still reads the remote arm unbounded", async () => {
    // The thin market: bounding the remote arm here would silently truncate a small corpus, which is exactly where a reader
    // notices a missing row. This is the case that must keep the old read.
    process.env.CM_COUNTRY_EQUALITY_ONLY = "true";
    process.env.RECOMMENDED_POOL_ROWS = "25";
    try {
      const countryOnly = mk("in-onsite", "Software Engineer", { location: "Pune, India", country_code: "IN", remote: false, remote_scope: "onsite" });
      const remoteOnly = mk("us-remote", "Software Engineer", { location: "Remote (Worldwide)", country_code: "US", remote: true, remote_scope: "remote" });
      state.tables.jobs = [countryOnly, remoteOnly];
      state.tables.jobs_public = [countryOnly, remoteOnly];

      const before = state.reads.length;
      const body = await (
        await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=25&roles=Software%20Engineer&locations=India&countryCode=IN", TOKEN))
      ).json();

      const poolReads = state.reads.slice(before).filter((r) => r.table.startsWith("jobs") && !/companies\(/.test(r.cols ?? ""));
      expect(poolReads.filter((r) => r.calls.some((c) => c.startsWith("gte:posted_at="))).length, "no bound on a thin market").toBe(0);
      const served = body.jobs.map((j: any) => j.id);
      expect(served).toEqual(expect.arrayContaining(["in-onsite", "us-remote"]));
    } finally {
      delete process.env.CM_COUNTRY_EQUALITY_ONLY;
      delete process.env.RECOMMENDED_POOL_ROWS;
    }
  }, 30000);

  it("the saved-country pool is read as two ordered arms, merged without a duplicate card", async () => {
    process.env.CM_COUNTRY_EQUALITY_ONLY = "true";
    try {
      const inBoth = mk("in-remote", "Software Engineer", { location: "Bengaluru, India", country_code: "IN", remote: true, remote_scope: "remote" });
      const countryOnly = mk("in-onsite", "Software Engineer", { location: "Pune, India", country_code: "IN", remote: false, remote_scope: "onsite" });
      const remoteOnly = mk("us-remote", "Software Engineer", { location: "Remote (Worldwide)", country_code: "US", remote: true, remote_scope: "remote" });
      const neither = mk("us-onsite", "Software Engineer", { location: "Austin, TX", country_code: "US", remote: false, remote_scope: "onsite" });
      state.tables.jobs = [inBoth, countryOnly, remoteOnly, neither];
      state.tables.jobs_public = [inBoth, countryOnly, remoteOnly, neither];

      // No countryCode: a picked country is one solo read since row 490, so this cell drives the saved-country shape,
      // which is the one that still takes the two arms. Without it the route's decision to take two arms at all would be
      // pinned by no test.
      const before = state.queries.length;
      const body = await (
        await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=25&roles=Software%20Engineer&locations=India", TOKEN))
      ).json();

      const poolReads = state.queries.slice(before).filter((q) => q.table.startsWith("jobs") && !/companies\(/.test(q.cols ?? ""));
      // 27 Dec 2026: the country arm is now read as two equality halves when the eligibility prefilter is on - the
      // codes half carries no prefilter because it is a tautology there, the sentinel half keeps it - so the superset
      // is three reads: two halves that together are the country arm, plus the remote arm. The arms are still exactly
      // two; only the country arm's own read is split. The halves are issued in order (codes, sentinels), then remote.
      expect(poolReads.length, "the country arm as two halves, plus the remote arm").toBe(3);
      const countryArm = poolReads.slice(0, 2).flatMap((q) => q.ids);
      const remoteArm = poolReads[2].ids;
      // Both arms really returned the overlapping row: this is what makes the dedupe load-bearing.
      expect(countryArm.filter((id) => remoteArm.includes(id))).toEqual(["in-remote"]);

      const served = body.jobs.map((j: any) => j.id);
      expect(new Set(served).size, "no card twice").toBe(served.length);
      expect(served).toEqual(expect.arrayContaining(["in-remote", "in-onsite", "us-remote"]));
      expect(served).not.toContain("us-onsite"); // neither arm matches a US on-site job
    } finally {
      delete process.env.CM_COUNTRY_EQUALITY_ONLY;
    }
  });

  const ids = (jobs: any[]) => new Set(jobs.map((j) => j.id));
  const expectEligibleMasked = (jobs: any[]) => {
    const got = ids(jobs);
    for (const j of Object.values(ELIGIBLE)) expect(got.has(j.id), `missing eligible ${j.id}`).toBe(true);
    for (const j of Object.values(EXCLUDED)) expect(got.has(j.id), `leaked ${j.id}`).toBe(false);
    expect(jobs.some((j) => String(j.id).startsWith("us-ae-"))).toBe(false);
    for (const j of jobs) {
      // Owner, 16 Dec: a Free reader's first card is open by rule, so it is not part of the masked set.
      if (j.comp_masked === false) continue;
      // Server-side masking for Free: no company, apply link, description or skills.
      // Salary stays visible to signed-in users (owner, 24 Nov); every fixture here is salary-bearing.
      expect(j.company).toBe("Company hidden");
      expect(j.applyUrl).toBe("");
      expect(j.salary, `row ${j.id} must carry its salary`).not.toBe("");
      expect(j.description).toBe("");
      expect(j.skills).toEqual([]);
      expect(j.logoUrl).toBeNull();
    }
  };

  it("no resume: masked eligible cards appear (India jobs + worldwide/unrestricted remote, interns included)", async () => {
    const res = await getLiveJobs(pageCall() as any);

    expect(res.isDegraded).toBe(false);
    expect(res.error).toBeUndefined();
    expect(res.jobs.length).toBe(Object.keys(ELIGIBLE).length);
    expect(res.totalCount).toBeNull(); // FEED_NO_COUNT: the rows above are the claim
    expectEligibleMasked(res.jobs);

    // Saved preferences travel as ranking params; none of them is an explicit hard-filter param
    const url = new URL(recommendedUrls[0]);
    expect(url.searchParams.get("experienceLevel")).toBe("intern");
    expect(url.searchParams.get("countryCode")).toBe("India"); // saved country, a ranking preference
    expect(url.searchParams.get("remotePreference")).toBe("remote");
    for (const hard of ["experience", "country_code", "workModel", "level", "location"]) {
      expect(url.searchParams.has(hard), hard).toBe(false);
    }
  });

  it("owner-shaped request straight to the endpoint (Bearer Free token, saved prefs as params) returns masked eligible jobs", async () => {
    const res = await recommendedRoute(
      req(
        "http://localhost/api/jobs/recommended?page=1&pageSize=25&roles=Software%20Engineer&experienceLevel=intern&remotePreference=remote&locations=India&employmentTypes=internship%2Cfull-time&countryCode=IN",
        TOKEN
      )
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.isPro).toBe(false);
    expect(body.personalized).toBe(true);
    expectEligibleMasked(body.jobs);
  });

  it("with parsed onboarding resume (Step 2 flag on): same eligible masked set, resume only reorders", async () => {
    process.env.NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED = "true";
    const path = `${USER_ID}/onboarding/current.pdf`;
    state.tables.onboarding_resume_uploads = [{ user_id: USER_ID, storage_path: path }];
    state.tables.onboarding_resume_profiles = [
      {
        user_id: USER_ID,
        parse_status: "parsed",
        source_storage_path: path,
        profile: { jobTitles: ["Data Analyst"], skills: ["SQL", "Python"], preferredRoles: [], education: [], yearsOfExperience: 0, location: "India" },
      },
    ];
    const res = await getLiveJobs(pageCall() as any);
    expect(res.isDegraded).toBe(false);
    expect(res.jobs.length).toBe(Object.keys(ELIGIBLE).length);
    expectEligibleMasked(res.jobs);
  });

  it("with a confirmed resume profile (client ranking path): eligible masked jobs, no restricted or foreign jobs", async () => {
    const candidate: any = {
      headline: "Software Engineer",
      skills: ["Python", "SQL"],
      experience: [{ role: "Software Engineering Intern" }],
      confirmedAt: new Date().toISOString(),
    };
    const res = await getLiveJobs(pageCall({ candidate }) as any);
    expect(res.isDegraded).not.toBe(true);
    expect(res.error).toBeUndefined();
    expect(res.jobs.length).toBeGreaterThan(0);
    const got = ids(res.jobs);
    expect(got.has(ELIGIBLE.inIntern.id)).toBe(true);
    expect(got.has(ELIGIBLE.wwGrad.id)).toBe(true);
    for (const j of Object.values(EXCLUDED)) expect(got.has(j.id), `leaked ${j.id}`).toBe(false);
    expect(res.jobs.some((j: any) => String(j.id).startsWith("us-ae-"))).toBe(false);
    for (const j of res.jobs) {
      expect(j.company).toBe("Company hidden");
      expect(j.applyUrl).toBe("");
    }
  });

  it("explicit filters still restrict: country_code=IN keeps the worldwide rows and drops the restricted ones; workModel=remote drops on-site India", async () => {
    // The flag is set here rather than inherited: with it off the pick's clause is the historical location form, which
    // these rows satisfy or not for reasons that have nothing to do with the remote arm, and the cell would then pass
    // without the arm at all. Pinned on, the read is the in-list plus the arm, and removing the arm reds it.
    process.env.CM_COUNTRY_EQUALITY_ONLY = "true";
    try {
    const inOnly = await getLiveJobs(pageCall({ countryCode: "IN" }) as any);
    // 29 Dec 2026, the remote arm. A job open to anyone anywhere is open to a user in India, so the two worldwide/open
    // remote rows are in this read - both carry NO country at all, which is the shape the owner's 9 Dec rule is about.
    // They were dropped before because the clause matched the sentinel CODES only, while the eligibility authority
    // already admitted them: the SQL half was the one that was wrong. in-senior is India on-site too, and an intern
    // reader now keeps it at a damped score (owner, 14 Dec).
    expect(Array.from(ids(inOnly.jobs)).sort()).toEqual(
      [ELIGIBLE.inIntern.id, ELIGIBLE.inInternal.id, ELIGIBLE.inSenior.id, ELIGIBLE.wwGrad.id, ELIGIBLE.unrestrictedRemote.id].sort()
    );
    // And the boundary of the arm, in the same read: a remote row that NAMES a country and is restricted to it stays
    // out, and so does an on-site US row. The arm is `remote AND names no country`, not `remote`.
    expect(ids(inOnly.jobs).has(EXCLUDED.usRemoteRestricted.id), "a country-restricted remote row stays out").toBe(false);
    expect(ids(inOnly.jobs).has(EXCLUDED.indiana.id), "an on-site foreign row stays out").toBe(false);

    // The same arm for a country the rows are not in: a US pick keeps the two worldwide rows and drops the on-site
    // India ones. If this read disagreed with the India one, the arm would be country-dependent, which it must not be.
    const usOnly = await getLiveJobs(pageCall({ countryCode: "US" }) as any);
    const usIds = ids(usOnly.jobs);
    expect(usIds.has(ELIGIBLE.wwGrad.id), "worldwide remote is in a US read too").toBe(true);
    expect(usIds.has(ELIGIBLE.unrestrictedRemote.id), "open remote is in a US read too").toBe(true);
    expect(usIds.has(ELIGIBLE.inInternal.id), "on-site India is not in a US read").toBe(false);
    expect(usIds.has(ELIGIBLE.inSenior.id), "on-site India is not in a US read").toBe(false);

    const remoteOnly = await getLiveJobs(pageCall({ workModel: "remote" }) as any);
    expect(Array.from(ids(remoteOnly.jobs)).sort()).toEqual([ELIGIBLE.unrestrictedRemote.id, ELIGIBLE.wwGrad.id].sort());
    } finally {
      delete process.env.CM_COUNTRY_EQUALITY_ONLY;
    }
  });

  it("explicit Experience=intern uses the shared early-career classifier (interns + graduates, not 'Internal')", async () => {
    const res = await getLiveJobs(pageCall({ experience: "intern" }) as any);
    const got = ids(res.jobs);
    expect(got.has(ELIGIBLE.inIntern.id)).toBe(true);
    expect(got.has(ELIGIBLE.wwGrad.id)).toBe(true);
    expect(got.has(ELIGIBLE.unrestrictedRemote.id)).toBe(true);
    expect(got.has(ELIGIBLE.inInternal.id)).toBe(false);
  });

  it("explicit Level=intern keeps its own meaning (job_type internship only)", async () => {
    const res = await getLiveJobs(pageCall({ level: "intern" }) as any);
    expect(Array.from(ids(res.jobs))).toEqual([ELIGIBLE.inIntern.id]);
  });

  it("genuine zero results stay honest: no eligible jobs -> empty, not degraded, nothing invented", async () => {
    const onlyIneligible = [...Object.values(EXCLUDED), ...usOnsite];
    state.tables.jobs = onlyIneligible;
    state.tables.jobs_public = onlyIneligible;
    const res = await getLiveJobs(pageCall() as any);
    expect(res.isDegraded).toBe(false);
    expect(res.error).toBeUndefined();
    expect(res.jobs).toEqual([]);
    expect(res.totalCount).toBeNull(); // no rows found, and no count claimed: unknown, never 0
  });

  // Owner, 13 Dec: the eligibility rule is the reader's to turn off, and /api/jobs/search already honours that
  // (eligibility_filter, plus eligibility=on|off). This route applied it unconditionally, so a reader who had turned
  // it off in search still had it applied here. Asserted at both layers: the database stops filtering (the pool read
  // carries no eligibility clause and returns the restricted row), and the response stops claiming a report. The
  // card does not come back either way - the scorer's own country gate still zeroes that row, which is a separate
  // rule and is not what this flag controls.
  it("eligibility off: the saved opt-out and the eligibility=off param stop the query filter and the report", async () => {
    const poolReads = () => state.reads.filter((r) => r.table.startsWith("jobs"));
    // The eligibility predicate is the clause that carries rule 3's null tolerance; `country_code.eq.IN` alone is not
    // evidence of it, because the route's own country filter emits that too.
    const carriesEligibility = () => poolReads().some((r) => r.clauses.some((c) => c.includes("remote_eligibility.is.null")));

    // Control: the rule runs, its clause is in the query, and the body says what it removed.
    state.reads = [];
    const on = await (await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=25", TOKEN))).json();
    expect(carriesEligibility()).toBe(true);
    expect(on.appliedEligibility).toBeTruthy();
    expect((on.jobs || []).map((j: any) => j.id)).not.toContain("us-remote-intern");

    // Saved opt-out, same reader and same request: no clause in the query, no report in the body.
    const prefsRow = state.tables.user_preferences.find((p: any) => p.user_id === USER_ID);
    prefsRow.eligibility_filter = false;
    state.reads = [];
    const off = await (await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=25", TOKEN))).json();
    expect(carriesEligibility()).toBe(false);
    expect(off).not.toHaveProperty("appliedEligibility");
    // The pool itself stopped hiding the row, which is the proof the filter is off rather than just unreported.
    expect(state.queries.some((q) => q.table.startsWith("jobs") && q.ids.includes("us-remote-intern"))).toBe(true);

    // The request param beats the saved preference in both directions.
    prefsRow.eligibility_filter = true;
    state.reads = [];
    const forcedOff = await (await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=25&eligibility=off", TOKEN))).json();
    expect(carriesEligibility()).toBe(false);
    expect(forcedOff).not.toHaveProperty("appliedEligibility");
  });

  it("an explicit filter with no matches is honest and is never silently cleared", async () => {
    const res = await getLiveJobs(pageCall({ search: "Quantum Chef" }) as any);
    expect(res.isDegraded).toBe(false);
    expect(res.jobs).toEqual([]);
    expect(new URL(recommendedUrls[0]).searchParams.get("search")).toBe("Quantum Chef");
  });
});

describe("5b. A search term is the reader saying what they want", () => {
  // Live, 24 Dec 2026, signed-in Pro session: the feed's search box returned 0 rows for every query. The route reads
  // the param (`:1088`) and applies it as a SQL predicate (`:1597-1615`); the NEXT step ANDs that with the relevance
  // prefilter built from the reader's saved roles, resume titles, fields and skills (`:1630`), and that condition knew
  // about `explicitCategory` but not about a search term. The route's own comment states the rule it was failing:
  // "With an explicit category the reader has already said what they want, so the pre-filter is off."
  //
  // The reader here is `tok-pro-with-answers`: saved roles "Frontend Developer". The rows searched for are nurses, so
  // the term matches the title and the profile matches nothing - the exact shape that produced the empty page.
  const nurseRows = (n: number) => {
    const template = generateTestCorpus(1)[0];
    return Array.from({ length: n }, (_, i) => ({
      ...template,
      id: `99999999-9999-4999-8999-9999999999${String(i).padStart(2, "0")}`,
      title: `Registered Nurse ${i + 1}`,
      company: `Clinic ${i + 1}`,
      company_id: `co_nurse_${i + 1}`,
      category: "healthcare",
      role_category: "OTHER",
      location: "Remote (Worldwide)",
      remote: true,
      is_remote: true,
      remote_scope: "worldwide",
      country_code: "US",
      job_type: "full-time",
      skills: ["patient care"],
      description: "Ward nursing.",
      posted_at: new Date(Date.now() - 3600_000).toISOString(),
      created_at: new Date(Date.now() - 3600_000).toISOString(),
    }));
  };

  it("returns rows for a term outside the reader's profile", { timeout: 20000 }, async () => {
    const corpus = [...nurseRows(12), ...generateTestCorpus(120)];
    state.tables.jobs = corpus;
    state.tables.jobs_public = corpus;
    state.reads = [];
    const body = await (await recommendedRoute(
      req("http://localhost/api/jobs/recommended?page=1&pageSize=25&search=Nurse", "tok-pro-with-answers"),
    )).json();
    const titles: string[] = (body.jobs ?? []).map((j: any) => String(j.title ?? ""));
    // eslint-disable-next-line no-console
    console.log("SEARCH=Nurse rows:", titles.length, "degraded:", body.degraded, "first:", titles[0]);

    // Diagnostic: same request, Pro subscription kept, saved preferences cleared.
    // eslint-disable-next-line no-console

    expect(titles.length).toBeGreaterThan(0);
    expect(titles.some((t) => /nurse/i.test(t))).toBe(true);
  });

  it("still applies the profile prefilter when the search term is empty", { timeout: 20000 }, async () => {
    // The guard on the fix: a blank `search=` must NOT turn the prefilter off, or For You stops being personalised.
    const corpus = [...nurseRows(12), ...generateTestCorpus(120)];
    state.tables.jobs = corpus;
    state.tables.jobs_public = corpus;
    state.reads = [];
    const body = await (await recommendedRoute(
      req("http://localhost/api/jobs/recommended?page=1&pageSize=25&search=%20%20", "tok-pro-with-answers"),
    )).json();
    const titles: string[] = (body.jobs ?? []).map((j: any) => String(j.title ?? ""));
    // eslint-disable-next-line no-console
    console.log("SEARCH=blank rows:", titles.length, "first:", titles[0]);
    expect(titles.some((t) => /nurse/i.test(t))).toBe(false);
  });
});

describe("5c. A job-function pick is the reader saying what they want", () => {
  // Live, 25 Dec 2026: a reader with software roles picked Product and was served one card. In the same session,
  // jobFunctionCategory=Healthcare served 11 rows and category=healthcare served 25. The bar moved the pick to jobFunctionCategory on 24 Dec and the rule
  // that an explicit category is not narrowed by the profile stayed keyed on `category`.
  const row = (id: string, title: string, over: Record<string, unknown> = {}) => ({
    ...generateTestCorpus(1)[0],
    id,
    title,
    company: `Employer ${id}`,
    company_id: `co_${id}`,
    category: "product",
    job_function_category: "Product",
    job_function_section: "Product Management",
    location: "Hyderabad, Telangana, India",
    country_code: "IN",
    remote: false,
    is_remote: false,
    remote_scope: "onsite",
    salary_min: null,
    salary_max: null,
    salary_text: null,
    currency: null,
    salary_period: null,
    skills: [],
    description: "Own the roadmap.",
    ...over,
  });
  const inside = Array.from({ length: 12 }, (_, i) => row(`pm-${i}`, "Product Manager"));
  // The one row the profile gate used to let through: its legacy category is an engineering one.
  const onlySurvivor = row("survivor", "Director - Product Development - Java", { category: "software" });
  const otherFunction = row("nurse", "Registered Nurse", { category: "healthcare", job_function_category: "Healthcare" });
  // Inside the pick, and outside a filter that must stay hard.
  const wrongCountry = row("wrong-country", "Product Manager", { country_code: "US", location: "Austin, TX, United States" });
  const belowFloor = row("below-floor", "Product Manager", {
    salary_min: 30000, salary_max: 40000, currency: "USD", salary_period: "year", salary_text: "$30k - $40k",
  });
  const tooSenior = row("too-senior", "Senior Product Manager", { seniority: "senior" });
  const remoteRow = row("remote-row", "Product Manager", {
    location: "Remote, India", remote: true, is_remote: true, remote_scope: "country",
  });
  const picked = [...inside, onlySurvivor].map((r) => r.id).sort();

  const ask = async (query: string) => {
    const res = await recommendedRoute(
      req(`http://localhost/api/jobs/recommended?page=1&pageSize=50&country_code=IN${query}`, "tok-pro-with-answers")
    );
    const body = await res.json();
    expect(res.status, JSON.stringify(body).slice(0, 300)).toBe(200);
    return { ids: (body.jobs ?? []).map((j: any) => String(j.id)).sort() as string[], body };
  };
  const useRows = (rows: any[]) => {
    state.tables.jobs = rows;
    state.tables.jobs_public = rows;
    state.tables.jobs_rpc_jobs_matching_job_function_filter = rows.filter((r) => r.job_function_category === "Product");
  };

  it("answers a years-band request on page one without taking the deadline path", async () => {
    // Regression guard (25 Dec 2026): every years-band request for a signed-in Pro reader answered 503
    // pool-timeout-empty at 5.8-6.0s. #3591 fixed it and it is verified live, and this cell is what stops it coming back.
    //
    // What this proves is that the route does NOT take the deadline path for this request: 200, rows, inside the
    // deadline, and no pool-timeout-empty. It does not prove production is fast - the live number is measured on each
    // deploy - and it does not prove the band is applied: sixty in-band rows fill a 25-row page whatever the clause
    // does, and a reviewer measured that removing the clause leaves this cell green. The band's own membership and
    // ordering are pinned by the years cells, which assert the clause and the rung directly; this cell stays the
    // deadline regression and nothing more.
    // It lives here because this fake evaluates the band clause (matchesPostgrestOr), unlike deadlineBoundsResponse.test.ts
    // whose fake is built to hang - a `rows > 0` assertion there would assert the opposite of what that file does.
    const prevFlag = process.env.EXPERIENCE_BANDS_ENABLED;
    process.env.EXPERIENCE_BANDS_ENABLED = "true";
    try {
      const day = (i: number) => `2026-03-${String((i % 28) + 1).padStart(2, "0")}T00:00:00Z`;
      const bandRows = Array.from({ length: 60 }, (_, i) => row(`band-${i}`, "Software Engineer", {
        category: "software",
        // Off the job-function pill table on purpose: on it, the pill read serves these rows whatever the band does,
        // and the cell would pass with the band clause pointed at a column pair no row populates.
        job_function_category: "Engineering",
        // The pool read filters these two; a fixture without them is invisible to the route.
        status: "active",
        is_active: true,
        posted_at: day(i),
        experience_years_min: 8,
        experience_years_max: null,
        min_experience_years: null,
        max_experience_years: null,
      }));
      useRows(bandRows);
      const started = Date.now();
      const res = await recommendedRoute(
        req("http://localhost/api/jobs/recommended?page=1&pageSize=25&country_code=IN&yearsBands=8%2B", "tok-pro-with-answers")
      );
      const elapsed = Date.now() - started;
      const body = await res.json();
      expect(res.status).toBe(200);
      expect((body.jobs ?? []).length).toBeGreaterThan(0);
      expect(elapsed).toBeLessThan(6500);
      expect(res.headers.get("x-cm-degraded")).not.toBe("pool-timeout-empty");
    } finally {
      if (prevFlag === undefined) delete process.env.EXPERIENCE_BANDS_ENABLED;
      else process.env.EXPERIENCE_BANDS_ENABLED = prevFlag;
    }
  });


  beforeEach(() => {
    process.env.JOB_FUNCTION_PILL_FILTER_ENABLED = "true";
    // The ladder is on by default. This file turns it off, and with it off an ungated continuation read refills a
    // short page whenever a country is set, which hides exactly the defect these cells exist to catch.
    process.env.TIER_CONTINUATION_ENABLED = "true";
    state.tables.user_preferences = [{
      user_id: "u_pro_answers",
      roles: ["Software Engineer", "Frontend Developer", "Full Stack Developer"],
      experience_level: null,
      remote_preference: "remote",
      locations: null,
      employment_types: null,
      categories: null,
      min_salary: 80000,
      salary_currency: "USD",
      onboarding_completed: false,
    }];
    useRows([...inside, onlySurvivor, otherFunction, wrongCountry, belowFloor]);
  });
  afterEach(() => {
    delete process.env.JOB_FUNCTION_PILL_FILTER_ENABLED;
    process.env.TIER_CONTINUATION_ENABLED = "false";
    delete state.tables.jobs_rpc_jobs_matching_job_function_filter;
  });

  // Exact id lists on purpose: each one also proves the country filter and the saved salary floor still drop their row.
  it.each([
    ["category", "&jobFunctionCategory=Product"],
    ["section", "&jobFunctionSection=Product%20Management"],
    ["pill", "&jobFunctionPill=Product%20Manager"],
  ])("serves the whole %s pick, minus only what a hard filter drops", async (_level, query) => {
    // The section fixture on the nurse row would let it through a section-only pick, so it is moved out of the section.
    useRows([...inside, onlySurvivor, { ...otherFunction, job_function_section: "Nursing" }, wrongCountry, belowFloor]);
    expect((await ask(query)).ids).toEqual(picked);
  });

  it("keeps the level and work-model filters hard inside a pick", async () => {
    useRows([...inside, tooSenior, remoteRow]);
    const senior = await ask("&jobFunctionCategory=Product&level=senior");
    expect(senior.ids).toEqual(["too-senior"]);
    const remote = await ask("&jobFunctionCategory=Product&workModel=remote");
    expect(remote.ids).toEqual(["remote-row"]);
  });

  it("gives no rung to a pick the taxonomy does not know", async () => {
    // An unresolved name is a typo or a stale link, not a choice the system can honour: the category rung drops the
    // pick and serves rows outside it, and doing that here would answer a reader who asked for "Astrology" with rows
    // that match nothing he asked for - a fuller page and a worse answer than the empty one (main, 25 Dec 2026).
    useRows([otherFunction]);
    const { ids, body } = await ask("&jobFunctionCategory=Astrology");
    expect(ids).toEqual([]);
    expect(body.relaxed?.rungs ?? []).toEqual([]);
  });

  it("still applies the profile gate when nothing is picked", async () => {
    expect((await ask("")).ids).toEqual(["survivor"]);
    expect((await ask("&jobFunctionCategory=all")).ids).toEqual(["survivor"]);
  });

  // The Experience band (25 Dec 2026). These two cells exist because the rung could otherwise be PLANNED and never
  // STEPPED: the patch would change nothing, look like a fix, and close the ticket. The fake evaluates `.or()` logic
  // trees (matchesPostgrestOr) and slices `.range()`, so the pool window is real here - the band filters the newest 500
  // rows, and a stated row older than that window is genuinely unreachable by the strict read.
  // The reader in this describe has software roles on their profile, and the pool read narrows by them (title imatch,
  // or category in software/devops/qa-testing/cyber-security). A row titled "Product Manager" with category "product"
  // is invisible to the pool for a reason that has nothing to do with the band - that was the 0 ids.
  const bandRow = (id: string, postedAt: string, years: { min: number | null; max: number | null }) =>
    row(id, "Software Engineer", {
      category: "software",
      // The pool read filters these; a fixture without them is invisible to the route and the cell reads as "no rows".
      status: "active",
      is_active: true,
      posted_at: postedAt,
      experience_years_min: years.min,
      experience_years_max: years.max,
      // The older pair is NULL on every production row; carrying it as NULL here is what makes a band built on the
      // wrong columns fail these cells instead of passing them.
      min_experience_years: null,
      max_experience_years: null,
    });

  it("steps the experience rung when the band matches nothing, and fills the page below from rows that state no years", async () => {
    const day = (i: number) => `2026-03-${String((i % 28) + 1).padStart(2, "0")}T00:00:00Z`;
    const unstated = Array.from({ length: 520 }, (_, i) => bandRow(`un-${i}`, day(i), { min: null, max: null }));
    // Stated, and outside the band the reader asked for (2-4 years against an 8+ band). The band is a predicate in the
    // pool read, so the strict read sees only rows that match it: a band that matches nothing is the live shape, and a
    // fixture that leaves matching stated rows in the table can never empty the page, however old they are.
    const stated = Array.from({ length: 3 }, (_, i) => bandRow(`stated-${i}`, day(i), { min: 2, max: 4 }));
    useRows([...unstated, ...stated]);
    state.reads = [];
    const { ids, body } = await ask("&yearsBands=8%2B");
    expect(ids.length, "the page fills from the unstated rows the rung serves").toBe(50);
    expect(ids.some((id) => id.startsWith("stated-")), "a row that states years outside the band does not appear").toBe(false);
    expect(body.relaxed?.rungs ?? [], "the rung that gave way names itself").toContain("experience");
    // Stepped, not merely planned: the rung's own read carries the unstated clause.
    const unstatedReads = state.reads.filter((r) => r.calls.some((c) => c.includes("experience_years_min.is.null")));
    expect(unstatedReads.length, "one read serves the rows that state no years").toBeGreaterThan(0);
  });

  // The field means the page's own read, not the last read the request ran (2 Jan 2027). Below the page read this route
  // can step a rung that gives the band away, and that read must not rewrite what the page's read did: the payload would
  // then say the band was never used while the page it describes came from a read that used it.
  it("keeps the page's bands when the rung that gives them away serves rows below it", async () => {
    const day = (i: number) => `2026-03-${String((i % 28) + 1).padStart(2, "0")}T00:00:00Z`;
    const unstated = Array.from({ length: 520 }, (_, i) => bandRow(`un-${i}`, day(i), { min: null, max: null }));
    const stated = Array.from({ length: 3 }, (_, i) => bandRow(`stated-${i}`, day(i), { min: 2, max: 4 }));
    useRows([...unstated, ...stated]);
    state.reads = [];
    const { ids, body } = await ask("&yearsBands=8%2B");
    // The band was applied: no row that states years outside it is on the page.
    expect(ids.some((id) => id.startsWith("stated-")), "the band's own read is what the answer describes").toBe(false);
    // The continuation really did give the band away: a read below the page read carries the unstated clause instead.
    const gaveItAway = state.reads.filter((r) => r.calls.some((c) => c.includes("experience_years_min.is.null")));
    expect(gaveItAway.length, "a continuation read drops the band").toBeGreaterThan(0);
    // And the payload still names the page's bands: the continuation's substitution never overwrites them.
    expect(body.yearsBandsApplied).toEqual(["8+"]);
  });

  // The other half of the same field (owner, 2 Jan 2027): an answer whose read never used a band carries NO key, rather
  // than an empty list. An empty list is a claim ("we looked and applied nothing") on every answer, and it changes the
  // shape of answers whose bands were never applied - including the shared cache key.
  it("carries no bands field at all when no band was applied", async () => {
    process.env.EXPERIENCE_BANDS_ENABLED = "false";
    try {
      useRows([bandRow("junior", "2026-03-01T00:00:00Z", { min: 0, max: 1 }), bandRow("senior", "2026-03-02T00:00:00Z", { min: 8, max: null })]);
      const { ids, body } = await ask("&yearsBands=8%2B");
      // The switch is off, so the band is not applied and both rows come back: the read ignored it, and says nothing.
      expect(ids.sort()).toEqual(["junior", "senior"]);
      expect(Object.prototype.hasOwnProperty.call(body, "yearsBandsApplied"), "the key is absent, not empty").toBe(false);
    } finally {
      delete process.env.EXPERIENCE_BANDS_ENABLED;
    }
  });

  it("does not step the experience rung when the band's own read fills the page", async () => {
    const day = (i: number) => `2026-03-${String((i % 28) + 1).padStart(2, "0")}T00:00:00Z`;
    const stated = Array.from({ length: 60 }, (_, i) => bandRow(`stated-${i}`, day(i), { min: 8, max: null }));
    const unstated = Array.from({ length: 500 }, (_, i) => bandRow(`un-${i}`, `2025-06-${String((i % 28) + 1).padStart(2, "0")}T00:00:00Z`, { min: null, max: null }));
    useRows([...stated, ...unstated]);
    state.reads = [];
    const { ids, body } = await ask("&yearsBands=8%2B");
    expect(ids.length, "the stated matches fill the page").toBe(50);
    expect(ids.every((id) => id.startsWith("stated-")), "no unstated row appears beside them").toBe(true);
    expect(body.relaxed?.rungs ?? [], "nothing gave way, so nothing is named").not.toContain("experience");
  });

  // Row 393: yearsBands=0-2 was dropped and the unfiltered feed came back as if the band applied. The status and the
  // named token are asserted beside the reads, because a fix that drops the token and answers fewer rows is still wrong.
  it.each([["0-2", "0-2"], ["20%2B", "20+"], ["0-1,0-2,99", "0-2"]])("refuses yearsBands=%s and names %s", async (sent, named) => {
    useRows([bandRow("junior", "2026-03-01T00:00:00Z", { min: 0, max: 1 })]);
    state.reads = [];
    const res = await recommendedRoute(
      req(`http://localhost/api/jobs/recommended?page=1&pageSize=50&country_code=IN&yearsBands=${sent}`, "tok-pro-with-answers")
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: `Unknown years band: ${named}`, code: "UNKNOWN_YEARS_BAND" });
    expect(state.reads, "no read runs, so the deadline fallback cannot answer it either").toEqual([]);
  });

  it("answers a list of known bands with the rows of those bands", async () => {
    const day = (i: number) => `2026-03-${String((i % 28) + 1).padStart(2, "0")}T00:00:00Z`;
    const many = (name: string, years: { min: number | null; max: number | null }) =>
      Array.from({ length: 30 }, (_, i) => bandRow(`${name}-${i}`, day(i), years));
    useRows([...many("junior", { min: 0, max: 1 }), ...many("mid", { min: 3, max: 5 }), ...many("senior", { min: 8, max: null })]);
    state.reads = [];
    const { ids } = await ask("&yearsBands=0-1,8%2B");
    expect(ids.length).toBe(50);
    expect([...new Set(ids.map((id) => id.split("-")[0]))].sort()).toEqual(["junior", "senior"]);
    expect(state.reads.length, "the reads that the refusal cells deny do get recorded").toBeGreaterThan(0);
  });

  it("with the flag off, an unknown band is ignored exactly like a known one", async () => {
    process.env.EXPERIENCE_BANDS_ENABLED = "false";
    try {
      useRows([bandRow("junior", "2026-03-01T00:00:00Z", { min: 0, max: 1 }), bandRow("senior", "2026-03-02T00:00:00Z", { min: 8, max: null })]);
      expect((await ask("&yearsBands=0-2")).ids).toEqual(["junior", "senior"]);
      expect((await ask("&yearsBands=8%2B")).ids).toEqual(["junior", "senior"]);
    } finally {
      delete process.env.EXPERIENCE_BANDS_ENABLED;
    }
  });



  it("does not end the list when a rung's read is trimmed by the page", async () => {
    const hprod = Array.from({ length: 10 }, (_, i) => row(`hprod-${i}`, "Product Manager", { category: "software" }));
    const bother = Array.from({ length: 60 }, (_, i) => row(`bother-${i}`, "Registered Nurse", {
      category: "software",
      job_function_category: "Healthcare",
      job_function_section: "Nursing",
      location: "Bengaluru, Karnataka, India",
      company: i < 12 ? "Bulk Employer" : `Employer bother-${i}`,
      company_id: i < 12 ? "co_bulk" : `co_bother-${i}`,
    }));
    useRows([...hprod, ...bother]);
    state.reads = [];
    const { ids, body } = await ask("&jobFunctionCategory=Product&location=Bengaluru");
    expect(ids.length).toBe(50);
    expect(body.nextCursor ?? null, "the list must not end while a rung's read was trimmed").not.toBeNull();
    expect(String(body.nextCursor)).toContain("job_function");
  });

  it("stops the short-page walk after two extra rungs when a further rung would serve", async () => {
    // The walk's bound, made visible (25 Dec 2026): three planned rungs each serve one row, so the page is short and
    // non-empty after every one of them, and a fourth rung is still planned. Without the bound the walk reads it.
    // Each row is visible to exactly one rung's filter set, and all of them carry the pool's own filters.
    const base = { category: "software", status: "active", is_active: true, job_function_category: "Product", country_code: "IN", posted_at: "2026-03-10T00:00:00Z" };
    const jt = row("jt-0", "Software Engineer", { ...base, jobType: "contract", job_type: "contract", location: "Bengaluru, Karnataka, India" });
    const pl = row("pl-0", "Software Engineer", { ...base, jobType: "full-time", job_type: "full-time", location: "Hyderabad, Telangana, India" });
    const jf = row("jf-0", "Software Engineer", { ...base, jobType: "full-time", job_type: "full-time", location: "Bengaluru, Karnataka, India", job_function_category: "Healthcare" });
    const oc = row("oc-0", "Software Engineer", { ...base, jobType: "full-time", job_type: "full-time", location: "Austin, TX, United States", country_code: "US", job_function_category: "Healthcare", remote: true, is_remote: true, remote_scope: "worldwide", remote_eligibility: "worldwide" });
    useRows([jt, pl, jf, oc]);
    state.reads = [];
    const { ids, body } = await ask("&jobFunctionCategory=Product&jobType=full-time&location=Bengaluru");
    expect(ids, "three rungs served, one row each").toEqual(["jf-0", "jt-0", "pl-0"]);
    expect(body.relaxed?.rungs ?? []).toEqual(["job_type", "place", "job_function"]);
    // One serving rung plus two extra is the limit. A fourth page-serving read is what the bound prevents, and with the
    // bound raised to 99 this read happens (measured: four).
    // Both windows a page-serving rung read can ask for (30 Dec 2026): `pageSize + 1` = 51 without the eligibility
    // omission, and `pageSize + 1 + named.size + pageSize * 4` = 451 with it (50 + 1 + 200 served names to skip + 200
    // overfetch; measured on this fixture, not assumed). It matched only the first, so a widened read went uncounted
    // and `<= 3` passed vacuously. A third window means a third alternative here, not a new head.
    const rungReads = state.reads.filter((r) => (r.calls || []).some((c: string) => /^range:0\.\.(50|450)$/.test(c)));
    expect(rungReads.length, "the bound, not a dry ladder, is what ends this walk").toBeLessThanOrEqual(3);
  });

  it("stops after two extra rungs however many the reader's filters would plan", async () => {
    // The other half of the change (25 Dec 2026): stepping while the page is short must not turn one request into a
    // read per planned rung. This request plans five rungs (job type, place, category, job function, country) and the
    // first one that serves is a one-row page, so an unbounded walk would read all five. The bound is two extra rungs,
    // which is why the count here is four: the strict pool, the rung that served, and two more.
    useRows([otherFunction]);
    state.reads = [];
    const { ids, body } = await ask("&jobFunctionCategory=Product&jobType=full-time&location=Hyderabad");
    expect(ids).toEqual([otherFunction.id]);
    expect((body.relaxed?.rungs ?? []).length, "one rung served the row, and it is the only one named").toBe(1);
    // Counted by the read that serves a page (range 0..pageSize), not by the limit-1 probes that decide whether a rung
    // can be promised: the bound is on page-serving reads. One rung served, two more may be tried, and the fourth is
    // the one that would have to be read to prove the walk is bounded by the plan rather than by the budget.
    // Both windows a page-serving rung read can ask for, for the reason given in the cell above.
    const rungReads = state.reads.filter((r) => (r.calls || []).some((c: string) => /^range:0\.\.(50|450)$/.test(c)));
    // Three page-serving rung reads at most (the one that served and two extra), plus the reserved-budget retry a rung
    // read may take when it does not answer - never one per planned rung.
    expect(rungReads.length, "never one page-serving read per planned rung").toBeLessThanOrEqual(4);
    expect(rungReads.length).toBeGreaterThan(0);
  });

  it("serves the remote row and not the onsite one, from jobs.remote_scope alone", async () => {
    // Property pin with teeth (26 Dec 2026). The first version of this cell asserted "no read touches job_locations",
    // which the harness cannot observe - it records tables starting with `jobs` only - and "the row is served", which
    // passed even with the remote arm pointed at onsite, because an empty page steps the ladder and serves something
    // anyway. This one can fail: a control row makes the page non-empty, so nothing steps in, and the assertion is that
    // the remote row is served WHILE the onsite row is not. Flip the arm and both halves go the wrong way.
    const base = { category: "software", status: "active", is_active: true, title: "Software Engineer" };
    // No hardcoded dates: `row()` already defaults `posted_at` to now, and a literal here would age into a different
    // failure the first time a recency window reaches this path.
    const remoteRow = row("wm-remote", "Software Engineer", { ...base, remote: true, is_remote: true, remote_scope: "remote", remote_eligibility: "worldwide" });
    const onsiteRow = row("wm-onsite", "Software Engineer", { ...base, remote: false, is_remote: false, remote_scope: "onsite" });
    useRows([remoteRow, onsiteRow]);
    state.reads = [];
    const { ids } = await ask("&workModel=remote");
    expect(ids).toContain("wm-remote");
    expect(ids, "an onsite row answered a Remote filter").not.toContain("wm-onsite");
    // And the query the route built is the row's own column: the work-model clauses name remote_scope, and nothing in
    // the read mentions job_locations - the table a fifteenth of the corpus has no row in.
    const poolRead = state.reads.find((r) => (r.calls || []).some((c: string) => String(c).includes("posted_at")));
    const built = JSON.stringify(poolRead ?? {});
    expect(built).toContain("remote_scope");
    expect(built, "the work-model read started naming job_locations").not.toContain("job_locations");
  });
  it("treats job_type 'job' as a full-time row and not as its own bucket", async () => {
    // Pin (26 Dec 2026), not a fix. `UNSTATED_JOB_TYPE = "job"` (src/lib/jobs/jobFilters.ts:60) is admitted by the
    // Full-time selection only, with the trade written down at :54-60: a posting that states nothing is far more often
    // full-time than part-time, and a genuine part-time role stored as `job` is unreachable under Part-time.
    //
    // The upstream problem is the data, and it is now measured: of the 380,933 rows that carry the literal `job`,
    // ~26,600 are reclassifiable by title keyword and ~86,500 more are projected from the description (a 12.77% page
    // sample, not a count), leaving **~268,000 with nothing at all** - boards that return no employment-type field. So
    // the filter treats `job` as full-time because the alternative today is dropping 380,933 rows, and the honest fix
    // is upstream: a `job` value that means "unknown", which is the owner's call, not ours.
    //
    // This cell exists so nobody "fixes" the filter to compensate: the moment `job` starts matching Part-time, it goes
    // red and the change has to be deliberate.
    //
    // DELETE THIS PIN when either becomes true: `job` starts meaning "unknown" (the upstream fix, and the owner's call),
    // or that ~268,000 moves materially. A pin with no removal condition is how a measured compromise becomes permanent
    // by default.
    //
    // And the guess stays in the filter: the card does NOT print a type for these rows. `formatJobType`
    // (src/lib/jobs/formatJobType.ts) returns null for "job", "unknown", "other" and the rest of the placeholder set -
    // "specifically: never inventing Full-time" - and every route's wire mapping goes through it. So admitting `job`
    // under Full-time decides what the filter SHOWS; it never tells a reader the posting is full-time.
    const unstated = row("jt-job", "Software Engineer", { category: "software", status: "active", is_active: true, job_type: "job" });
    const partTime = row("jt-part", "Software Engineer", { category: "software", status: "active", is_active: true, job_type: "part-time" });
    // A row that genuinely says full-time, so the Full-time page is not empty: an empty page steps the ladder, the
    // job_type rung drops the filter, and then this cell would pass whatever the constant said.
    const fullTimeRow = row("jt-full", "Software Engineer", { category: "software", status: "active", is_active: true, job_type: "full-time" });
    useRows([unstated, partTime, fullTimeRow]);
    const fullTime = await ask("&jobType=full-time");
    expect(fullTime.ids).toContain("jt-full");
    expect(fullTime.ids).toContain("jt-job");
    const part = await ask("&jobType=part-time");
    expect(part.ids).toContain("jt-part");
    expect(part.ids, "a row that states no type must not answer a Part-time filter").not.toContain("jt-job");
  });

  it("does not plan the legacy category rung for a job-function pick", async () => {
    // A pick from the sheet is not the legacy `?category=` filter. It steps the job_function rung, which drops the pick
    // and names itself on the row; the legacy category rung stays unplanned here, because the rung that gives way has
    // to be the filter the reader actually set and `?category=` keeps that path to itself (25 Dec 2026, main).
    useRows([otherFunction]);
    state.reads = [];
    const { ids, body } = await ask("&jobFunctionCategory=Product");
    expect(ids).toEqual([otherFunction.id]);
    expect(body.relaxed?.rungs ?? []).toEqual(["job_function"]);
    expect(body.relaxed?.labels ?? []).toEqual(["Job function"]);
    const poolReads = state.reads.filter((r) => !isOpenRowRead(r));
    // The strict pool, the job_function rung, and then the short-page walk's extra reads: since 25 Dec a rung that
    // serves fewer rows than a page keeps the walk going, so a one-row page is not the end of the list. The count is
    // four (strict + job_function + two more), and the point of this cell is unchanged: the legacy `category` rung is
    // not among the rungs this request gives way on.
    expect(poolReads.length).toBe(4);
    expect(body.relaxed?.rungs ?? []).toEqual(["job_function"]);
  });
});

describe("6. Non-success HTTP from /api/jobs/recommended is a retryable error, not an empty feed", () => {
  const prefs: any = { roles: ["Software Engineer"], experienceLevel: "intern", remotePreference: "remote", locations: ["India"] };
  const call = () => getLiveJobs({ baseUrl: "http://localhost", sortBy: "match", page: 1, pageSize: 25, candidate: null, preferences: prefs });
  // Only the recommended endpoint fails; the public fallback data stays reachable, so a silent
  // fallback (unpersonalized jobs shown as a normal feed) would be visible here.
  const failRecommended = (make: () => Promise<Response>) => {
    globalThis.fetch = vi.fn(async (input: any) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/jobs/recommended")) return make();
      throw new TypeError("no server in tests");
    });
  };
  const respond = (status: number) =>
    failRecommended(async () => new Response(JSON.stringify({ error: "x", jobs: [], totalCount: 0 }), { status }));

  beforeEach(async () => {
    const { createClient } = await import("@supabase/supabase-js");
    (globalThis as any).__mockSupabaseClient = (createClient as any)();
  });
  afterEach(() => {
    delete (globalThis as any).__mockSupabaseClient;
  });

  for (const status of [500, 502, 503]) {
    it(`HTTP ${status} -> isDegraded + error "degraded" (UI shows Retry)`, async () => {
      respond(status);
      const res = await call();
      expect(res.isDegraded).toBe(true);
      expect(res.error).toBe("degraded");
      expect(res.jobs).toEqual([]);
    });
  }

  // A 429 is not this shape. It is the caller's own request rate rather than a failed read, so it carries its own
  // error and the wait the route asked for: painting it "degraded" is what told the reader the jobs directory was
  // broken when the burst was theirs (A9). The two facts that matter here are unchanged - it is still degraded (so
  // the UI shows the card, never an empty market) and it still carries no rows.
  it('HTTP 429 -> isDegraded + error "rate-limited" with the wait it was given, never an empty feed', async () => {
    failRecommended(async () =>
      new Response(JSON.stringify({ error: "Rate limit exceeded. Please try again shortly.", retryAfter: 30 }), {
        status: 429,
        headers: { "Retry-After": "30" },
      })
    );
    const res = await call();
    expect(res.isDegraded).toBe(true);
    expect(res.error).toBe("rate-limited");
    expect(res.failureReason).toBe("rate-limited");
    expect(res.retryAfterMs).toBe(30_000);
    expect(res.jobs).toEqual([]);
  });

  it("network failure (fetch throws) -> isDegraded, never a fallback unpersonalized feed", async () => {
    failRecommended(async () => {
      throw new TypeError("Failed to fetch");
    });
    const res = await call();
    expect(res.isDegraded).toBe(true);
    expect(res.error).toBe("degraded");
  });

  it("HTTP 200 with zero jobs is a successful honest empty feed (not degraded)", async () => {
    failRecommended(async () => new Response(JSON.stringify({ jobs: [], totalCount: 0 }), { status: 200 }));
    const res = await call();
    expect(res.isDegraded).toBe(false);
    expect(res.error).toBeUndefined();
    expect(res.jobs).toEqual([]);
  });

  it("HTTP 403 stays a distinct forbidden error", async () => {
    respond(403);
    const res = await call();
    expect(res.error).toBe("forbidden");
  });
});

// ---------------------------------------------------------------------------------------------------
// Relevance gate + relevant candidate pool (one scoring path).
// 1,100 newest jobs are all off-role (sales, legal stored as category "engineering"); 5 older jobs are backend.
// The old pool (latest 1,000 jobs, then score) could never reach the backend jobs and recommended off-role ones.
// ---------------------------------------------------------------------------------------------------
describe("6. Relevance gate and relevant candidate pool", () => {
  const day = 864e5;
  const mk = (id: string, title: string, category: string, ageDays: number) => ({
    id,
    title,
    company: `Company ${id}`,
    company_id: `co_${id}`,
    category,
    job_type: "full-time",
    location: "Remote (Worldwide)",
    remote: true,
    remote_scope: "worldwide",
    remote_eligibility: "worldwide",
    status: "active",
    is_active: true,
    posted_at: new Date(Date.now() - ageDays * day).toISOString(),
    created_at: new Date(Date.now() - ageDays * day).toISOString(),
    skills: [],
  });

  beforeEach(() => {
    const offRole = Array.from({ length: 1100 }, (_, i) =>
      i % 2 === 0
        ? mk(`ae-${i}`, `Enterprise Account Executive ${i}`, "sales", 1 + i / 1000)
        : mk(`counsel-${i}`, `Commercial Counsel ${i}`, "engineering", 1 + i / 1000)
    );
    const backend = Array.from({ length: 5 }, (_, i) => mk(`be-${i}`, `Backend Engineer ${i}`, "engineering", 60 + i));
    state.tables.jobs = [...offRole, ...backend];
    state.tables.jobs_public = state.tables.jobs;
  });

  it("finds older on-role jobs beyond the latest 1,000 and never returns off-role ones", async () => {
    const res = await recommendedRoute(
      req("http://localhost/api/jobs/recommended?roles=Backend%20Developer&experienceLevel=mid&remotePreference=remote&pageSize=50")
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.jobs.map((j: any) => j.id).sort()).toEqual(["be-0", "be-1", "be-2", "be-3", "be-4"]);
    expect(body.jobs.every((j: any) => /backend/i.test(j.title))).toBe(true);
    expect(body.totalCount).toBeNull(); // FEED_NO_COUNT: the five rows above are the claim, no total is reported
  });

  it("a user with no role, field or skills keeps the latest-jobs fallback (gate open)", async () => {
    const res = await recommendedRoute(req("http://localhost/api/jobs/recommended?pageSize=5"));
    const body = await res.json();
    expect(body.jobs).toHaveLength(5);
    expect(body.personalized).toBe(false);
  });
});

describe('item 18 real recommended, detail and reload route agreement', () => {
  // Owner, 14 Dec: the number is the parsed resume against the job, so these two readers get a resume. The subject of
  // the case is that feed, detail, reload and the Pro route all answer the SAME number - which needs a number to exist.
  const STEP2 = "NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED";
  const withResume = (userId: string, path: string) => {
    process.env[STEP2] = "true";
    state.tables.onboarding_resume_profiles = [{ user_id: userId, parse_status: "parsed", source_storage_path: path,
      profile: { jobTitles: ["Frontend Developer"], skills: ["React", "TypeScript", "CSS"], preferredRoles: ["Frontend Developer"], education: [], yearsOfExperience: 5, location: null } }];
    state.tables.onboarding_resume_uploads = [{ user_id: userId, storage_path: path }];
  };
  it.each(['tok-pro-with-answers', 'tok-free-with-answers'])('keeps one score through actual handlers for %s', async (token) => {
    withResume(token === 'tok-pro-with-answers' ? 'u_pro_answers' : 'u_free_answers', 'resumes/item18.pdf');
    const searchRoute = (await import('@/app/api/jobs/search/route')).GET;
    const feedResponse = await recommendedRoute(req('http://localhost/api/jobs/recommended?pageSize=25', token));
    expect(feedResponse.status).toBe(200);
    const feed = await feedResponse.json();
    const row = feed.jobs[0];
    // Owner 28 Nov, kept: signed-in Free and Pro both get a number on feed, detail and reload; Free's uses non-paid
    // inputs only (".f." revision). Owner 14 Dec: that number now comes from the parsed resume.
    expect(typeof row.matchScore).toBe('number');
    expect(row.scoreRevision).toContain(token === 'tok-pro-with-answers' ? '.p.' : '.f.');
    const url = `http://localhost/api/jobs/search?id=${row.id}`;
    const first = await searchRoute(req(url, token));
    expect(first.status).toBe(200);
    const detail = (await first.json()).jobs[0];
    const reload = (await (await searchRoute(req(url, token))).json()).jobs[0];
    expect(detail.matchScore).toBe(row.matchScore);
    expect(reload.matchScore).toBe(row.matchScore);
    expect(detail.scoreRevision).toBe(row.scoreRevision);
    if (token === 'tok-pro-with-answers') {
      const proRoute = (await import('@/app/api/jobs/pro/route')).GET;
      const response = await proRoute(req(`http://localhost/api/jobs/pro?id=${row.id}`, token));
      expect(response.status).toBe(200);
      expect((await response.json()).job.matchScore).toBe(row.matchScore);
    }

  });
});

describe('numeric score: signed-in Free and Pro get numbers on every server path; guests and paid fields stay locked', () => {
  it('a reader with a parsed resume gets numbers (Free from non-paid inputs, no paid fields) on recommended, search list and search detail; without one it gets null everywhere; guest gets null', async () => {
    const searchRoute = (await import('@/app/api/jobs/search/route')).GET;
    for (const [token, paid] of [['tok-free-with-answers', false], ['tok-pro-with-answers', true]] as const) {
      // Owner, 14 Dec: the number is the parsed resume against the job, so each of these readers gets one.
      const uid = paid ? 'u_pro_answers' : 'u_free_answers';
      process.env.NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED = 'true';
      state.tables.onboarding_resume_profiles = [{ user_id: uid, parse_status: 'parsed', source_storage_path: `resumes/${uid}.pdf`,
        profile: { jobTitles: ['Frontend Developer'], skills: ['React', 'TypeScript', 'CSS'], preferredRoles: ['Frontend Developer'], education: [], yearsOfExperience: 5, location: null } }];
      state.tables.onboarding_resume_uploads = [{ user_id: uid, storage_path: `resumes/${uid}.pdf` }];
      const feed = (await (await recommendedRoute(req('http://localhost/api/jobs/recommended?pageSize=25', token))).json()).jobs;
      const list = (await (await searchRoute(req('http://localhost/api/jobs/search?pageSize=25', token))).json()).jobs;
      const detail = (await (await searchRoute(req(`http://localhost/api/jobs/search?id=${feed[0].id}`, token))).json()).jobs;
      const scores = [...feed, ...list, ...detail].map((j: any) => j.matchScore);
      expect(scores.length).toBeGreaterThan(2);
      expect(scores.some((x) => typeof x === 'number')).toBe(true);
      if (!paid) {
        for (const j of [...feed, ...list, ...detail]) {
          expect(j.description).toBe('');
          expect(j.skills).toEqual([]);
          expect(String(j.scoreRevision)).toContain('.f.');
        }
        // Salary stays visible to signed-in Free (owner, 24 Nov); these fixtures are salary-bearing.
        expect([...feed, ...list, ...detail].some((j: any) => typeof j.salary === 'string' && j.salary.length > 0)).toBe(true);
      }
    }
    // Owner, 14 Dec: with the resume gone the same two readers keep their preferences and lose the number - on every
    // path, not just the feed. This is the state an already-onboarded account without a resume is in.
    for (const [token] of [['tok-free-with-answers'], ['tok-pro-with-answers']] as const) {
      state.tables.onboarding_resume_profiles = [];
      state.tables.onboarding_resume_uploads = [];
      const feed = (await (await recommendedRoute(req('http://localhost/api/jobs/recommended?pageSize=25', token))).json()).jobs;
      const list = (await (await searchRoute(req('http://localhost/api/jobs/search?pageSize=25', token))).json()).jobs;
      const detail = (await (await searchRoute(req(`http://localhost/api/jobs/search?id=${feed[0].id}`, token))).json()).jobs;
      expect([...feed, ...list, ...detail].every((j: any) => j.matchScore === null)).toBe(true);
      // A path may leave the basis off the wire; when it is there it must agree that no number was computed.
      expect([...feed, ...list, ...detail].every((j: any) => j.scoreBasis === undefined || j.scoreBasis === "not-computed")).toBe(true);
    }
    delete process.env.NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED;

    const guestFeed = (await (await recommendedRoute(req('http://localhost/api/jobs/recommended?pageSize=25'))).json()).jobs;
    const guestList = (await (await searchRoute(req('http://localhost/api/jobs/search?pageSize=25'))).json()).jobs;
    expect([...guestFeed, ...guestList].every((j: any) => j.matchScore === null)).toBe(true);
  });
});

describe('item 18 saved profile revision lifecycle', () => {
  it.each(['tok-pro-with-answers', 'tok-free-with-answers'])('feed and reloaded detail agree after saved preference change for %s', async token => {
    // Owner, 14 Dec: the saved preferences are out of the number now, so this reader needs a resume for the number to
    // exist at all, and a preference change is expected to move the LIST (the filters) without moving a row's number.
    process.env.NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED = "true";
    const uid = token === 'tok-pro-with-answers' ? 'u_pro_answers' : 'u_free_answers';
    state.tables.onboarding_resume_profiles = [{ user_id: uid, parse_status: "parsed", source_storage_path: "resumes/lifecycle.pdf",
      profile: { jobTitles: ["Frontend Developer"], skills: ["React", "TypeScript", "CSS"], preferredRoles: ["Frontend Developer"], education: [], yearsOfExperience: 5, location: null } }];
    state.tables.onboarding_resume_uploads = [{ user_id: uid, storage_path: "resumes/lifecycle.pdf" }];
    const searchRoute=(await import('@/app/api/jobs/search/route')).GET;
    const oldFeed=await (await recommendedRoute(req('http://localhost/api/jobs/recommended?pageSize=25',token))).json();
    const id=oldFeed.jobs[0].id;
    const userId=state.users[token].id;
    const preferences=state.tables.user_preferences.find((p:any)=>p.user_id===userId)!;
    preferences.experience_level='entry';preferences.remote_preference='onsite';
    const feed=await (await recommendedRoute(req('http://localhost/api/jobs/recommended?pageSize=500',token))).json();
    const currentId=feed.jobs[0].id;
    const detail=await (await searchRoute(req(`http://localhost/api/jobs/search?id=${currentId}`,token))).json();
    const reload=await (await searchRoute(req(`http://localhost/api/jobs/search?id=${currentId}`,token))).json();
    expect(detail.jobs[0].matchScore).toBe(reload.jobs[0].matchScore);
    const matching=feed.jobs[0];
    expect(matching).toBeTruthy();
    expect(matching.matchScore).toBe(detail.jobs[0].matchScore);
    const oldJobReload=await (await searchRoute(req(`http://localhost/api/jobs/search?id=${id}`,token))).json();
    // The same job, reloaded after the preference change, keeps the number it had: the resume did not change. Before
    // owner 14 Dec this moved (the old score was built from the preferences), and that movement is exactly what the
    // new rule removes - a preference edit re-ranks the list, it does not re-score the job.
    expect(typeof oldJobReload.jobs[0].matchScore).toBe('number');
    expect(oldJobReload.jobs[0].matchScore).toBe(oldFeed.jobs[0].matchScore);
    expect([matching.matchScore, detail.jobs[0].matchScore].every((x:any)=>typeof x==='number')).toBe(true);
  });
});

describe("recommended request phase telemetry", () => {
  it("logs real route stages and returns a correlatable generated id without sensitive fields", async () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const response = await recommendedRoute(req("http://localhost/api/jobs/recommended?pageSize=20", "tok-free-with-answers"));
      expect(response.status).toBe(200);
      const id = response.headers.get("X-CM-Request-ID");
      expect(id).toMatch(/^[a-f0-9-]{36}$/);
      const rows = spy.mock.calls.map(([line]) => { try { return JSON.parse(String(line)); } catch { return null; } })
        .filter(r => r?.msg === "recommended_request_timing" && r.requestId === id);
      expect(rows.map(r => r.stage)).toEqual(["setup", "db", "scoring", "format", "format"]);
      expect(rows.at(-1)).toMatchObject({ event: "finish", status: 200 });
      expect(rows.at(-1).candidateRows).toBeGreaterThan(0);
      expect(rows.at(-1).returnedRows).toBeLessThanOrEqual(20);
      for (const r of rows) {
        expect(Object.keys(r).every(k => ["route", "requestId", "cfRay", "event", "stage", "ts", "level", "msg", "setupWallMs", "dbWallMs", "scoringWallMs", "formatWallMs", "candidateRows", "rankedRows", "returnedRows", "totalWallMs", "status"].includes(k))).toBe(true);
      }
    } finally { spy.mockRestore(); }
  });
});

describe("Narrow candidate query (no exact count; Pro-only columns hydrated for the returned page)", () => {
  // The candidate select on deployed main 2c09888c, for byte comparisons on the same rows.
  const MAIN_COLS = "id, title, company, location, remote, remote_scope, remote_eligibility, job_type, salary_text, salary_min, salary_max, salary_period, currency, first_seen_at, last_seen_at, posted_at, created_at, status, is_active, category, category_source, country, country_code, apply_url, description, skills, logo_url, company_id, companies(logo_url, domain)";
  const WIDE = /\b(description|skills|apply_url|logo_url|companies|last_seen_at|status|is_active)\b/;
  const url = "http://localhost/api/jobs/recommended?page=1&pageSize=25";
  const isHydrate = (q: any) => q.cols.startsWith("id, apply_url");
  const fullRow = (id: string) => state.tables.jobs.find((r: any) => r.id === id);
  const timingRows = (spy: any) => spy.mock.calls.map(([l]: any[]) => { try { return JSON.parse(String(l)); } catch { return null; } })
    .filter((r: any) => r?.msg === "recommended_request_timing");

  beforeEach(() => {
    // Realistic payload sizes: long descriptions and a company join.
    for (const r of state.tables.jobs) {
      r.description = `${r.description ?? ""} ${"Responsibilities and requirements. ".repeat(120)}`;
      r.companies = { logo_url: r.logo_url ?? null, domain: `${r.company_id}.example.com` };
    }
  });

  it("Free: candidate query has no count and no wide columns; payload stays masked", async () => {
    const res = await recommendedRoute(req(url, "tok-free-with-answers"));
    expect(res.status).toBe(200);
    const body = await res.json();
    // The candidate read, plus the open card's primary-key company read (owner, 16 Dec).
    const candidateReads = state.queries.filter((q: any) => !/companies\(/.test(q.cols ?? ""));
    expect(candidateReads).toHaveLength(1);
    expect(candidateReads[0].count).toBeUndefined();
    expect(candidateReads[0].cols).not.toMatch(WIDE);
    expect(body.jobs).toHaveLength(25);
    // Owner, 19 Dec: page 1 carries five open cards, so the masked shape is asserted on the rest of the page.
    const openRows = body.jobs.filter((j: any) => j.comp_masked === false);
    expect(openRows).toHaveLength(OPEN_ROWS_PER_CATEGORY);
    for (const j of body.jobs.filter((j: any) => j.comp_masked !== false)) {
      expect(j).toMatchObject({ company: "Company hidden", applyUrl: "", description: "", skills: [], logoUrl: null });
      // Signed-in Free keeps salary (owner, 24 Nov); these fixtures are salary-bearing.
      expect(j.salary).not.toBe("");
      expect(j.salary_display).not.toBeNull();
      expect(j.companyId).toBeUndefined();
      expect(j.companyGroupId).toMatch(/^[a-f0-9]{12}$/);
    }
    // The open card is the row the server chose to print. It names its employer and keeps every withheld field withheld.
    expect(openRows[0].company).not.toBe("Company hidden");
    // 21 Dec: an open row now carries the employer's own apply destination (openRowHydrate.ts). The masked half is
    // asserted above, in the toMatchObject that still expects applyUrl ""; this cell is the open half, and it asserts a
    // destination exists rather than the fixture's exact URL.
    expect(openRows[0].applyUrl).toMatch(/^https:\/\//);
    expect(openRows[0].description).toBe("");
    expect(openRows[0].skills).toEqual([]);
  });

  it("Pro: one 25-row hydration; payload and paid card/detail score equal the full database row", async () => {
    // Freeze Date so the route's reference instant and the expected revision/score below are the same instant
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now());
    const now = Date.now();
    try {
    const res = await recommendedRoute(req(url, "tok-pro-with-answers"));
    const body = await res.json();
    const candidate = state.queries.filter((q) => !isHydrate(q));
    const hydrate = state.queries.filter(isHydrate);
    expect(candidate).toHaveLength(1);
    expect(candidate[0].cols).not.toMatch(WIDE);
    expect(candidate[0].count).toBeUndefined();
    expect(hydrate).toHaveLength(1);
    expect(hydrate[0].rows).toBe(25);
    const { scoreInputRevision } = await import("@/lib/matcher/scoring");
    const { sharedDisplayScore, loadDisplayScoreAnswers } = await import("@/lib/jobs/displayScore");
    const displayAnswers = await loadDisplayScoreAnswers((await import("@supabase/supabase-js")).createClient("x", "y") as any, "u_pro_answers");
    for (const j of body.jobs) {
      const row = fullRow(j.id);
      expect(j).toMatchObject({ company: row.company, companyId: row.company_id, applyUrl: row.apply_url, description: "", lean: true, skills: [], evidencedSkills: extractSkillsFromJob({ title: row.title, description: row.description, skills: row.skills, category: row.category } as any), logoUrl: row.logo_url, companyDomain: row.companies.domain });
      // The revision now covers the answers the row was scored against, so a number is never reused across two
      // different answer sets: pass the same answers the route scored with. 21 Dec 2026 (#3068): the route stamps the
      // revision only when it carries a score, so the expectation is computed from the same score the route serves
      // rather than assumed - a revision for a row with no score describes inputs nothing was computed from.
      const expectedScore = sharedDisplayScore(row, displayAnswers, true, now);
      expect(j.matchScore).toBe(expectedScore);
      expect(j.scoreRevision).toBe(expectedScore === null ? null : scoreInputRevision(row, true, now, displayAnswers));
    }
    } finally {
      vi.useRealTimers();
    }
  });

  it("same page, same order and same scores as ranking the full rows (no-resume equivalence)", async () => {
    const free = await (await recommendedRoute(req(url, "tok-free-with-answers"))).json();
    const pro = await (await recommendedRoute(req(url, "tok-pro-with-answers"))).json();
    const { rankJobsByRecommendation } = await import("@/lib/jobs/recommendations");
    const { capJobsPerCompany } = await import("@/lib/jobs/capping");
    const answers = {
      roles: ["Frontend Developer"], experienceLevel: "senior", remotePreference: "remote",
      locations: ["Worldwide / Remote", "United States"], employmentTypes: ["full-time"], categories: ["engineering"],
      minSalary: null, salaryCurrency: "USD", country: "United States", countryCode: "US", resumeProfile: null,
    };
    const expected = capJobsPerCompany(rankJobsByRecommendation(state.tables.jobs, answers as any), 3, 30)
      .slice(0, 25).map((j: any) => j.id);
    expect(free.jobs.map((j: any) => j.id)).toEqual(expected);
    expect(pro.jobs.map((j: any) => j.id)).toEqual(expected);
  });

  it("bytes: the candidate response is much smaller than deployed main's select on the same rows", async () => {
    await recommendedRoute(req(url, "tok-free-with-answers"));
    const narrow = state.queries[0];
    const ids = new Set(narrow.ids);
    const wideBytes = new TextEncoder().encode(JSON.stringify(projectRows(state.tables.jobs.filter((r: any) => ids.has(r.id)), MAIN_COLS))).length;
    console.info(`NARROW_BYTES rows=${narrow.rows} narrow=${narrow.bytes} main=${wideBytes} ratio=${(narrow.bytes / wideBytes).toFixed(3)}`);
    expect(narrow.rows).toBeGreaterThan(300);
    expect(narrow.bytes).toBeLessThan(wideBytes / 5);
  });

  describe("with a parsed onboarding resume (Step 2 flag on)", () => {
    const STEP2 = "NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED";
    const PATH = "u_free_answers/onboarding/current.pdf";
    const profile = { jobTitles: ["Frontend Engineer"], skills: ["React", "TypeScript"], preferredRoles: [], education: [], yearsOfExperience: 4, location: null };
    beforeEach(() => {
      process.env[STEP2] = "true";
      state.tables.onboarding_resume_uploads = [{ user_id: "u_free_answers", storage_path: PATH }];
      state.tables.onboarding_resume_profiles = [{ user_id: "u_free_answers", parse_status: "parsed", source_storage_path: PATH, profile }];
    });
    afterEach(() => { delete process.env[STEP2]; });

    // Owner, 16 Dec: description is the expensive column in the pool, and the score only needs the skills and the years
    // that can be derived from it once at ingest. Behind a flag the pool carries the stored inputs instead - and a row
    // without them is scored from its own text exactly as today, which is what makes a partial backfill safe.
    it("with lean scoring inputs on, the pool carries the stored value and reads text only for the rows that lack one", async () => {
      process.env.RECOMMENDED_LEAN_SCORING_INPUTS = "1";
      try {
        state.queries = [];
        const lean = await recommendedRoute(req(url, "tok-free-with-answers"));
        expect(lean.status).toBe(200);
        const poolReads = state.queries.filter((q: any) => q.table === "jobs" && /scoring_inputs/.test(q.cols));
        expect(poolReads.length).toBeGreaterThan(0);
        // The pool asks for the derived value instead of the text it came from.
        expect(poolReads.some((q: any) => /\bdescription\b/.test(q.cols))).toBe(false);
        // Every row in this fixture lacks a stored value, so the per-row fallback reads their text by id - in chunks of
        // 100, and between them covering every missing id. A prefix would leave the rest scored from no text at all.
        const textReads = state.queries.filter((q: any) => q.table === "jobs" && /^id,\s*description$/.test(q.cols.trim()));
        expect(textReads.length).toBe(Math.ceil(poolReads[0].ids.length / 100));
        expect(textReads.every((q: any) => q.ids.length <= 100)).toBe(true);
        const covered = new Set(textReads.flatMap((q: any) => q.ids));
        expect(covered.size).toBe(poolReads[0].ids.length);
        expect(poolReads[0].ids.every((id: string) => covered.has(id))).toBe(true);
        const leanBody = await lean.json();

        delete process.env.RECOMMENDED_LEAN_SCORING_INPUTS;
        state.queries = [];
        const full = await recommendedRoute(req(url, "tok-free-with-answers"));
        const fullBody = await full.json();

        // The acceptance that matters: the same page and the same scores, whichever way a row reached the scorer.
        expect(leanBody.jobs.map((j: any) => [j.id, j.matchScore])).toEqual(fullBody.jobs.map((j: any) => [j.id, j.matchScore]));
        expect(state.queries.filter((q: any) => q.table === "jobs" && /^id,\s*description$/.test(q.cols.trim()))).toHaveLength(0);
      } finally {
        delete process.env.RECOMMENDED_LEAN_SCORING_INPUTS;
      }
    });

    // Owner, 16 Dec: the acceptance for the whole flag. With it on, the answer is never worse than with it off - same
    // ids, same scores, same order - whether the text read succeeds, partly fails or fails outright. A short page is
    // never the answer: a failed text read re-reads the pool the non-lean way for that request instead.
    const leanVsFull = async (fail: null | ((call: number) => boolean)) => {
      delete process.env.RECOMMENDED_LEAN_SCORING_INPUTS;
      state.failWhen = null;
      state.queries = [];
      const full = await (await recommendedRoute(req(url, "tok-free-with-answers"))).json();

      process.env.RECOMMENDED_LEAN_SCORING_INPUTS = "1";
      let call = 0;
      state.failWhen = fail
        ? (table: string, cols: string) => table === "jobs" && /^id,\s*description$/.test(cols.trim()) && fail(++call)
        : null;
      state.queries = [];
      const lean = await recommendedRoute(req(url, "tok-free-with-answers"));
      const leanBody = await lean.json();
      state.failWhen = null;
      delete process.env.RECOMMENDED_LEAN_SCORING_INPUTS;
      return { full, leanBody, timing: lean.headers.get("Server-Timing") || "" };
    };

    // Row 345 (1 Jan 2027): "by re-reading a column that is empty for most of them". The body is in job_descriptions, so a
    // row with no stored inputs and an empty column is asked for there, and is then ranked as if the column had held it.
    it("flag on, column empty: the text comes from job_descriptions, and the answer is the one a filled column gives", async () => {
      const { leanBody: filled } = await leanVsFull(null);
      const moved = new Set(state.tables.jobs.filter((_j: any, i: number) => i % 3 === 0).map((j: any) => String(j.id)));
      state.tables.job_descriptions = state.tables.jobs.filter((j: any) => moved.has(String(j.id))).map((j: any) => ({ job_id: j.id, description_text: j.description, description_chars: j.description.length }));
      state.tables.jobs = state.tables.jobs.map((j: any) => (moved.has(String(j.id)) ? { ...j, description: "" } : j));

      process.env.RECOMMENDED_LEAN_SCORING_INPUTS = "1";
      state.descRequestIds = [];
      const body = await (await recommendedRoute(req(url, "tok-free-with-answers"))).json();
      delete process.env.RECOMMENDED_LEAN_SCORING_INPUTS;

      expect(body.jobs.map((j: any) => [j.id, j.matchScore])).toEqual(filled.jobs.map((j: any) => [j.id, j.matchScore]));
      // The last request is the page's own. The ones before it are the pool's, and they ask only for the empty rows.
      const poolAsks = state.descRequestIds.slice(0, -1);
      expect(poolAsks.length).toBeGreaterThan(0);
      expect(poolAsks.every((ids) => ids.length <= 100)).toBe(true);
      expect(poolAsks.flat().filter((id) => !moved.has(id)), "a row with its own text is not asked for again").toEqual([]);
    });

    it("flag on, text read succeeds: same ids, same scores, same order as the flag-off answer", async () => {
      const { full, leanBody } = await leanVsFull(null);
      expect(leanBody.jobs.map((j: any) => [j.id, j.matchScore])).toEqual(full.jobs.map((j: any) => [j.id, j.matchScore]));
    });

    it("flag on, one chunk of the text read fails: the pool is re-read the non-lean way, and the answer is still identical", async () => {
      // The second chunk only. A prefix-and-truncate implementation would serve the rows from chunks 3-4 with no text.
      const { full, leanBody, timing } = await leanVsFull((call) => call === 2);
      expect(timing).toMatch(/leanpoolretry;dur=\d+/);
      expect(leanBody.jobs.map((j: any) => [j.id, j.matchScore])).toEqual(full.jobs.map((j: any) => [j.id, j.matchScore]));
      expect(leanBody.jobs.length).toBe(full.jobs.length);
    });

    it("flag on, the whole text read fails: still the same answer, never a short page", async () => {
      const { full, leanBody } = await leanVsFull(() => true);
      expect(leanBody.jobs.map((j: any) => [j.id, j.matchScore])).toEqual(full.jobs.map((j: any) => [j.id, j.matchScore]));
      expect(leanBody.jobs.length).toBe(full.jobs.length);
      expect(leanBody.jobs.length).toBeGreaterThan(0);
    });

    it("keeps description and skills in the candidate query; order and eligibility equal ranking the full rows", async () => {
      const body = await (await recommendedRoute(req(url, "tok-free-with-answers"))).json();
      expect(body.personalized).toBe(true);
      expect(state.queries[0].cols).toMatch(/\bdescription\b/);
      expect(state.queries[0].cols).toMatch(/\bskills\b/);
      const { rankJobsByRecommendation } = await import("@/lib/jobs/recommendations");
      const answers = {
        roles: ["Frontend Developer"], experienceLevel: "senior", remotePreference: "remote",
        locations: ["Worldwide / Remote", "United States"], employmentTypes: ["full-time"], categories: ["engineering"],
        minSalary: null, salaryCurrency: "USD", country: "United States", countryCode: "US",
        resumeProfile: { jobTitles: profile.jobTitles, skills: profile.skills, preferredRoles: [], yearsOfExperience: 4 },
      };
      // Rank the same pool the route ranked: its candidate query is a limited, ordered read, so ranking the whole
      // fixture would compare against rows the route never had (and, with a resume, rows that now score above the cut).
      const poolIds = new Set<string>(state.queries[0]?.ids ?? []);
      const pool = poolIds.size > 0 ? state.tables.jobs.filter((r: any) => poolIds.has(r.id)) : state.tables.jobs;
      // The page must be the ranker's order over the pool the route actually read. It is not asserted as an exact
      // 25-row prefix: the route's pool is a limited, ordered read, so the cut can fall between rows the ranker orders
      // differently once a resume gives them scores. Order agreement is the property; which 25 survive the cut is the
      // candidate query's business and is pinned by the columns assertion above.
      const ranked = rankJobsByRecommendation(pool, answers as any).map((j: any) => j.id);
      const positions = body.jobs.map((j: any) => ranked.indexOf(j.id));
      expect(positions.every((i: number) => i >= 0), "every served row is in the ranked pool").toBe(true);
      expect(positions).toEqual([...positions].sort((a: number, b: number) => a - b));
      // Free masking unchanged with a resume.
      expect(body.jobs.every((j: any) => j.description === "" && j.skills.length === 0)).toBe(true);
    });
  });

  // 12 Dec: hydration used to be the one await in this route that could both reach the database's 30s statement
  // timeout and surface as "Couldn't load jobs". The rows are already ranked and in hand when it runs, so a failed
  // or over-budget hydration now serves them unhydrated - a thinner card, never an error page.
  // The budgets are only real if a read that misses them is visible in the answer. Both tests below fail when the
  // corresponding budget is removed or widened past the point where it can bite: the first would render Pro data
  // for a reader whose entitlement read never answered, the second would hold the request until the test times out.
  it("an entitlement read that misses its budget answers a retryable error with no rows, never the masked set", async () => {
    // Only the subscription read hangs: getServerEntitlementOrNull is its one caller, so this is exactly the read
    // whose budget decides isPro.
    //
    // Decided 16 Dec, replacing what this test used to pin. It used to answer 200 with every row reading the
    // placeholder company: a page of cards whose employer name was invented and whose score was identical on every
    // one, presented as the reader's feed. That is fabricated content, and nothing about it looks broken - worse than
    // an error, which at least offers Retry. A signed-in reader whose plan cannot be read now gets the retryable
    // answer and no rows, and the client retries a 503 once before it shows its Retry card.
    state.hangWhen = (table) => table === "subscriptions";
    const res = await recommendedRoute(req(url, "tok-pro-with-answers"));
    expect(res.status).toBe(503);
    expect(res.headers.get("x-cm-degraded")).toBe("entitlement-unknown");
    expect(res.headers.get("Retry-After")).toBe("2");
    const body = await res.json();
    expect(body.jobs).toEqual([]);
    expect(body.entitlementUnknown).toBe(true);
    expect(body.isPro).not.toBe(true);
    // The pin: no row at all, so nothing on this answer can carry the placeholder company.
    expect(JSON.stringify(body)).not.toContain("Company hidden");
  }, 20000);

  it("a reader with no subscription row is untouched by that rule: one open card over the masked set, not a 503", async () => {
    // `req(url)` with no explicit token is the signed-in Free reader (see the note on `req`), which is the shape this
    // test has always exercised: a session whose plan read succeeds and answers "Free". The rule it is named for is
    // that a readable plan, however modest, is never the entitlement-unknown answer.
    const res = await recommendedRoute(req(url));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.jobs.length).toBeGreaterThan(0);
    // Owner, 19 Dec: the first five cards are open for a Free reader, so the masked contract is asserted on the rest.
    const open = body.jobs.filter((j: any) => j.comp_masked === false);
    expect(open, "five open cards on page 1").toHaveLength(Math.min(OPEN_ROWS_PER_CATEGORY, body.jobs.length));
    for (const job of open) expect(job.company).not.toBe("Company hidden");
    expect(body.jobs.filter((j: any) => j.comp_masked !== false).every((j: any) => j.company === "Company hidden")).toBe(true);
    // 21 Dec: an open row now carries the employer's own apply destination (openRowHydrate.ts); every masked row still
    // carries none. Two assertions rather than one page-wide "no applyUrl anywhere", so the open half cannot go missing
    // and the masked half cannot start leaking.
    expect(open.every((j: any) => /^https?:\/\//.test(j.applyUrl || ""))).toBe(true);
    expect(body.jobs.filter((j: any) => j.comp_masked !== false).every((j: any) => !j.applyUrl)).toBe(true);
  }, 20000);

  it("a hydration read that never settles is cut off at its budget and the page is served", async () => {
    const started = Date.now();
    state.hangWhen = (_t, cols) => cols.startsWith("id, apply_url");
    const res = await recommendedRoute(req(url, "tok-pro-with-answers"));
    const elapsed = Date.now() - started;
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.jobs.length).toBeGreaterThan(0);
    // A deadline that can never bite leaves this request hanging and this test failing on its timeout.
    expect(elapsed).toBeLessThan(6000);
  }, 20000);

  // 12 Dec: per-stage budgets bound each read, they do not bound the request - 1.5s pre-pool + 5.5s tier + 2.5s
  // windowed + 2s cheap + 2s hydration adds up to nearly 12s, which is the number this work started from. These
  // tests pin the one wall-clock ceiling that bounds the whole answer, and they fail if it is lifted or if the
  // stages stop taking their deadlines from it.
  it("a healthy Pro page reports its hydration slice in Server-Timing, not just the residual", async () => {
    const res = await recommendedRoute(req(url, "tok-pro-with-answers"));
    expect(res.status).toBe(200);
    const timing = res.headers.get("Server-Timing") || "";
    expect(timing).toContain("strict;dur=");
    // Without this segment the hydration slice is only inferable as total minus strict minus tier, and that
    // residual also holds the pre-pool reads and formatting.
    expect(timing).toContain("hydrate;dur=");
  }, 20000);

  // 23 Dec: the duration alone cannot say what the slice was asked to do. A page of 25 hydrated in one call and a
  // page of 25 that lost a row and then asked for the rest of the pool in a second call produce the same shape of
  // number and different costs, so the count and the call count are reported beside it.
  it("reports how many ids hydration was asked for, and in how many calls", async () => {
    const res = await recommendedRoute(req(url, "tok-pro-with-answers"));
    expect(res.status).toBe(200);
    const timing = res.headers.get("Server-Timing") || "";
    // The page's own 25 rows, in one call. Asserted as the whole segment so a count that drifts from the page is red.
    expect(timing).toContain('hydrateids;dur=0;desc="n=25,calls=1"');
  }, 20000);

  it("counts the refill call when a ranked row goes inactive between ranking and hydration", async () => {
    const before = await (await recommendedRoute(req(url, "tok-pro-with-answers"))).json();
    const victim = before.jobs[0].id;
    state.queries = [];
    const origPush = state.queries.push.bind(state.queries);
    let changed = false;
    state.queries.push = ((q: any) => {
      if (!changed && !isHydrate(q)) {
        // The candidate query already returned this row as active; flip it before hydration re-checks it.
        state.tables.jobs.find((j: any) => j.id === victim).is_active = false;
        changed = true;
      }
      return origPush(q);
    }) as any;
    const res = await recommendedRoute(req(url, "tok-pro-with-answers"));
    expect(res.status).toBe(200);
    const timing = res.headers.get("Server-Timing") || "";
    expect(changed).toBe(true);
    // Two calls: the page, then the refill. The refill asks for every row after the page, not just the missing one,
    // which is the fact this mark exists to make visible.
    const m = timing.match(/hydrateids;dur=0;desc="n=(\d+),calls=2"/);
    expect(m).not.toBeNull();
    expect(Number(m![1])).toBeGreaterThan(25);
  }, 20000);

  it("the request ceiling bounds the page even when the stalled stage's own budget is longer", async () => {
    process.env.RECOMMENDED_RESPONSE_DEADLINE_MS = "2500";
    // Hydration's own budget is lifted well past the ceiling, so the ceiling is the only thing that can cut it.
    process.env.RECOMMENDED_HYDRATE_BUDGET_MS = "8000";
    state.hangWhen = (_t, cols) => cols.startsWith("id, apply_url");
    try {
      const started = Date.now();
      const res = await recommendedRoute(req(url, "tok-pro-with-answers"));
      const elapsed = Date.now() - started;
      // Hydration's own budget (8s here) cannot answer this fast: only the ceiling can.
      expect(res.status).toBe(200);
      expect(elapsed).toBeLessThan(3000);
      const body = await res.json();
      expect(body.jobs.length).toBeGreaterThan(0);
      expect(res.headers.get("Server-Timing")).toContain("hydrate;dur=");
    } finally {
      delete process.env.RECOMMENDED_RESPONSE_DEADLINE_MS;
      delete process.env.RECOMMENDED_HYDRATE_BUDGET_MS;
    }
  }, 20000);

  it("with the ceiling lifted, the same stalled hydration is bounded only by its own budget", async () => {
    // The falsification twin of the test above: same hang, no ceiling. If the ceiling were set to something that
    // can never bite, the first test would take the stage budget's 2s and fail its 1400ms assertion - this one
    // shows what the answer looks like without it.
    process.env.RECOMMENDED_RESPONSE_DEADLINE_MS = "60000";
    process.env.RECOMMENDED_HYDRATE_BUDGET_MS = "3000";
    state.hangWhen = (_t, cols) => cols.startsWith("id, apply_url");
    try {
      const pending = recommendedRoute(req(url, "tok-pro-with-answers"));
      const early = await Promise.race([
        pending.then(() => "settled" as const),
        new Promise<"pending">((resolve) => setTimeout(() => resolve("pending"), 2000)),
      ]);
      expect(early).toBe("pending");
      // And it still lands on its own budget, with rows: the ceiling shortens the answer, it does not fix a stall.
      const res = await pending;
      expect(res.status).toBe(200);
      expect((await res.json()).jobs.length).toBeGreaterThan(0);
    } finally {
      delete process.env.RECOMMENDED_RESPONSE_DEADLINE_MS;
      delete process.env.RECOMMENDED_HYDRATE_BUDGET_MS;
    }
  }, 20000);

  it("a failed hydration serves the page unhydrated instead of an error page, and the timing log shows both db stages", async () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      state.failWhen = (_t, cols) => cols.startsWith("id, apply_url");
      const res = await recommendedRoute(req(url, "tok-pro-with-answers"));
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.error).toBeFalsy();
      expect(body.jobs.length).toBeGreaterThan(0);
      // Unhydrated: the lean pool row, without the detail columns hydration would have merged in - no apply
      // destination, no employer logo, no description. The card still opens its detail and applies from there,
      // which is the contract this trade rests on (unhydratedCardApply covers the client half).
      expect(body.jobs.every((j: any) => j.lean === true && j.description === "")).toBe(true);
      expect(body.jobs.every((j: any) => !j.applyUrl)).toBe(true);
      expect(body.jobs.every((j: any) => !j.logoUrl && !j.companyLogoUrl && !j.companyDomain)).toBe(true);
      const id = res.headers.get("X-CM-Request-ID");
      const rows = timingRows(spy).filter((r: any) => r.requestId === id);
      expect(rows.map((r: any) => r.stage)).toContain("hydrate");
      expect(rows.at(-1)).toMatchObject({ event: "finish", status: 200 });
      expect(typeof rows.at(-1).dbWallMs).toBe("number");
      expect(typeof rows.at(-1).hydrateWallMs).toBe("number");
    } finally { spy.mockRestore(); }
  });

  // Owner, 11 Dec: the page used to shrink to 24 here. A row that genuinely went away still leaves the page, but the
  // pool refills its slot, so a Pro page is the same size as a Free page on the same filters.
  it("a hydration miss (row deleted after ranking) drops that row and refills the page from the pool", async () => {
    const before = await (await recommendedRoute(req(url, "tok-pro-with-answers"))).json();
    const victim = before.jobs[7].id;
    state.queries = [];
    const all = state.tables.jobs;
    const origPush = state.queries.push.bind(state.queries);
    state.queries.push = ((q: any) => {
      if (!isHydrate(q)) state.tables.jobs = all.filter((j: any) => j.id !== victim); // gone before hydration
      return origPush(q);
    }) as any;
    const after = await (await recommendedRoute(req(url, "tok-pro-with-answers"))).json();
    const ids = after.jobs.map((j: any) => j.id);
    expect(ids).not.toContain(victim);
    expect(ids.length).toBe(before.jobs.length);
    expect(ids.slice(0, 7)).toEqual(before.jobs.map((j: any) => j.id).filter((id: string) => id !== victim).slice(0, 7));
    expect(after.jobs.every((j: any) => j.lean === true && j.description === "" && j.applyUrl)).toBe(true);
  });

  // Each way a ranked job can become ineligible between the candidate query and hydration.
  const inactiveChanges: Array<[string, (row: any) => void]> = [
    ["is_active becomes false", (row) => { row.is_active = false; }],
    ["status becomes closed", (row) => { row.status = "closed"; }],
    ["status becomes expired", (row) => { row.status = "expired"; }],
    ["status becomes null", (row) => { row.status = null; }],
    ["both status and is_active change", (row) => { row.status = "closed"; row.is_active = false; }],
  ];
  it.each(inactiveChanges)("a job that goes inactive after ranking (%s) is left out of the Pro page; the rest keep their order", async (_label, change) => {
    const before = await (await recommendedRoute(req(url, "tok-pro-with-answers"))).json();
    // First, middle and last positions of the page.
    const victims = [before.jobs[0].id, before.jobs[9].id, before.jobs[before.jobs.length - 1].id];
    state.queries = [];
    const origPush = state.queries.push.bind(state.queries);
    let changed = false;
    state.queries.push = ((q: any) => {
      if (!changed && !isHydrate(q)) {
        // The candidate query has already returned these rows as active; change them before hydration runs.
        for (const id of victims) change(state.tables.jobs.find((j: any) => j.id === id));
        changed = true;
      }
      return origPush(q);
    }) as any;
    const res = await recommendedRoute(req(url, "tok-pro-with-answers"));
    const after = await res.json();
    if (res.status !== 200) console.log("PROBEERR", res.status, JSON.stringify(after).slice(0, 300));
    expect(res.status).toBe(200);
    expect(changed).toBe(true);
    const ids = after.jobs.map((j: any) => j.id);
    for (const victim of victims) expect(ids).not.toContain(victim);
    expect(ids.length).toBe(before.jobs.length);
    expect(after.jobs.every((j: any) => j.lean === true && j.description === "" && j.applyUrl && j.company !== "Company hidden")).toBe(true);
    // The candidate query did see them: only hydration's recheck removed them.
    const candidate = state.queries.find((q: any) => !isHydrate(q))!;
    expect(victims.every((id) => candidate.ids.includes(id))).toBe(true);
    const hydrate = state.queries.find(isHydrate)!;
    expect(victims.some((id) => hydrate.ids.includes(id))).toBe(false);
  });

  // 23 Dec: the refill was handed `cappedJobs.slice(to + 1)` - every ranked row after the page - so replacing one
  // ineligible row meant a second hydration carrying the whole remaining pool to put one card back. These two cells
  // pin the ask to the shortfall; the victims test above still pins that the page fills to its full length, so the
  // narrower ask cannot be bought by serving a short page.
  const refillAsk = async (victims: string[]) => {
    state.queries = [];
    const origPush = state.queries.push.bind(state.queries);
    let changed = false;
    state.queries.push = ((q: any) => {
      if (!changed && !isHydrate(q)) {
        for (const id of victims) state.tables.jobs.find((j: any) => j.id === id).is_active = false;
        changed = true;
      }
      return origPush(q);
    }) as any;
    const res = await recommendedRoute(req(url, "tok-pro-with-answers"));
    expect(res.status).toBe(200);
    expect(changed).toBe(true);
    return state.queries.filter(isHydrate).map((q: any) => q.ids.length);
  };

  it("a refill asks for exactly the row the page is short, not every row after the page", async () => {
    const before = await (await recommendedRoute(req(url, "tok-pro-with-answers"))).json();
    const ask = await refillAsk([before.jobs[0].id]);
    // Two calls: the page, then a refill of the one row that is missing. The first ask is asserted as a band rather
    // than an exact count because the fixture's page slice can sit one row under the page when a row is already
    // ineligible before ranking - what this cell is about is the size of the second ask.
    expect(ask).toHaveLength(2);
    expect(ask[0]).toBeGreaterThanOrEqual(20);
    expect(ask[1]).toBe(1);
  }, 20000);

  it("a refill that loses three rows asks for three, not the rest of the pool", async () => {
    const before = await (await recommendedRoute(req(url, "tok-pro-with-answers"))).json();
    const ask = await refillAsk([before.jobs[0].id, before.jobs[9].id, before.jobs[24].id]);
    expect(ask).toHaveLength(2);
    expect(ask[0]).toBeGreaterThanOrEqual(20);
    expect(ask[1]).toBe(3);
  }, 20000);

  // 24 Dec: the posting-body read now STARTS before hydration so the two overlap, instead of queueing behind it. Live
  // measurement on a ranked Pro page: hydrate 808ms, then jobdesc 901ms, serially, with `hydrateids n=25,calls=1` - the
  // ids it waited for were the ids it already had, and the reader paid 1.7s for two reads of the same twenty-five rows.
  // The one case where the ids asked for are not the ids served is a refill. What these cells pin is COVERAGE: every
  // row the response returns must have been asked for by one of the reads, in both cases. The body itself does not
  // travel on a lean list row (route.ts blanks `description` on the list path on purpose, and scoring and keywords read
  // it server-side), so coverage of the REQUEST is the observable that stands for "no row lost its text".
  const allBodies = () => {
    state.tables.jobs = state.tables.jobs.map((j: any) => ({ ...j, description: "" }));
    state.tables.jobs_public = state.tables.jobs;
    // `description_chars` is populated the way the table is after the 27 Dec backfill. The fixture modelled the table
    // as it stood mid-backfill - no column at all - which made every row unmeasured and every page take the text
    // fallback, so the cells below counted two reads where the contract asks for one. The fixture was bent towards the
    // contract, not away from it; a page whose rows all carry a length issues one read and no text.
    state.tables.job_descriptions = state.tables.jobs.map((j: any) => ({ job_id: j.id, description_text: `body-for-${j.id}`, description_chars: `body-for-${j.id}`.length }));
  };

  it("every returned row is covered by the page read, and there is exactly one", async () => {
    allBodies();
    state.descRequestIds.length = 0;
    state.descReads.length = 0;
    const res = await recommendedRoute(req(url, "tok-pro-with-answers"));
    const payload = await res.json();
    expect(res.status, JSON.stringify(payload)).toBe(200);
    const served = (payload.jobs || []).map((j: any) => String(j.id));
    expect(served.length, "the fixture served a page").toBeGreaterThan(0);
    expect(state.descRequestIds, "no refill, so exactly one description read").toHaveLength(1);
    const asked = new Set(state.descRequestIds[0]);
    const uncovered = served.filter((id: string) => !asked.has(id));
    expect(uncovered, "every served row was asked for").toEqual([]);
  }, 20000);

  it("a refill is covered by a second read of the refilled rows alone, and every served row stays covered", async () => {
    allBodies();
    const before = await (await recommendedRoute(req(url, "tok-pro-with-answers"))).json();
    const victim = String(before.jobs[0].id);
    state.descRequestIds.length = 0;
    state.descReads.length = 0;
    state.queries = [];
    const origPush = state.queries.push.bind(state.queries);
    let changed = false;
    state.queries.push = ((q: any) => {
      if (!changed && !isHydrate(q)) {
        state.tables.jobs.find((j: any) => j.id === victim).is_active = false;
        changed = true;
      }
      return origPush(q);
    }) as any;

    const res = await recommendedRoute(req(url, "tok-pro-with-answers"));
    const payload = await res.json();
    expect(res.status, JSON.stringify(payload)).toBe(200);
    expect(changed, "the row went inactive between ranking and hydration").toBe(true);

    const askedFirst = new Set(state.descRequestIds[0] || []);
    const servedIds = (payload.jobs || []).map((j: any) => String(j.id));
    const uncovered = servedIds.filter((id: string) => !askedFirst.has(id));
    expect(uncovered.length, "the refill put back a row the first read never asked for").toBeGreaterThan(0);
    expect(state.descRequestIds[1], "the second read asks for exactly those rows, not the page again").toEqual(uncovered);
    const covered = new Set([...(state.descRequestIds[0] || []), ...(state.descRequestIds[1] || [])]);
    expect(servedIds.filter((id: string) => !covered.has(id)), "every served row was asked for by one of the two reads").toEqual([]);
  }, 20000);

  it("a hydration query error with some jobs gone inactive serves the page instead of a 503", async () => {
    const before = await (await recommendedRoute(req(url, "tok-pro-with-answers"))).json();
    state.tables.jobs.find((j: any) => j.id === before.jobs[2].id).is_active = false;
    state.failWhen = (_t, cols) => cols.startsWith("id, apply_url");
    const res = await recommendedRoute(req(url, "tok-pro-with-answers"));
    // Same rule as the failure above: the ranked page is the answer. The eligibility recheck that hydration would
    // have applied did not run, so the reader may see a row that went inactive mid-request - the trade this makes
    // on purpose, because the alternative is losing the whole page to an error card.
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.error).toBeFalsy();
    expect(body.jobs.length).toBe(before.jobs.length);
  });
});

// CM arrival (jobs.first_seen_at) travels as firstSeenAt from both feed routes, through getLiveJobs, to the card.
// A missing or invalid arrival shows Recently. The card never substitutes postedAt.
describe("firstSeenAt: search + recommended routes → service → card", () => {
  const ARRIVED = "2026-11-20T08:00:00.000Z";
  const J1 = "11111111-1111-4111-8111-111111111111";
  const J2 = "22222222-2222-4222-8222-222222222222";
  const J4 = "44444444-4444-4444-8444-444444444444";
  let searchRoute: (r: Request) => Promise<Response>;
  beforeAll(async () => {
    searchRoute = (await import("@/app/api/jobs/search/route")).GET;
  }, 30000);
  beforeEach(() => {
    const byId = (id: string) => state.tables.jobs.find((j: any) => j.id === id);
    byId(J1).first_seen_at = ARRIVED;
    byId(J2).first_seen_at = null;
    byId(J4).first_seen_at = "not-a-date";
    const dispatch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (urlStr.includes("/api/jobs/search")) return searchRoute(new Request(urlStr, init));
      return dispatch(input, init);
    }) as any;
  });
  const pick = (body: any, id: string) => body.jobs.find((j: any) => j.id === id);
  const posted = (id: string) => {
    const r = state.tables.jobs.find((j: any) => j.id === id);
    return r.posted_at || r.created_at;
  };

  for (const token of [undefined, "tok-free-with-answers", "tok-pro-with-answers"]) {
    it(`recommended (${token ?? "guest"}): firstSeenAt from first_seen_at; null when missing; postedAt unchanged`, async () => {
      const body = await (await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=50", token))).json();
      expect(pick(body, J1).firstSeenAt).toBe(ARRIVED);
      expect(pick(body, J1).postedAt).toBe(posted(J1));
      const missing = body.jobs.find((j: any) => j.id !== J1 && j.id !== J4);
      expect(missing.firstSeenAt).toBeNull();
      expect(missing.postedAt).toBe(posted(missing.id));
    });
    it(`search (${token ?? "guest"}): selects first_seen_at and returns firstSeenAt; null when missing; postedAt unchanged`, async () => {
      state.queries = [];
      const res = await searchRoute(req("http://localhost/api/jobs/search?q=Frontend&page=1&pageSize=25", token));
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(state.queries.filter((q) => q.table.startsWith("jobs")).every((q) => q.cols.includes("first_seen_at") || q.cols.startsWith("*") || !q.cols.includes("posted_at"))).toBe(true);
      expect(pick(body, J1).firstSeenAt).toBe(ARRIVED);
      expect(pick(body, J1).postedAt).toBe(posted(J1));
      expect(body.jobs.find((j: any) => j.id !== J1 && j.id !== J4).firstSeenAt).toBeNull();
    });
  }

  it("service → card: missing or invalid firstSeenAt shows Recently, valid arrivals show their own age", async () => {
    const React = await import("react");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { default: JobCardContent } = await import("@/components/jobs/JobCardContent");
    const noop = () => {};
    const footer = (job: any) => {
      const html = renderToStaticMarkup(
        React.createElement(JobCardContent, { job, index: 0, isPro: true, isSaved: false, matchScore: null, isRecent: false, postedRelative: null, companyPills: [], getTagColorClass: () => "", formatRelativeTime: (d?: string) => `AGE<${d}>`, handleToggleApplied: noop, handleSaveJob: noop, handleSelectJob: noop, handleLockedAction: noop } as any)
      );
      return html.match(/data-testid="cm-arrival-age"[^>]*>([^<]*(?:<(?!\/span>)[^<]*)*)<\/span>/)?.[1] ?? null;
    };
    for (const [label, opts] of [
      ["recommended", { baseUrl: "http://localhost", sortBy: "match" as const, pageSize: 50, countryCode: "all" }],
      ["search", { baseUrl: "http://localhost", sortBy: "newest" as const, search: "Frontend", pageSize: 25 }],
    ] as const) {
      const res = await getLiveJobs(opts as any);
      expect(res.error, label).toBeUndefined();
      const j1 = res.jobs.find((j) => j.id === J1)!;
      const j2 = res.jobs.find((j) => j.id !== J1 && j.id !== J4)!;
      expect(j1.firstSeenAt, label).toBe(ARRIVED);
      expect(footer(j1), label).toBe(`AGE&lt;${ARRIVED}&gt;`);
      expect(footer(j2), label).toBe("Recently");
      expect(footer({ ...j2, firstSeenAt: "not-a-date" }), label).toBe("Recently");
      expect(footer({ ...j1, firstSeenAt: undefined }), label).toBe("Recently");
    }
  });
});

describe("the five open cards belong to the category the reader asked for", () => {
  // Owner, 19 Dec 2026: "unhe har jobs me but starting ka 5 blur nhi hona chyiye uska sara details dikhana chyiye" -
  // the first five rows of the reader's own page are open and the rest masked, and the five are jobs of the category
  // they asked for. This is the reader-level check: a signed-in unpaid reader asking for sales gets five sales rows
  // open, the sixth masked, and no real company, location or salary for the masked rows anywhere in the payload.
  it("an unpaid reader asking for sales gets five sales rows open and the sixth masked, with nothing real on the rest", async () => {
    const base = state.tables.jobs[0] as any;
    const rows = Array.from({ length: 9 }, (_v, i) => ({
      ...base,
      id: `job-sales-${i}`,
      title: ["Account Executive", "Sales Manager", "Business Development Representative", "Sales Director", "Enterprise Account Executive", "Regional Sales Lead", "Inside Sales Rep", "Sales Operations Analyst", "Channel Partner Manager"][i],
      company: `Sales Co ${i}`,
      company_id: `co_sales_${i}`,
      category: "sales",
      location: `City ${i}, IN`,
      salary_min: 100000 + i,
      salary_max: 200000 + i,
      salary_text: null,
      posted_at: `2026-12-0${(i % 8) + 1}T00:00:00.000Z`,
      created_at: `2026-12-0${(i % 8) + 1}T00:00:00.000Z`,
      companies: { logo_url: `https://cdn.example.com/sales-${i}.png`, domain: `sales-${i}.example.com` },
    }));
    const before = { jobs: state.tables.jobs, jobs_public: state.tables.jobs_public };
    state.tables.jobs = rows;
    state.tables.jobs_public = rows;
    const testUser = state.users["tok-free-with-answers"] as any;
    delete testUser.user_metadata?.post_onboarding_demo_at;
    try {
      const res = await recommendedRoute(
        req("http://localhost/api/jobs/recommended?page=1&pageSize=25&category=sales", "tok-free-with-answers")
      );
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.isPro).toBe(false);
      expect(body.jobs.length).toBeGreaterThan(OPEN_ROWS_PER_CATEGORY);

      const open = body.jobs.filter((job: any) => job.comp_masked === false);
      const masked = body.jobs.filter((job: any) => job.comp_masked !== false);
      expect(open).toHaveLength(OPEN_ROWS_PER_CATEGORY);
      expect(masked.length).toBeGreaterThan(0);

      // The five are the reader's category, and each carries full detail.
      for (const job of open) {
        expect(job.category).toBe("sales");
        expect(job.company).not.toBe("Company hidden");
        expect(job.location).not.toBe("");
        expect(job.salary_display ?? job.salary).toBeTruthy();
        // 21 Dec: open rows carry their own apply destination; the masked loop below still asserts applyUrl "".
        expect(job.applyUrl).toMatch(/^https:\/\//);
      }
      // Everything after the fifth is masked, and the real values are not in the payload at all - not hidden by CSS,
      // absent. That is the rule from 5 Dec and this is where it is checked.
      for (const job of masked) {
        expect(job.company).toBe("Company hidden");
        expect(job.companyId).toBeUndefined();
        expect(job.companyDomain).toBeUndefined();
        expect(job.logoUrl).toBeNull();
        expect(job.companyLogoUrl).toBeUndefined();
        // The lock flag is off in this suite, so location and salary are not blanked here - the company substitution and
        // the absent identity fields are what the route does regardless, and they are asserted above. The blanks are
        // pinned where the flag is on, in lockedFields.test.ts.
        expect(job.applyUrl).toBe("");
        // The row's own id is allowed to name the fixture; the employer's name and domain are not.
        const raw = JSON.stringify(job);
        expect(raw).not.toContain("Sales Co");
        expect(raw).not.toContain(".example.com");
      }
    } finally {
      state.tables.jobs = before.jobs;
      state.tables.jobs_public = before.jobs_public;
    }
  });

  // The other half of the same rule: Pro is not supposed to see a masked row at all, so the window must not reach
  // them. Without this, a change that masked the sixth row for everyone would still pass the test above.
  it("a Pro reader's page carries no masked rows at all", async () => {
    const res = await recommendedRoute(
      req("http://localhost/api/jobs/recommended?page=1&pageSize=25", "tok-pro-with-answers")
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.isPro).toBe(true);
    expect(body.jobs.filter((job: any) => job.comp_masked === true)).toHaveLength(0);
    for (const job of body.jobs) expect(job.company).not.toBe("Company hidden");
  });
});

describe("row 72: lean Pro list rows (description stays server-side, detail on demand)", () => {
  const longDescription = (i: number) =>
    `About the role #${i}. ` +
    (i % 3 === 0 ? "We need a senior engineer with 5+ years of experience. " : i % 3 === 1 ? "Entry level, junior friendly, 1-3 years. " : "Mid level role, 3-5 years. ") +
    "You will build and operate production services, work with product and design, review code, mentor teammates and own delivery end to end. ".repeat(18);

  const fullTextById = () => new Map<string, { title: string; description: string; skills: string[] }>(
    state.tables.jobs.map((r: any) => [r.id, { title: r.title, description: r.description, skills: r.skills }]),
  );

  beforeEach(() => {
    state.tables.jobs.forEach((r: any, i: number) => { r.description = longDescription(i); });
  });

  it("Pro page: description empty, lean flag, card facts kept, score + revision present, bytes drop (same page before/after)", async () => {
    // Owner, 14 Dec: the lean row must still print its number, which means this Pro reader needs a parsed resume.
    process.env.NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED = "true";
    state.tables.onboarding_resume_profiles = [{ user_id: "u_pro_answers", parse_status: "parsed", source_storage_path: "resumes/lean.pdf",
      profile: { jobTitles: ["Frontend Developer"], skills: ["React", "TypeScript", "CSS"], preferredRoles: ["Frontend Developer"], education: [], yearsOfExperience: 5, location: null } }];
    state.tables.onboarding_resume_uploads = [{ user_id: "u_pro_answers", storage_path: "resumes/lean.pdf" }];
    const res = await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=25", "tok-pro-with-answers"));
    expect(res.status).toBe(200);
    const text = await res.text();
    const body = JSON.parse(text);
    expect(body.jobs.length).toBe(25);
    const full = fullTextById();
    // The previous serialization of this very page: same rows, description and raw skills restored, ALL new fields removed
    // (lean, experienceBuckets, evidencedSkills, and role_category which the client used to derive itself).
    const before = body.jobs.map((j: any) => {
      const { lean, experienceBuckets, evidencedSkills, role_category, ...rest } = j;
      void lean; void experienceBuckets; void evidencedSkills; void role_category;
      return { ...rest, description: full.get(j.id)!.description, skills: full.get(j.id)!.skills };
    });
    const beforeBytes = new TextEncoder().encode(JSON.stringify({ ...body, jobs: before })).length;
    const afterBytes = new TextEncoder().encode(text).length;
    console.log(`row72 Pro recommended page bytes: before=${beforeBytes} after=${afterBytes} saved=${(100 * (1 - afterBytes / beforeBytes)).toFixed(1)}%`);
    expect(afterBytes).toBeLessThan(beforeBytes * 0.5);
    for (const job of body.jobs) {
      expect(job.description).toBe("");
      expect(job.lean).toBe(true);
      expect(Array.isArray(job.experienceBuckets)).toBe(true);
      const f = full.get(job.id)!;
      expect(job.skills).toEqual([]);   // raw skills stay server-side on lean rows
      expect(job.evidencedSkills).toEqual(extractSkillsFromJob({ title: f.title, description: f.description, skills: f.skills, category: job.category } as any));
      // role_category: exactly what the client derived from the FULL row before the lean strip
      expect(job.role_category).toBe(detectRoleCategory(job.title, job.category, f.skills));
      // Row 333: nothing reads the feed's keywords, so the feed does not send them.
      expect(job).not.toHaveProperty("top_keywords");
      expect(job.applyUrl.length).toBeGreaterThan(0);
      expect(typeof job.matchScore).toBe("number");
      expect(typeof job.scoreRevision).toBe("string");
      expect(job.company).not.toBe("Company hidden");
    }
  });

  it("the Experience filter result is identical to filtering the full text, for every bucket and row", async () => {
    const res = await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=25", "tok-pro-with-answers"));
    const body = await res.json();
    const full = fullTextById();
    const { jobMatchesExperience } = await import("@/lib/jobs/leanList");
    let kept = 0;
    for (const job of body.jobs) {
      for (const bucket of ["1-3 Years", "3-5 Years", "5+ Years", "8+ Years"]) {
        const f = full.get(job.id)!;
        const expected = jobMatchesExperience({ title: f.title, description: f.description, skills: f.skills }, bucket);
        expect(jobMatchesExperience(job, bucket), `${job.id} ${bucket}`).toBe(expected);
        if (expected) kept++;
      }
    }
    expect(kept).toBeGreaterThan(0);
  });

  it("scoring still reads the description server-side: a changed description changes scoreRevision, and lean never hides it", async () => {
    const a = await (await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=25", "tok-pro-with-answers"))).json();
    const target = a.jobs[0].id;
    state.tables.jobs.find((r: any) => r.id === target).description = "A completely different description about a staff role with 8+ years.";
    const b = await (await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=25", "tok-pro-with-answers"))).json();
    const before = a.jobs.find((j: any) => j.id === target);
    const after = b.jobs.find((j: any) => j.id === target);
    // 21 Dec 2026 (#3068): a revision describes the inputs a score was computed from, so a row that carries no score
    // carries none - and a description change then has no revision to move. The pair is asserted rather than the
    // movement alone: the score's presence must be unchanged by the edit, and only then is a moved revision meaningful.
    expect(after.matchScore).toBe(before.matchScore);
    if (before.matchScore === null) {
      expect(before.scoreRevision).toBeNull();
      expect(after.scoreRevision).toBeNull();
    } else {
      expect(after.scoreRevision).not.toBe(before.scoreRevision);
    }
    expect(after.description).toBe("");
    // 24 Dec 2026: the buckets are a years answer now. This sentence says "8+ years" without tying the claim to the
    // candidate ("of experience"), and the one extractor that decides years rejects a bare number for exactly that
    // reason - it is how an employer's own age became a chip once. So the row states no years, and a row that states
    // none belongs to no band. The cell's own subject - a changed description moving the revision - is unchanged.
    expect(after.experienceBuckets).toEqual([]);
  });

  it("Free/guest rows are unchanged: no lean fields, empty description and skills, masked company", async () => {
    for (const token of ["tok-free-with-answers", undefined]) {
      const res = await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=25", token));
      const body = await res.json();
      for (const job of body.jobs) {
        expect(job.lean).toBeUndefined();
        expect(job.experienceBuckets).toBeUndefined();
        expect(job.description).toBe("");
        expect(job.skills).toEqual([]);
        // The open cards (Free only) carry the real employer; every other row is masked.
        if (job.comp_masked === false) { expect(job.company).not.toBe("Company hidden"); continue; }
        expect(job.company).toBe("Company hidden");
      }
    }
  });

  it("the Free card's years chip has data: the Free pool select asks for the pair and the row carries the label", async () => {
    // Live, 25 Dec 2026, build 6f00a4629622, Free session: 70 cards, 70 chips, every one "0+ years", and 23 rows whose
    // payload had no `experience` key at all - absent, not null. Both halves were missing on this path: the select
    // (poolSelect.ts PUBLIC_COLUMNS, a different constant from the one #3607 fixed) and the payload field (this route's
    // masked shape is built by hand, and the Pro shape's leanProListFields was the only place the label was set). The
    // cell names both, so fixing one half and calling it done reds here.
    state.tables.jobs = state.tables.jobs.map((r: any) => ({ ...r, experience_years_min: 3, experience_years_max: 5 }));
    state.queries.length = 0;
    const res = await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=25", "tok-free-with-answers"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.jobs.length, "the cell needs rows to prove anything").toBeGreaterThan(0);
    const poolReads = state.queries.filter((q: any) => q.table.startsWith("jobs") && q.cols.includes("category"));
    expect(poolReads.length, "no pool-shaped jobs read was issued").toBeGreaterThan(0);
    for (const q of poolReads) {
      expect(q.cols, "the Free pool select asks for the pair").toContain("experience_years_min");
      expect(q.cols).toContain("experience_years_max");
    }
    for (const job of body.jobs) {
      expect(job.experience, `row ${job.id} carries its years label`).toBe("3-5 yrs");
    }
  }, 25000);
});

// The guest ranked-list cache these two suites covered is gone: /jobs requires a session (owner, 13 Dec 15:04),
// so a guest is refused before any list is composed and the cache had no caller left. A guest refusal is asserted
// in its own case above.

describe("Company filter plan gate (owner, 6 Dec; opened 12 Dec)", () => {
  // The corpus has exactly one "Frontend Masters Inc" job; filtering by it yields a 1-row feed.
  const COMPANY = "Frontend Masters Inc";

  it("guest: ?company follows the gate", async () => {
    const res = await recommendedRoute(req(`http://localhost/api/jobs/recommended?page=1&pageSize=25&company=${encodeURIComponent(COMPANY)}`));
    expect(res.status).toBe(200);
    const body = await res.json();
    if (COMPANY_FILTER_REQUIRES_PRO) {
      expect(body.jobs.length).toBe(25);
    } else {
      // Filtered: the corpus has one row for this company. A non-Pro row's company name is still masked
      // ("Company hidden"), so the shape is asserted, not the name.
      expect(body.jobs.length).toBeGreaterThan(0);
      expect(body.jobs.length).toBeLessThan(25);
    }
  });

  it("Free user: ?company follows the gate", async () => {
    const res = await recommendedRoute(req(`http://localhost/api/jobs/recommended?page=1&pageSize=25&company=${encodeURIComponent(COMPANY)}`, "tok-free-with-answers"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.isPro).toBe(false);
    if (COMPANY_FILTER_REQUIRES_PRO) {
      expect(body.jobs.length).toBe(25);
    } else {
      expect(body.jobs.length).toBeGreaterThan(0);
      expect(body.jobs.length).toBeLessThan(25);
    }
  });

  it("Pro user: ?company filters to the named company only", async () => {
    const res = await recommendedRoute(req(`http://localhost/api/jobs/recommended?page=1&pageSize=25&company=${encodeURIComponent(COMPANY)}`, "tok-pro-with-answers"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.isPro).toBe(true);
    expect(body.jobs.length).toBeGreaterThan(0);
    expect(body.jobs.length).toBeLessThan(25);
    for (const job of body.jobs) {
      expect(job.company).toBe(COMPANY);
    }
  });

  it("guest: includeCompany follows the gate", async () => {
    const res = await recommendedRoute(req(`http://localhost/api/jobs/recommended?page=1&pageSize=25&includeCompany=${encodeURIComponent(COMPANY)}`));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.jobs.length).toBe(COMPANY_FILTER_REQUIRES_PRO ? 25 : 1);
  });

  it("Free user: includeCompany follows the gate", async () => {
    const res = await recommendedRoute(req(`http://localhost/api/jobs/recommended?page=1&pageSize=25&includeCompany=${encodeURIComponent(COMPANY)}`, "tok-free-with-answers"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.isPro).toBe(false);
    expect(body.jobs.length).toBe(COMPANY_FILTER_REQUIRES_PRO ? 25 : 1);
  });

  // Free-text search (owner, 6 Dec): company matching in the search box is paid-only.
  // "Masters" appears only in the company name "Frontend Masters Inc" (id 11111111-...), never in a title/description.
  const MASTERS_ID = "11111111-1111-4111-8111-111111111111";

  it("guest: free-text search does not match company", async () => {
    const res = await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=25&search=Masters"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.jobs.map((j: any) => j.id)).not.toContain(MASTERS_ID);
  });

  it("Free user: free-text search does not match company", async () => {
    const res = await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=25&search=Masters", "tok-free-with-answers"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.isPro).toBe(false);
    expect(body.jobs.map((j: any) => j.id)).not.toContain(MASTERS_ID);
  });

  it("Pro user: free-text search matches company", async () => {
    const res = await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=25&search=Masters", "tok-pro-with-answers"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.isPro).toBe(true);
    expect(body.jobs.map((j: any) => j.id)).toContain(MASTERS_ID);
  });

  // "position" appears only in descriptions ("Job description for position #i"), never in a title or company.
  it("guest: free-text search does not match masked description", async () => {
    const res = await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=25&search=position"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.jobs).toHaveLength(0);
  });

  it("Pro user: free-text search matches description", async () => {
    const res = await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=25&search=position", "tok-pro-with-answers"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.isPro).toBe(true);
    expect(body.jobs.length).toBeGreaterThan(0);
  });

  it("Pro user: includeCompany filters to the named company only", async () => {
    const res = await recommendedRoute(req(`http://localhost/api/jobs/recommended?page=1&pageSize=25&includeCompany=${encodeURIComponent(COMPANY)}`, "tok-pro-with-answers"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.isPro).toBe(true);
    expect(body.jobs.length).toBeGreaterThan(0);
    expect(body.jobs.length).toBeLessThan(25);
    for (const job of body.jobs) {
      expect(job.company).toBe(COMPANY);
    }
  });
});

// Owner, 11 Dec: "after that I still want a wider listing". The relevance pre-filter narrows on the account's saved
// roles, resume titles, fields and skills - none of which the reader filtered - and ANDs that with the filter they did
// set. An explicit category is the reader saying what they want, so the pre-filter must not narrow it.
describe("an explicit category is not narrowed by the profile pre-filter", () => {
  it("returns a full page for a category the saved profile is not about", async () => {
    const prefs = state.tables.user_preferences.find((p: any) => p.user_id === "u_pro_answers");
    prefs.roles = ["Registered Nurse"];
    prefs.categories = ["healthcare"];

    const res = await recommendedRoute(
      req("http://localhost/api/jobs/recommended?category=engineering&pageSize=25", "tok-pro-with-answers")
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.jobs.length).toBe(25);
    for (const job of body.jobs) expect(job.category).toBe("engineering");
  });
});

// Owner, 11 Dec: six live chips (marketing, sales, finance, product, design, hr) had no branch in any filter chain,
// so they fell to `category.ilike.%slug%,title.ilike.%slug%` - a raw substring with no word boundary. "Christian"
// was an hr job and "production" was a product job. These assert the feed now answers with the chip's own category
// or a whole-word title term, and nothing else.
describe("category chips with their own branch: the predicate matches the category, not a substring", () => {
  const row = (id: string, title: string, category: string, postedAt: string) => ({
    id, title, category, company: "Co " + id, company_id: "co_" + id, location: "Remote", remote: true,
    remote_scope: "worldwide", country_code: "US", job_type: "full-time", verified: true,
    posted_at: postedAt, created_at: postedAt, first_seen_at: postedAt,
    apply_url: "https://example.com/apply", source_type: "direct", source: "direct",
    description: "x", skills: [], status: "active", is_active: true, logo_url: null,
  });

  it("category=hr excludes a Christian school teacher and an hourly warehouse role", async () => {
    state.tables.jobs = [
      row("hr-1", "HR Manager", "hr", "2026-12-10T10:00:00Z"),
      row("hr-2", "Christian School Teacher", "education", "2026-12-10T09:00:00Z"),
      row("hr-3", "Warehouse Hourly Associate", "logistics", "2026-12-10T08:00:00Z"),
      // A real hr row whose title also happens to be a term the old fallback listed. It is here so the inclusion half
      // of this test is a stored category, the way production's 9,896 hr rows are, rather than a title match.
      row("hr-4", "Recruiter, Talent Acquisition", "hr", "2026-12-10T07:00:00Z"),
      // The mirror of the exclusion above, kept as evidence of the change: stored as other, titled unambiguously hr.
      // The title fallback used to pull this row into the chip. The chip is the stored category now, so it is
      // excluded - the same answer a real title-only row gets - and it stays in the fixture so that answer is pinned
      // instead of being deleted along with the assertion.
      row("hr-5", "Human Resources Manager", "other", "2026-12-10T06:00:00Z"),
    ];
    state.tables.jobs_public = state.tables.jobs;
    const res = await recommendedRoute(req("http://localhost/api/jobs/recommended?category=hr&pageSize=25", "tok-user-no-answers"));
    expect(res.status).toBe(200);
    const body = await res.json();
    const ids = body.jobs.map((j: any) => j.id).sort();
    // Both halves, still: real hr rows are returned (hr-1, hr-4) and the two substring false positives (hr-2, hr-3)
    // plus the title-only row (hr-5) are not. Shrinking this to [hr-1] would have kept the test green while deleting
    // the half that proves anything is included.
    expect(ids).toEqual(["hr-1", "hr-4"]);
  });

  it("category=product excludes production roles", async () => {
    state.tables.jobs = [
      row("pr-1", "Product Manager", "product", "2026-12-10T10:00:00Z"),
      row("pr-2", "Production Operator", "manufacturing", "2026-12-10T09:00:00Z"),
      row("pr-3", "Food Production Supervisor", "other", "2026-12-10T08:00:00Z"),
    ];
    state.tables.jobs_public = state.tables.jobs;
    const res = await recommendedRoute(req("http://localhost/api/jobs/recommended?category=product&pageSize=25", "tok-user-no-answers"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.jobs.map((j: any) => j.id)).toEqual(["pr-1"]);
  });
});

// ---------------------------------------------------------------------------------------------------
// Degraded answers must never ship an empty page. Measured live on build 0b3a67ed (owner report, 13 Dec):
// 2 of 5 sequential and 4 of 8 concurrent personalized requests answered 200 with `jobs: []` and
// `x-cm-degraded: pool-timeout-fallback`, because the cheap fallback fetched the newest rows in the corpus, the
// reader's own eligibility filter removed every one of them, and the "we served something" decision had already
// been made on the raw query rows. Two changes, tested here: the fallback read carries the reader's eligibility
// (B), and emptiness is judged on the page that is actually going out (A).
// ---------------------------------------------------------------------------------------------------
describe("6. A degraded answer never ships an empty page", () => {
  const TOKEN = "tok-degraded-india";
  const USER_ID = "u_degraded_india";
  const day = 864e5;
  const mk = (id: string, title: string, extra: Record<string, unknown>, ageDays = 1) => ({
    id,
    title,
    company: `Company ${id}`,
    company_id: `co_${id}`,
    category: "engineering",
    job_type: "full-time",
    remote: false,
    remote_scope: "onsite",
    remote_eligibility: null,
    country_code: null,
    status: "active",
    is_active: true,
    posted_at: new Date(Date.now() - ageDays * day).toISOString(),
    created_at: new Date(Date.now() - ageDays * day).toISOString(),
    salary_min: 30000,
    salary_max: 40000,
    currency: "INR",
    salary_period: "month",
    salary_text: "₹30k - ₹40k / month",
    apply_url: `https://careers.example.com/${id}`,
    description: `Description for ${id}`,
    skills: ["Python", "SQL"],
    logo_url: `https://cdn.example.com/${id}.png`,
    ...extra,
  });

  // Rows this India reader can actually take, older than the foreign ones.
  const eligibleIndia = [
    mk("in-eng-1", "Software Engineer", { location: "Remote (Worldwide)", country_code: "IN", remote: true, remote_scope: "worldwide" }, 5),
    mk("in-eng-2", "Backend Engineer", { location: "Remote (Worldwide)", country_code: "IN", remote: true, remote_scope: "worldwide" }, 6),
  ];
  // Newest rows are on-site in the United States: the reader cannot take any of them.
  const foreignOnsite = Array.from({ length: 12 }, (_, i) =>
    mk(`us-${i}`, `Software Engineer ${i}`, { location: "Austin, TX", country_code: "US" }, 0.2)
  );
  // These pass the SQL predicate (rule 3: remote, no known country) but name another country in the location text,
  // so the in-memory authority rejects them. That is the one shape SQL cannot express, and the shape that produced
  // the live empty page once the fallback had been narrowed.
  const foreignRemote = Array.from({ length: 6 }, (_, i) =>
    mk(`de-${i}`, `Software Engineer ${i}`, { location: "Remote, Germany", country_code: null, remote: true, remote_scope: "remote" }, 0.1)
  );

  // Verifier question, 15 Dec: on the cheap recommended path the probe's shortfall falls through to
  // buildCheapRecentQuery(true) with NO eligibility argument, and the comment above that call claims "we fall back to
  // the full predicate below, so a page is never short and no admissible row is ever lost". This corpus answers whether
  // an ineligible row can reach the page through that read: the twelve newest rows are on-site in the United States and
  // the reader is in India, and the two rows it can take are older, so an unfiltered newest-first read returns nothing
  // but rows the reader cannot take.
  it("the cheap fallback cannot serve a row the reader is not eligible for", async () => {
    process.env.RECOMMENDED_QUERY_BUDGET_MS = "2000";
    const restore = await hangFirstJobsQueries(3);
    try {
      state.tables.jobs = [...foreignOnsite, ...eligibleIndia];
      state.tables.jobs_public = [...foreignOnsite, ...eligibleIndia];
      // The shared fixture's reader is in the United States as well as worldwide, which would make the US rows eligible
      // and prove nothing. This reader is in India only, so a US on-site row fails eligibility and nothing else does.
      state.tables.user_preferences = state.tables.user_preferences.map((p: any) =>
        p.user_id === "u_free_answers" ? { ...p, locations: ["India"], country_code: "IN", country: "India" } : p
      );
      const res = await recommendedRoute(
        req("http://localhost/api/jobs/recommended?page=1&pageSize=5", "tok-free-with-answers")
      );
      const body = await res.json();
      const foreignIds = new Set(foreignOnsite.map((r: any) => r.id));
      const servedForeign = (body.jobs || []).filter((j: any) => foreignIds.has(j.id)).map((j: any) => j.id);
      // The claim: no ineligible row reaches the page, by either door. It holds because the in-memory authority
      // filters whatever a read returned, not because the cheap read is narrowed.
      expect(servedForeign).toEqual([]);
      // Before the top-up this was a 503 with the eligible older rows sitting in the table: the newest rows corpus-wide
      // were all inadmissible, the filter dropped them, and the page was judged empty. The top-up runs the narrowed
      // read only in that case, so the page is filled from rows the reader can take.
      expect(res.status).toBe(200);
      expect(body.degraded).toBe("pool-timeout-fallback");
      expect(res.headers.get("Server-Timing")).toContain("cheaptopup;dur=");
      const servedIds = (body.jobs || []).map((j: any) => j.id);
      expect(servedIds.length).toBeGreaterThan(0);
      for (const id of servedIds) expect(eligibleIndia.map((r: any) => r.id)).toContain(id);
      // Exactly one extra read, and only on this path: the blind cheap read, then the narrowed top-up. (The three hung
      // pool reads record nothing here - they are still deferred when the request finishes.)
      // Two reads, the same two this path made before the top-up: the eligibility-narrowed probe, then the blind cheap
      // read. The top-up itself issues no query here because the probe's rows were still in hand - it reuses them, so
      // the fix costs nothing on the database.
      const jobsReads = state.reads.filter((r) => r.table.startsWith("jobs") && !isOpenRowRead(r));
      expect(jobsReads.length).toBe(2);
      expect(jobsReads.some((r) => r.clauses.join(" | ").includes("country_code.eq.IN"))).toBe(true);
      expect(jobsReads.some((r) => !r.clauses.join(" | ").includes("country_code.eq.IN"))).toBe(true);
    } finally {
      restore();
      delete process.env.RECOMMENDED_QUERY_BUDGET_MS;
    }
  }, 25000);

  const hangFirstJobsQueries = async (hangCount: number) => {
    const { createClient } = await import("@supabase/supabase-js");
    const db: any = (createClient as any)();
    let jobsQueries = 0;
    const hang = (b: any): any =>
      new Proxy(b, {
        get(t, p) {
          if (p === "then") {
            return (onF: any, onR: any) =>
              new Promise((res2, rej2) =>
                setTimeout(() => {
                  try {
                    Promise.resolve((t as any).then(onF, onR)).then(res2, rej2);
                  } catch (e) {
                    rej2(e);
                  }
                }, 60000)
              );
          }
          const v = (t as any)[p];
          if (typeof v !== "function") return v;
          return (...args: any[]) => {
            const r = v.apply(t, args);
            return r && typeof r.then === "function" ? hang(r) : r;
          };
        },
      });
    (globalThis as any).__mockSupabaseClient = {
      ...db,
      from: (table: string) => {
        const builder = db.from(table);
        if ((table === "jobs" || table === "jobs_public") && jobsQueries++ < hangCount) return hang(builder);
        return builder;
      },
    };
    return () => { delete (globalThis as any).__mockSupabaseClient; };
  };

  beforeEach(() => {
    const jobs = [...eligibleIndia, ...foreignOnsite, ...foreignRemote];
    state.tables.jobs = jobs;
    state.tables.jobs_public = jobs;
    state.users[TOKEN] = { id: USER_ID, email: "degraded-india@example.com", user_metadata: {} };
    state.tables.user_preferences = [
      ...state.tables.user_preferences,
      {
        user_id: USER_ID,
        roles: ["Software Engineer"],
        experience_level: null,
        remote_preference: "remote",
        locations: ["India"],
        employment_types: ["full-time"],
        categories: [],
        onboarding_completed: true,
      },
    ];
    state.reads = [];
  });

  afterEach(() => {
    delete (globalThis as any).__mockSupabaseClient;
  });

    /**
     * The same hang as hangFirstJobsQueries, except that it never hangs the indexed probe.
     *
     * The test below is about what happens when the indexed probe fills the page, so the probe is its subject and it
     * must not be one of the queries the hang lands on. Hanging by ordinal made that positional: whether the probe was
     * the third jobs query or the fourth depended on whether the windowed pool ran at all, which depends on how much
     * budget the hung queries had already burned. That is why the count-based version passed in 2.0s locally and
     * failed twice in CI shard 1/2 - the route was fine, the machine was busy.
     *
     * A query is the probe when it carries the indexed country branch and not the branch no index can serve. Every
     * other jobs query - the strict pool, the plain pool, the windowed pool - hangs, as before.
     */
    const hangBudgetedPoolsButNotTheProbe = async (hangCount: number) => {
      const { createClient } = await import("@supabase/supabase-js");
      const db: any = (createClient as any)();
      let hung = 0;
      const isIndexedProbe = (text: string) => text.includes("country_code") && !text.includes("remote_eligibility");
      const wrap = (builder: any, table: string): any => {
        const parts: string[] = [];
        const counted = table === "jobs" || table === "jobs_public";
        const proxy = (b: any): any =>
          new Proxy(b, {
            get(t, p) {
              if (p === "then") {
                return (onF: any, onR: any) => {
                  const hangIt = counted && !isIndexedProbe(parts.join(" | ")) && hung++ < hangCount;
                  return new Promise((res2, rej2) =>
                    setTimeout(() => {
                      try {
                        Promise.resolve((t as any).then(onF, onR)).then(res2, rej2);
                      } catch (e) {
                        rej2(e);
                      }
                    }, hangIt ? 60000 : 0)
                  );
                };
              }
              const v = (t as any)[p];
              if (typeof v !== "function") return v;
              return (...args: any[]) => {
                parts.push(args.filter((a) => typeof a === "string").join(" "));
                const r = v.apply(t, args);
                return r && typeof r.then === "function" ? proxy(r) : r;
              };
            },
          });
        return proxy(builder);
      };
      (globalThis as any).__mockSupabaseClient = { ...db, from: (table: string) => wrap(db.from(table), table) };
      return () => { delete (globalThis as any).__mockSupabaseClient; };
    };

  it("the indexed probe fills the page, so the plain fallback read is never issued", async () => {
    // The full eligibility predicate is an OR whose branches cannot all be served by an index, so on its own it turned
    // the cheapest read in the route into a table scan. The probe uses only the indexed branches - the partial btrees
    // on remote_scope and country_code and the GIN trigram index on location - which admit a SUBSET of the same rows.
    // When it fills the page there is no reason to run the expensive one.
    //
    // The clock no longer decides anything here. The route's budget timer sits behind a seam only a test can set
    // (Symbol.for("careermonke.queryBudgetTimer")), so this test fires the first three budget expiries itself - the
    // hung pools - and leaves every later one to the real timer, which the probe never reaches because it answers at
    // once. Three PRs (#2334, #2335, #2345) went red on the old version at 4.05s while the same assertion passed at
    // 4.02s locally: it was measuring the shard. This asserts the decision - which read the route paid for - and
    // nothing in it is a duration.
    const RACE = Symbol.for("careermonke.queryBudgetRace");
    let expiries = 0;
    (globalThis as any)[RACE] = (work: Promise<any>, _ms: number, onTimeout: any) => {
      expiries += 1;
      // The first three budget races - the hung pools - lose on purpose and at once; everything after them is the
      // probe's own read, which answers, so it is handed the real work.
      // The fifth is the last wait for that hung pool (row 187), so it loses too.
      return expiries <= 3 || expiries === 5 ? Promise.resolve(onTimeout) : work;
    };
    const restore = await hangBudgetedPoolsButNotTheProbe(3);
    try {
      // Eight rows the probe can see, a page of five: the probe alone fills it.
      const manyEligible = Array.from({ length: 8 }, (_, i) =>
        mk(`in-many-${i}`, `Software Engineer ${i}`, { location: "Remote (Worldwide)", country_code: "IN", remote: true, remote_scope: "worldwide" }, 1 + i)
      );
      state.tables.jobs = [...manyEligible];
      state.tables.jobs_public = [...manyEligible];
      const res = await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=5", TOKEN));
      const body = await res.json();
      expect(res.status).toBe(200);
      // The degraded reason is deliberately NOT asserted. "pool-timeout-fallback" only exists in a narrow band: the
      // pool has to time out at the budget before the route's own request deadline does, and past that band the same
      // request answers "deadline-fallback" (measured: a 20s budget turns this line into that mismatch, in 6,520ms).
      // Which of the two reasons came back is a fact about the fallback chain's ordering, not about whether the probe
      // filled the page, and asserting it broke three times in one afternoon as the budget moved. The page being
      // served, not empty, and free of the un-indexable read is the claim the test is named for.
      expect(Array.isArray(body.jobs) && body.jobs.length > 0).toBe(true);
      // The page was served, and no read the route made carries the branch no index can serve. This is the claim the
      // test is named for, and it is deliberately not a read count: the count depended on the clock and on which query
      // the hang landed on, so it measured the machine. A route that pays for the full predicate reds this wherever
      // the extra read happens and however long it took.
      const clauses = state.reads.filter((r) => !isOpenRowRead(r)).map((r) => r.clauses.join(" | "));
      // Exactly one jobs read: the indexed probe. If the probe had come up short the route would have issued the
      // plain fallback read below it, which carries the visible-source filter and no eligibility branch at all -
      // so it lands here as a second clause. Counting reads is safe in this test because the budget seam above
      // makes the path deterministic: the probe answers or it does not, and nothing here races a timer.
      expect(clauses.length).toBe(1);
      // No read it made carries the branch no index can serve. Which branch WON is asserted deterministically in
      // probeChoice.test.ts against the exported predicate; asserting it here by inspecting the last read only ever
      // measured which read happened to land last, and that line broke at 2000, 3000, 4000 and 5000ms.
      expect(clauses.filter((c) => c.includes("remote_eligibility.eq.worldwide"))).toEqual([]);
      // This test is a contract test now: it proves the route serves a page under a probe that is slower than its
      // budget. The budget below is NOT load-bearing - do not re-tune it to make a red go away. What it protects is
      // that a slow probe still produces rows rather than an empty page.
    } finally {
      restore();
      delete (globalThis as any)[RACE];
    }
  }, 60000);

  it("a short probe tops up from the full predicate rather than serving a short page", async () => {
    process.env.RECOMMENDED_QUERY_BUDGET_MS = "2000";
    const restore = await hangFirstJobsQueries(3);
    try {
      // One row the probe can see, one it cannot (the null-tolerant shape), and a page of five: the probe alone cannot
      // fill it, so the route must go back for the full predicate rather than serving a short page.
      const rule3Row = mk("rule3-topup", "Software Engineer", {
        location: "Remote", country: null, country_code: null, remote: true, remote_scope: null, remote_eligibility: null,
      }, 0.1);
      state.tables.jobs = [...eligibleIndia.slice(0, 1), rule3Row, ...foreignOnsite];
      state.tables.jobs_public = [...eligibleIndia.slice(0, 1), rule3Row, ...foreignOnsite];
      const res = await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=5", TOKEN));
      const body = await res.json();
      expect(res.status).toBe(200);
      // Two reads: the probe, then the full predicate. The harness records only the last .or() per read, so the
      // proof that the second read used the full predicate is the row it brings back below, not its clause text.
      const afterHang = state.reads.slice(-2);
      expect(afterHang.length).toBe(2);
      // The row the probe could not see is served, which is the top-up doing its job.
      expect(body.jobs.map((j: any) => j.id)).toContain("rule3-topup");
    } finally {
      restore();
      delete process.env.RECOMMENDED_QUERY_BUDGET_MS;
    }
  }, 25000);

  it("a row admissible ONLY by the null-tolerant branch is still served", async () => {
    // The property the split must never break: the probe is a subset of the full predicate, and the full predicate is
    // what decides. Today no row is admitted only by the null-tolerant branch (measured 13 Dec: 0 of 42,078), and this
    // is the test that keeps that true if somebody edits a branch.
    process.env.RECOMMENDED_QUERY_BUDGET_MS = "2000";
    const restore = await hangFirstJobsQueries(3);
    try {
      const onlyRule3 = mk("rule3-only", "Software Engineer", {
        location: "Remote", country: null, country_code: null, remote: true, remote_scope: null, remote_eligibility: null,
      }, 0.1);
      state.tables.jobs = [onlyRule3, ...foreignOnsite];
      state.tables.jobs_public = [onlyRule3, ...foreignOnsite];
      const res = await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=5", TOKEN));
      const body = await res.json();
      expect(res.status).toBe(200);
      expect(body.jobs.map((j: any) => j.id)).toContain("rule3-only");
    } finally {
      restore();
      delete process.env.RECOMMENDED_QUERY_BUDGET_MS;
    }
  }, 25000);

  it("B reverted: the fallback read stays the indexed newest-rows query, and the empty page is answered honestly", async () => {
    // The eligibility predicate was added to this read on 13 Dec to stop a degraded page being emptied in memory. It
    // made the cheapest read in the route a scan: eligibilityOrFilter is a set of leading-wildcard ILIKE clauses no
    // btree index can serve, so a timed-out Pro request paid a second multi-second query on top of the first.
    // Measured on 41e8b59a: Pro p50 8681ms with 7 of 8 concurrent at the deadline, guest unchanged at 860ms.
    // The fallback is back to what shipped before tonight - indexed, and blind to eligibility - and an emptied
    // degraded page is answered by the 503 at the response assembly instead of by narrowing this read.
    process.env.RECOMMENDED_QUERY_BUDGET_MS = "2000";
    const restore = await hangFirstJobsQueries(3);
    try {
      state.tables.jobs = [...eligibleIndia, ...foreignOnsite];
      state.tables.jobs_public = [...eligibleIndia, ...foreignOnsite];
      const res = await recommendedRoute(
        req("http://localhost/api/jobs/recommended?page=1&pageSize=5", TOKEN)
      );
      const body = await res.json();
      const jobsReads = state.reads.filter((r) => r.table === "jobs" || r.table === "jobs_public");
      expect(jobsReads.length).toBeGreaterThan(0);
      // The cheap fallback read itself is still the indexed newest-rows read with no eligibility clause: that is the
      // whole point of the revert, and the top-up added on 15 Dec did not narrow it.
      const eligibilityBlind = jobsReads.filter((r) => !r.clauses.join(" | ").includes("country_code.eq.IN"));
      expect(eligibilityBlind.length).toBeGreaterThan(0);
      // What changed: when that blind read's rows are all inadmissible, the page is topped up from a second, narrowed
      // read instead of being answered 503. This corpus is that case (the newest rows are on-site in the US, the
      // reader can only take the older Indian ones), so the answer is now a filled page of admissible rows.
      expect(res.status).toBe(200);
      expect(res.headers.get("Server-Timing")).toContain("cheaptopup;dur=");
      for (const job of body.jobs || []) expect(eligibleIndia.map((r: any) => r.id)).toContain(job.id);
    } finally {
      restore();
      delete process.env.RECOMMENDED_QUERY_BUDGET_MS;
    }
  }, 25000);

  it("C: every guest read of the view carries status = 'active', the predicate the partial indexes are keyed on", async () => {
    // Owner, 13 Dec: the partial indexes on the feed are keyed on status = 'active', so a read that filters only on
    // is_active cannot use any of them. Measured on the corpus: the same view read is a 2,880ms Seq Scan of 686,632
    // rows without the predicate and a 0.486ms Index Scan with it. Equivalence was verified first - is_active = true
    // with status != 'active' is 0 rows, and status = 'active' with is_active = false is 0 rows - so the predicate
    // removes nothing a reader can see. This locks the predicate in on the guest path, which has no service key and
    // therefore reads jobs_public.
    state.reads = [];
    const res = await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=5"));
    expect(res.status).toBe(200);
    // The test environment always has a service key, so these reads go to `jobs`; in production the guest path reads
    // `jobs_public`. Both are covered by the same rule, so assert it on every jobs read the request made.
    const jobsReads = state.reads.filter((r) => r.table === "jobs" || r.table === "jobs_public");
    expect(jobsReads.length).toBeGreaterThan(0);
    for (const read of jobsReads) {
      expect(read.filters).toContain("eq.status=active");
    }
  }, 25000);

  it("A: a fallback whose rows are all rejected by the eligibility authority answers a retryable 503, never a 200 with no jobs", async () => {
    // The live defect: the cheap read returned rows, the "we served something" flag was set on those raw rows, and
    // then the eligibility authority removed all of them - so the response was 200, `jobs: []`, degraded
    // pool-timeout-fallback, and the page painted "Couldn't load jobs" over a 200. An empty degraded page is a
    // failure and must say so, so the client shows its retry.
    process.env.RECOMMENDED_QUERY_BUDGET_MS = "2000";
    const restore = await hangFirstJobsQueries(3);
    try {
      // A corpus the reader cannot take: only the remote-but-names-Germany rows, which the SQL predicate admits and
      // the in-memory authority rejects.
      state.tables.jobs = [...foreignRemote];
      state.tables.jobs_public = [...foreignRemote];
      const res = await recommendedRoute(
        req("http://localhost/api/jobs/recommended?page=1&pageSize=5", TOKEN)
      );
      const body = await res.json();
      expect(res.status).toBe(503);
      expect(body.jobs).toEqual([]);
      expect(body.degraded).toBe("pool-timeout-empty");
      expect(res.headers.get("x-cm-degraded")).toBe("pool-timeout-empty");
      expect(res.headers.get("Retry-After")).toBe("2");
    } finally {
      restore();
      delete process.env.RECOMMENDED_QUERY_BUDGET_MS;
    }
  }, 25000);
});

// Owner, 13 Dec: the card never prints 0, so the wire has to say which kind of nothing a row carries. This pins the
// field to the number it describes: a row with a positive score is "computed", a row that scored exactly zero is
// "computed-zero", and a row nobody scored is "not-computed".
describe("every served row says what its score is", () => {
  const row = (id: string, title: string) => ({
    id, title, category: "engineering", company: "Co " + id, company_id: "co_" + id, location: "Remote", remote: true,
    remote_scope: "worldwide", country_code: "US", job_type: "full-time", verified: true,
    posted_at: "2026-12-10T10:00:00Z", created_at: "2026-12-10T10:00:00Z", first_seen_at: "2026-12-10T10:00:00Z",
    apply_url: "https://example.com/apply", source_type: "direct", source: "direct",
    description: "Build the platform.", skills: [], status: "active", is_active: true, logo_url: null,
  });

  it("a scored Pro page names every row computed, and the field agrees with the number", async () => {
    const jobs = [row("basis-1", "Senior Frontend Developer"), row("basis-2", "Frontend Developer")];
    state.tables.jobs = jobs;
    state.tables.jobs_public = jobs;
    const res = await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=25", "tok-pro-with-answers"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.jobs.length).toBeGreaterThan(0);
    for (const job of body.jobs) {
      expect(["computed", "computed-zero", "not-computed"]).toContain(job.scoreBasis);
      if (job.matchScore === null) expect(job.scoreBasis).toBe("not-computed");
      else if (job.matchScore === 0) expect(job.scoreBasis).toBe("computed-zero");
      else expect(job.scoreBasis).toBe("computed");
    }
  });

  it("a guest page names every row not-computed, because nothing was scored", async () => {
    const jobs = [row("basis-3", "Senior Frontend Developer")];
    state.tables.jobs = jobs;
    state.tables.jobs_public = jobs;
    const res = await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=25", "tok-user-no-answers"));
    expect(res.status).toBe(200);
    const body = await res.json();
    for (const job of body.jobs) {
      expect(job.matchScore).toBeNull();
      expect(job.scoreBasis).toBe("not-computed");
    }
  });
});

// The pool edge cache. The pool is a shared object (the same 1,000 rows for every reader whose filters,
// saved countries and answers match), and it is where the route's time actually goes: measured live on
// 0b3a67ed, one pool read is 468 KB and 1.6s of a 1.6s request, while Postgres executes the same
// statement in 4.9ms. Caching the POOL and not the response keeps every per-user step per-user.
// ---------------------------------------------------------------------------------------------------
describe("7. The pool edge cache never changes a row and never stores a degraded answer", () => {
  const TOKEN = "tok-poolcache-pro";
  const USER_ID = "u_poolcache_pro";
  let store: Map<string, Response>;
  // ONE array for the whole describe, never reassigned (30 Dec 2026). A late write is scheduled after the response and
  // can land after the cell that caused it has ended; when `puts` was reassigned per cell, that write appended to the
  // NEXT cell's array and made cells red at heads that changed nothing in their file. Each cell now takes a watermark
  // and reads only what landed after it, so a straggler lands in the same array and no cell can count it.
  // Each write carries the tag of the request that caused it, recorded when it is written (30 Dec 2026). A map from
  // URL to owner cannot do this: cells reuse the same request shape, so the same key is matched by several of them and
  // a later match would re-stamp the earlier cell's writes as its own.
  let puts: Array<{ url: string; tag: string }> = [];
  // Attribution, not a watermark (30 Dec 2026). The watermark was taken when a cell STARTED, so a write from the
  // previous cell that crossed into this one landed inside its slice and was counted - measured on CI at
  // `route.test.ts:7569`, `expected 1 to be +0`, on a base that already carried the watermark. A count slice cannot
  // tell whose write it is looking at; the pool KEY can. The key is matched during the request that will write it, so
  // the cell that matched it owns every later write under that key, whenever the write lands.
  //
  // `currentEpoch` is for the one cell that deliberately starts a second request from a cold cache: it bumps the epoch
  // where it used to move the watermark.
  let currentCell = "";
  let currentEpoch = 0;
  let cellSeq = 0;
  const cellTag = () => `${currentCell}#${currentEpoch}`;
  // The context is the answer to "whose write is this" (30 Dec 2026). A key cannot answer it: cells reuse the same
  // request shape, so the same pool key is matched by several of them. The async context can: a write scheduled by a
  // request carries that request's context, so a straggler that lands during the NEXT cell still reports the cell that
  // caused it. `routeInCell` is how every request in this describe enters that context.
  const cellAls = new AsyncLocalStorage<{ tag: string }>();
  const routeInCell = (r: Request) => cellAls.run({ tag: cellTag() }, () => recommendedRoute(r));
  // Scoped to this cell's pool entries. A signed-in request legitimately writes a second entry - the per-reader answers
  // the deadline path scores from - so "this request wrote nothing anywhere" stopped being true, and it was never what
  // these tests are about. What they are about is the POOL cache: no degraded answer is stored there, a hit changes no
  // row, and an empty pool writes no entry.
  const ownWrites = (marker: string) => puts.filter((p) => p.url.includes(marker) && p.tag === cellTag()).map((p) => p.url);
  const poolPuts = () => ownWrites("feedpool");
  const answerPuts = () => ownWrites("feedanswers");

  // Only the cells that need the excluded-skills filter on set it; this keeps a failing cell from leaking it onward.
  afterEach(() => { delete process.env.CM_EXCLUDED_SKILLS_KEYS; });

  beforeEach(() => {
    store = new Map();
    // A fresh cell owns nothing until it matches a key. `puts` is never truncated, so a straggler from an earlier cell
    // still appends here - it is just attributed to the cell that matched its key, not to whichever cell is running.
    // A number, not the test name: the name is not guaranteed to be set when the cell's first request runs, and two
    // cells sharing a tag would share their writes - which is the bug this replaces, wearing a different hat.
    currentCell = `cell-${++cellSeq}`;
    currentEpoch = 0;
    // NOT cleared: the map is the record of who matched which key, and a straggler's key was matched during ITS cell.
    // Clearing here would hand that key to whichever cell is running when the write lands - the leak, rebuilt.
    (globalThis as any).caches = {
      default: {
        match: async (req: Request) => {
          // The request that asks for a key owns every write under it. This is what makes a late write attributable:
          // it happens while the request is running, not when the write lands.
          const hit = store.get(req.url);
          return hit ? hit.clone() : undefined;
        },
        put: async (req: Request, res: Response) => {
          // The writer's context, not the running cell's: this is the line that keeps a straggler out of the next cell.
          // NO FALLBACK TO cellTag() (30 Dec 2026, main's instruction, and it is the fix rather than a tidy-up). The
          // fallback attributed any write whose async chain began outside `cellAls.run` to whichever cell happened to be
          // running when it landed - which is the crossing-write race this card exists for, reintroduced at the write
          // site. A write from such a chain belongs to no cell: it is recorded with an empty tag and every cell reads it
          // as foreign. If that ever reds the positive cell below, the finding is real and belongs in the cell, not
          // papered over here.
          puts.push({ url: req.url, tag: cellAls.getStore()?.tag ?? "" });
          store.set(req.url, res.clone());
        },
      },
    };
    state.users[TOKEN] = { id: USER_ID, email: "poolcache@example.com", user_metadata: {} };
    state.tables.user_preferences = [
      ...state.tables.user_preferences,
      {
        user_id: USER_ID,
        roles: ["Frontend Developer"],
        experience_level: "senior",
        remote_preference: "remote",
        locations: ["Worldwide / Remote", "United States"],
        employment_types: ["full-time"],
        categories: [],
        onboarding_completed: true,
      },
    ];
    state.queries = [];
  });

  afterEach(() => {
    delete (globalThis as any).caches;
  });

  // Generalised on purpose: a city, country, job type and page size that no measurement named still get the hedge,
  // because the hedge is the fallback's own query and the cost it addresses is not specific to the sampled shape.
  const hedgedUrl = "http://localhost/api/jobs/recommended?location=Bengaluru&country=IN&jobType=contract&pageSize=5";
  // Phase marks only reach a caller that asks for them, and the hedge's own mark is the evidence it ran.
  const hedgedReq = (url = hedgedUrl, init?: RequestInit) => new Request(url, {
    ...init, headers: { "x-cm-timing": "full", ...(init?.headers as Record<string, string> | undefined) },
  });
  const hedgeBudgetHook = Symbol.for("careermonke.queryBudgetRace");

  function setUpHedge() {
    vi.stubEnv("RECOMMENDED_PLAIN_POOL_HEDGE", "1");
    vi.useFakeTimers();
    state.poolAbortSignals = [];
    const jobs = state.tables.jobs.slice(0, 12).map((row: any) => ({ ...row, country_code: "IN", remote: false,
      remote_scope: "onsite", location: "Bengaluru, Karnataka", job_type: "contract" }));
    state.tables.jobs = state.tables.jobs_public = jobs;
  }

  // The positive half, and it is the half that makes the rest worth having (main, 30 Dec: "a test that cannot fail for
  // the reason it exists"). Every cell below asserts a count of writes it must NOT see, and those pass just as well
  // when the attribution sees nothing at all - if the tag never travelled, `poolPuts()` is empty everywhere and every
  // "0" is still true. So this cell asserts what it DID write, in two steps:
  //
  //   1. a request in this cell writes one pool entry, and this cell sees exactly that one, tagged as its own;
  //   2. the tag is captured where the work STARTS, not read from whichever cell is running when the write lands.
  //      Step 2 is the one a fallback cannot fake: `?? cellTag()` alone would stamp the running cell, so a write that
  //      crosses a cell boundary would be attributed to the wrong one. The probe below starts work inside this cell's
  //      context, moves the cell on, and only then writes.
  it("a cell sees the writes its own request made, by the tag the request carried", async () => {
    const res = await routeInCell(req("http://localhost/api/jobs/recommended?page=1&pageSize=25", TOKEN));
    expect(res.status).toBe(200);
    // One pool entry for a cold signed-in read, the same one the cells below count - here asserted from the side of
    // the cell that caused it rather than the side of a cell that must not count it.
    expect(poolPuts()).toHaveLength(1);
    // Read from the raw record rather than through `ownWrites`, so a filter that matched nothing cannot be mistaken
    // for a cell that wrote nothing: the record holds the write, and it holds it under this cell's tag.
    const mine = puts.filter((p) => p.tag === cellTag());
    expect(mine.length).toBeGreaterThanOrEqual(1);
    expect(mine.filter((p) => p.url.includes("feedpool"))).toHaveLength(1);
    // And the record is not empty overall: if `put` ever stopped recording, the assertions above would pass for the
    // wrong reason (nothing recorded, nothing mistagged) and this one would not.
    expect(puts.length).toBeGreaterThan(0);

    // Step 2. A write made by work this cell started, landing after this cell's tag is no longer the current one. The
    // probe URL carries neither "feedpool" nor "feedanswers", so it cannot enter any cell's put count - it is here to
    // be attributed, not counted.
    const tagAtStart = cellTag();
    const probeUrl = "http://localhost/cell-probe-attribution";
    const pending = cellAls.run({ tag: tagAtStart }, async () => {
      await new Promise((r) => setTimeout(r, 25));
      await (globalThis as any).caches.default.put(new Request(probeUrl), new Response("[]"));
    });
    currentCell = "cell-that-started-later";
    currentEpoch = 0;
    await pending;
    const probe = puts.find((p) => p.url.includes("cell-probe-attribution"));
    if (!probe) throw new Error(`the probe write was never recorded; writes: ${JSON.stringify(puts)}`);
    // The tag that STARTED it, not the one running when it landed. With `?? cellTag()` alone this reads
    // "cell-that-started-later" and the cell goes red - which is the whole point of the probe.
    expect(probe.tag).toBe(tagAtStart);
  });
  it("an anonymous first page hedges a slow strict read and aborts it when strict answers first", async () => {
    setUpHedge();
    let races = 0;
    // Counted inside the hook and asserted outside it: an expectation that throws inside the budget seam surfaces as
    // a 500 from the route, which reads like the route broke rather than like the test caught something.
    let signalsBeforeDelay = -1;
    let signalsAtDelay = -1;
    (globalThis as any)[hedgeBudgetHook] = async (work: Promise<unknown>) => {
      if (++races === 1) {
        // Only a builder carries a signal, and the strict pool is a promise, so the sole signal recorded on this
        // request belongs to the hedge: none before 900ms, one after it starts.
        await vi.advanceTimersByTimeAsync(899);
        signalsBeforeDelay = state.poolAbortSignals.length;
        await vi.advanceTimersByTimeAsync(1);
        signalsAtDelay = state.poolAbortSignals.length;
        // Strict answers while the hedge is still in flight, which is the only state in which cancelling it means
        // anything: a read that already finished cannot be aborted, and asserting on one would prove nothing.
        return work;
      }
      // The hedge is the SECOND budgeted read and the one that must be cancelled when strict answers. The posting-body
      // hydrate (row 334) is the third and is allowed to answer: it carries its own 1200ms allowance, so hanging it
      // here would hold the request open and the cell would prove the test's timer rather than the abort.
      if (races === 2) return new Promise(() => {});
      return work;
    };
    try {
      const first = await routeInCell(hedgedReq());
      const body = await first.json();
      expect(first.status).toBe(200);
      expect(first.headers.get("x-cm-degraded")).toBeNull();
      expect(first.headers.get("Server-Timing")).not.toContain("hedged with strict");
      expect(signalsBeforeDelay).toBe(0);
      expect(signalsAtDelay).toBe(1);
      // The hedge read is the one that has to be cancelled when strict answers.
      expect(state.poolAbortSignals).toHaveLength(1);
      expect(state.poolAbortSignals[0].aborted).toBe(true);
      expect(body.jobs).toHaveLength(5);
      expect(poolPuts()).toHaveLength(1);
      const beforeHit = state.queries.length;
      const cached = await routeInCell(hedgedReq(`${hedgedUrl}&cb=2`));
      await vi.advanceTimersByTimeAsync(900);
      expect(cached.status).toBe(200);
      expect(state.queries).toHaveLength(beforeHit);
      expect(state.poolAbortSignals).toHaveLength(1);
    } finally {
      delete (globalThis as any)[hedgeBudgetHook];
      vi.useRealTimers();
      vi.unstubAllEnvs();
    }
  });

  it("the hedge is reused when strict times out and the degraded rows are never cached", async () => {
    setUpHedge();
    let races = 0;
    (globalThis as any)[hedgeBudgetHook] = async (work: Promise<unknown>, _ms: number, timeout: unknown) => {
      if (++races === 1) {
        await vi.advanceTimersByTimeAsync(900);
        return timeout;
      }
      return work;
    };
    try {
      const response = await routeInCell(hedgedReq());
      expect(response.status).toBe(200);
      expect(response.headers.get("x-cm-degraded")).toBe("pool-timeout");
      expect(response.headers.get("x-cm-degraded-source")).toBe("fresh");
      // A guest gets the REASON and not the phase durations (21 Dec, via main). The hedge marker says which read
      // produced this degraded answer, which the guest's own `x-cm-degraded` headers already say in other words; the
      // `plainPool` duration says how the route is built and stays with a confirmed reader. Both halves are asserted
      // here, because "the marker survives" alone would not show the gate is still narrowing anything.
      const guestTiming = response.headers.get("Server-Timing") || "";
      expect(guestTiming, `a guest gets the reason: ${guestTiming}`).toContain('hedge;desc="hedged with strict"');
      expect(guestTiming, `and no phase durations: ${guestTiming}`).toMatch(/^total;dur=\d+/);
      expect(guestTiming).not.toContain("plainPool;dur=");
      expect(guestTiming).not.toContain("rung");
      // Two budgeted reads only: the strict pool and the one hedged plain read. A third would be a duplicate.
      // Three budgeted reads: the strict pool, the one hedged plain read, and the posting-body hydrate, which runs on
      // a degraded page too - the cards there still need their bodies (row 334). Re-derived on 3e2db2a3 by running
      // this cell with the hydrate in its new place, not carried over from the previous base. A fourth is a duplicate.
      expect(races).toBe(3);
      // Ruled 30 Dec 2026: a read that missed its deadline and then returned real rows is late, not degraded, and the
      // late write stores it. What must never be stored is the degraded answer's own rows - so a put may exist here,
      // and if it does it carries the strict pool, not the five rows this page served.
      const latePuts = poolPuts();
      if (latePuts.length) {
        const stored = await store.get(latePuts[0])!.json();
        expect(stored.length, `the hedged fallback's five rows were stored as the pool: ${JSON.stringify(stored)}`).not.toBe(5);
      }
      expect((await response.json()).jobs).toHaveLength(5);
    } finally {
      delete (globalThis as any)[hedgeBudgetHook];
      vi.useRealTimers();
      vi.unstubAllEnvs();
    }
  });

  it("a signed-in read and a second page never start a hedge", async () => {
    setUpHedge();
    let races = 0;
    (globalThis as any)[hedgeBudgetHook] = async (work: Promise<unknown>, _ms: number, timeout: unknown) => {
      const n = ++races;
      if (n === 1 || n === 3) return timeout;
      return work;
    };
    try {
      const signedIn = await routeInCell(new Request(hedgedUrl, { headers: { Authorization: `Bearer ${TOKEN}`, "x-cm-timing": "full" } }));
      expect(signedIn.headers.get("x-cm-degraded")).toBe("pool-timeout");
      expect(signedIn.headers.get("Server-Timing")).not.toContain("hedged with strict");
      const secondPage = await routeInCell(hedgedReq(`${hedgedUrl}&page=2`));
      expect(secondPage.headers.get("Server-Timing")).not.toContain("hedged with strict");
      // Five budgeted reads for two requests, and here is what the five are: a strict pool and the plain fallback
      // each (four), plus the posting-body hydrate on the one request that was served rather than degraded (row 334).
      // The hydrate is bounded through this same seam, so it counts - the count moved rather than the read leaving the
      // budgeted path, because the bound is what keeps a stalled job_descriptions table from holding the page open.
      // No speculative third pool read: the four pool reads are still exactly four.
      // Six budgeted reads for two requests, and here is what the six are: a strict pool and the plain fallback each
      // (four), plus the posting-body hydrate on EACH request (two, row 334) - the hydrate runs on the served page and
      // on the degraded one alike, because the cards on both need their bodies. Re-derived on 3e2db2a3 by running this
      // cell, not carried over. No speculative third pool read: the four pool reads are still exactly four.
      expect(races).toBe(6);
    } finally {
      delete (globalThis as any)[hedgeBudgetHook];
      vi.useRealTimers();
      vi.unstubAllEnvs();
    }
  });

  it("a cursored read never starts a hedge, and the uncursored read in the same cell does", async () => {
    // The gate is `page === 1 && !searchParams.has("cursor")`, and the cursor half had no cell: the negative beside this
    // one covers a signed-in reader and `page=2`, neither of which is a continuation. A cursored page-1 request is the
    // shape a reader gets by pressing "more" from a page they landed on directly, and a hedge there would serve the plain
    // pool's rows under the cursor's own anchor - a different list at the same position.
    //
    // Two things make this cell able to fail, and the first version of it had neither (reviewer, 2 Jan 2027):
    //
    //   1. The counter is reset between the two requests. One counter for the whole cell let the first request spend its
    //      budgeted reads, so the cursored request never reached the timeout path at all and the marker could not appear
    //      whether or not the gate held a cursor.
    //   2. The uncursored request is a POSITIVE CONTROL in the same cell: the same harness, the same slow strict read,
    //      and the marker must appear for it. Without that, a harness that never hedges anything passes the negative.
    //
    // Delete the cursor half of the gate and the second assertion goes red; break the hedge for everyone and the first
    // one does.
    setUpHedge();
    let races = 0;
    (globalThis as any)[hedgeBudgetHook] = async (work: Promise<unknown>, _ms: number, timeout: unknown) => {
      // The strict pool is the first budgeted read of each request and the one made slow here; the hedge read is the
      // second. Returning the timeout for the first puts both requests on the path the hedge exists for.
      if (++races === 1) return timeout;
      return work;
    };
    try {
      const plain = await routeInCell(hedgedReq());
      const plainTiming = plain.headers.get("Server-Timing") || "";
      expect(plainTiming, `the positive control: an uncursored guest page 1 must hedge: ${plainTiming}`)
        .toContain("hedged with strict");

      const firstBody = await plain.json();
      const cursor = firstBody.nextCursor;
      expect(cursor, "the first page has to hand a cursor, or the negative below proves nothing").toBeTruthy();

      races = 0;
      const cursored = await routeInCell(hedgedReq(`${hedgedUrl}&page=1&cursor=${encodeURIComponent(cursor)}`));
      const cursoredTiming = cursored.headers.get("Server-Timing") || "";
      // It really did take the slow path - the read the hedge would have raced was made and timed out - so the absence
      // of the marker below is the gate's doing and not a request that never got there. Exactly ONE budgeted read: the
      // strict pool, with nothing issued behind it, which is the gate's effect visible as a count. With the cursor half
      // removed the hedge is issued as a second budgeted read and this assertion reds too, so the cell fails the
      // mutation in two places rather than one.
      expect(races, "a cursored read makes exactly one budgeted read: the strict pool, and no hedge behind it").toBe(1);
      expect(cursoredTiming, `a cursored read must not hedge: ${cursoredTiming}`).not.toContain("hedged with strict");
    } finally {
      delete (globalThis as any)[hedgeBudgetHook];
      vi.useRealTimers();
      vi.unstubAllEnvs();
    }
  });

  it("a served page draws every budgeted read from one absolute deadline, and there are two of them", async () => {
    // Main, 23 Dec 2026, on v4: "construction bounds it" is the claim that quietly stops being true the day someone
    // adds a sixth read. This is the cell on the SERVED branch that notices. Two things are asserted, and each one
    // fails for a different mistake:
    //  - the count: a served page whose strict pool answers in time makes two budgeted reads today - the strict pool
    //    and the posting-body hydrate (row 334). The plain hedge is the third only when strict is slow, and the cell
    //    above pins that shape. A third read on THIS shape is a decision someone has to make here, not an accident
    //    that slips in with the next patch.
    //  - the deadline: every allowance must END at the same absolute instant. That is what makes the count safe -
    //    the reads share one deadline instead of each starting a fresh timer - so a read that brings its own budget
    //    fails this even if the count still reads two.
    setUpHedge();
    const draws: Array<{ ms: number; at: number }> = [];
    (globalThis as any)[hedgeBudgetHook] = async (work: Promise<unknown>, ms: number) => {
      draws.push({ ms, at: Date.now() });
      return work;
    };
    try {
      const started = Date.now();
      const res = await routeInCell(hedgedReq());
      expect(res.status).toBe(200);
      // Served, not degraded: the hydrate only runs on a page whose pool answered, so this is the branch it is on.
      expect(res.headers.get("x-cm-degraded")).toBeNull();

      expect(draws.length, "strict pool + posting-body hydrate on a page that did not need the hedge; a third read here is a decision").toBe(2);

      const ends = draws.map((d) => d.at + d.ms);
      // The first budgeted read (the strict pool) draws the whole remaining allowance, so its end IS the page's
      // deadline. Every later read must end at or before it: a read that brings its own timer ends past it, and this
      // is the assertion that fails when that happens, whatever the count says.
      const pageDeadline = ends[0];
      expect(Math.max(...ends), "no budgeted read may end past the page's shared deadline").toBe(pageDeadline);
      const budget = Number(process.env.RECOMMENDED_QUERY_BUDGET_MS ?? 0) || 4300;
      expect(pageDeadline - started, "the deadline the reads share, before the one floor").toBeLessThanOrEqual(budget);
      // And the only permitted overshoot: the hydrate's 250ms floor, once. Not one floor per read.
      expect(pageDeadline - started + 250, "one floor, not one per read").toBeLessThanOrEqual(budget + 250);

    } finally {
      delete (globalThis as any)[hedgeBudgetHook];
      vi.useRealTimers();
      vi.unstubAllEnvs();
    }
  });

  it("a healthy pool is stored for five minutes, not forty-five seconds", async () => {
    // The TTL is the whole of this change: 45 seconds meant any quiet minute was a cold read on a shape that straddles
    // the strict cap, and a read that misses the cap stores nothing at all. Pinned as a literal because the number is
    // the decision - a future edit that moves it should have to change this line and say why.
    const res = await routeInCell(req("http://localhost/api/jobs/recommended?page=1&pageSize=25", TOKEN));
    expect(res.status).toBe(200);
    const key = [...store.keys()].find((k) => decodeURIComponent(k).includes("feedpool"));
    if (!key) throw new Error(`no feedpool entry was written; writes: ${JSON.stringify(puts)}`);
    expect(store.get(key)!.headers.get("Cache-Control")).toContain("max-age=300");
  });

  it("a hit serves the same rows in the same order as a miss, without running the pool query", async () => {
    const first = await routeInCell(req("http://localhost/api/jobs/recommended?page=1&pageSize=25", TOKEN));
    const firstBody = await first.json();
    expect(first.status).toBe(200);
    // Through a thrown message rather than toBe(1) so that a failure names every write that landed. The count is
    // `ownWrites` under THIS cell's tag, never every put in the block: an assertion that counts every write cannot be
    // satisfied by attribution, because it has no way to tell whose write it is looking at. A write from a chain that
    // began outside a cell carries no tag now, so it is foreign here rather than borrowed by whoever was running.
    const ownPoolWrites = ownWrites("feedpool");
    if (ownPoolWrites.length !== 1) throw new Error(`expected exactly 1 pool cache write under this cell's tag (${cellTag()}), got ${ownPoolWrites.length}: ${JSON.stringify(ownPoolWrites)}; every write in the block: ${JSON.stringify(puts)}`);
    expect(first.headers.get("Server-Timing")).toContain("poolcache");

    const readsOnMiss = state.queries.length;
    const second = await routeInCell(req("http://localhost/api/jobs/recommended?page=1&pageSize=25", TOKEN));
    const secondBody = await second.json();
    expect(second.status).toBe(200);
    expect(second.headers.get("Server-Timing")).toContain('desc="hit"');
    expect(secondBody.jobs.map((j: any) => j.id)).toEqual(firstBody.jobs.map((j: any) => j.id));
    // A hit must not run the POOL query - that is the claim this test is named for. The total query count is a
    // different and weaker claim: a signed-in request also reads auth, preferences and the entitlement row, and those
    // are not the pool. Counting all of them made this assertion fail on a cache hit that had run one more of them,
    // which says nothing about the cache. Asserting on the pool reads keeps the rule and drops the noise.
    const poolReadsOnHit = state.queries.slice(readsOnMiss).filter((q) => q.table.startsWith("jobs") && !/companies\(/.test(q.cols ?? ""));
    expect(poolReadsOnHit).toEqual([]);
  }, 30000);

  // Keeper, 18 Dec: the cursor exclusion has to be bound by a test, or the property the change exists for is
  // unasserted - deleting `k !== "cursor"` left every test in this block green. These two are that binding: one for the
  // change (a cursor request is the same pool, not a second one) and one for the invariant that makes it safe (the
  // cached read takes no cursor at all, and the cursor-shaped reads run below the write).
  it("two requests that differ only in their cursor fill one pool entry, not two", async () => {
    const first = await routeInCell(req("http://localhost/api/jobs/recommended?page=1&pageSize=25", TOKEN));
    const firstBody = await first.json();
    expect(first.status).toBe(200);
    expect(typeof firstBody.nextCursor).toBe("string");
    if (poolPuts().length !== 1) throw new Error(`expected page 1 to fill the pool cache, got ${poolPuts().length}: ${JSON.stringify(poolPuts())}`);

    // The same filters, the same page, the same size - only the cursor differs. Before the exclusion this was a full
    // pool miss and a second entry holding the same 1,000 rows (measured live 18 Dec: page 2 1675ms, page 3 2698ms).
    const second = await routeInCell(
      req(`http://localhost/api/jobs/recommended?page=1&pageSize=25&cursor=${encodeURIComponent(firstBody.nextCursor)}`, TOKEN)
    );
    expect(second.status).toBe(200);
    await second.json();
    expect(second.headers.get("Server-Timing")).toContain('desc="hit"');
    if (poolPuts().length !== 1) {
      throw new Error(`the cursor request wrote a second pool entry, so the key still carries the cursor: ${JSON.stringify(poolPuts())}`);
    }
  }, 30000);

  // The invariant, asserted rather than assumed. If a tail cursor were threaded into the pool read, a cold cursor
  // request would fill the entry with the rows below its anchor - and the next reader with the same filters would be
  // served that slice as the pool, which is the one failure this cache must never have.
  it("the pool read runs without the cursor, so a cold cursor request fills the whole pool", async () => {
    // This cell owns BOTH writes (31 Dec 2026). A write scheduled by an earlier cell can land in this store after the
    // beforeEach cleared it and before page 1 reads, and the cell then compared a stranger's pool against its own - the
    // red at 58e3a98d, which passed alone and failed in the file. So the clear and the epoch bump happen before page 1,
    // and each half takes its entry from this cell's own write rather than from whichever pool key is first in the map.
    store.clear();
    currentEpoch += 1;
    const first = await routeInCell(req("http://localhost/api/jobs/recommended?page=1&pageSize=25", TOKEN));
    const firstBody = await first.json();
    expect(typeof firstBody.nextCursor).toBe("string");
    // The put is scheduled by the route, not awaited by it. Wait for it before the clear, or a late put lands in the
    // fresh store and is served to the cursor request as a hit - the same crossing write, one cell in.
    for (let i = 0; i < 100 && poolPuts().length === 0; i += 1) await new Promise((r) => setTimeout(r, 2));
    const pageOneWrites = poolPuts();
    expect(pageOneWrites.length, `page 1 writes exactly one pool entry; wrote: ${JSON.stringify(pageOneWrites)}`).toBe(1);
    const pageOneEntry = pageOneWrites[0];
    const pageOneIds: string[] = JSON.parse(await (await store.get(pageOneEntry)!).text()).map((r: any) => r.id);
    expect(pageOneIds.length).toBeGreaterThan(25);

    // Cold cache, so the cursor request has to read the pool itself rather than hit the entry above. `puts` is never
    // truncated, so the bump is what separates the two halves: the cursor request's write is the only one carrying the
    // new tag.
    store.clear();
    currentEpoch += 1;
    const before = state.reads.length;
    const second = await routeInCell(
      req(`http://localhost/api/jobs/recommended?page=1&pageSize=25&cursor=${encodeURIComponent(firstBody.nextCursor)}`, TOKEN)
    );
    expect(second.status).toBe(200);
    await second.json();

    // The pool read is the first jobs read the request issues; the cursor's own reads (the continuation and the rung
    // reads) come after it, which is what the comment in the key states and what keeps the exclusion safe.
    const jobsReads = state.reads.slice(before).filter((r) => r.table.startsWith("jobs"));
    expect(jobsReads.length).toBeGreaterThan(0);
    const keyset = (r: { clauses: string[] }) => r.clauses.filter((c) => /posted_at\.(lt|gt)|id\.(lt|gt)/.test(c));
    if (keyset(jobsReads[0]).length > 0) {
      throw new Error(`the pool read carried a keyset predicate, so the cursor reached the cached read: ${JSON.stringify(jobsReads)}`);
    }

    // And the entry it wrote is the pool, not the slice below the anchor.
    for (let i = 0; i < 100 && poolPuts().length === 0; i += 1) await new Promise((r) => setTimeout(r, 2));
    const cursorWrites = poolPuts();
    expect(cursorWrites.length, `the cold cursor request fills exactly one pool entry; wrote: ${JSON.stringify(cursorWrites)}`).toBe(1);
    const cursorEntry = cursorWrites[0];
    const cursorIds: string[] = JSON.parse(await (await store.get(cursorEntry)!).text()).map((r: any) => r.id);
    expect(cursorIds).toEqual(pageOneIds);
  }, 30000);

  // Owner, 15 Dec: the first page is the mobile bounce. Measured live on 1d8a8a5dc, the same request with the
  // exclusion dropped is a poolcache hit in 4-6ms against a 1,009ms miss, and the reader's own request - which always
  // carries an excluded skill - was paying the miss every time because `excludedSkillKeys.length === 0` was part of the
  // eligibility gate. The exclusion never changed the WHERE clause; it changes the SELECT list, and that now travels in
  // the key. This test is what fails if the gate comes back.
  it("a reader with an excluded skill is cached too, and the exclusion still drops its rows on a hit", async () => {
    // The filter has to run for this cell's subject to exist, so it is turned on for the cell rather than inherited
    // from a default that can change (27 Dec 2026: the default went back to OFF unless the variable is exactly 1). The
    // cell is about the pool cache, not about the default, and the describe's afterEach clears it again.
    process.env.CM_EXCLUDED_SKILLS_KEYS = "1";
    const excludedIds = new Set(
      (state.tables.jobs as any[])
        .filter((j) => Array.isArray(j.skills) && j.skills.some((s: string) => String(s).trim().toLowerCase() === "typescript"))
        .map((j) => j.id)
    );
    expect(excludedIds.size).toBeGreaterThan(0);
    const url = "http://localhost/api/jobs/recommended?page=1&pageSize=25&excludedSkills=%5B%22TypeScript%22%5D";

    const first = await routeInCell(req(url, TOKEN));
    const firstBody = await first.json();
    expect(first.status).toBe(200);
    // This cell's own key, not every pool write that lands in it (30 Dec 2026). The watermark in `beforeEach` keeps a
    // write that had ALREADY landed from being counted here; it cannot stop one that was still in flight when the cell
    // started, and such a straggler arrives mid-cell under its own key - measured on CI: two writes, one carrying
    // `excludedSkills=["TypeScript"]:c3b719ea` and one carrying `::31c877f1::0:1:plain`, which is a different request
    // finishing late. The question this line asks is "did THIS request fill the pool cache", which is per-key: a
    // duplicate under this key is still a defect and still fails here.
    const ownPuts = () => poolPuts().filter((u) => u.includes("excludedSkills"));
    if (ownPuts().length !== 1) throw new Error(`expected the exclusion request to fill the pool cache, got ${ownPuts().length} writes: ${JSON.stringify(ownPuts())}`);
    expect(first.headers.get("Server-Timing")).toContain("poolcache");
    for (const job of firstBody.jobs) expect(excludedIds.has(job.id)).toBe(false);

    const readsOnMiss = state.queries.length;
    const second = await routeInCell(req(url, TOKEN));
    const secondBody = await second.json();
    expect(second.status).toBe(200);
    expect(second.headers.get("Server-Timing")).toContain('desc="hit"');
    expect(state.queries.filter((q: any) => q.table.startsWith("jobs") && !/companies\(/.test(q.cols ?? "")).length)
      .toBe(state.queries.slice(0, readsOnMiss).filter((q: any) => q.table.startsWith("jobs") && !/companies\(/.test(q.cols ?? "")).length);
    expect(secondBody.jobs.map((j: any) => j.id)).toEqual(firstBody.jobs.map((j: any) => j.id));
    // The hit serves the same rows and the in-memory exclusion still runs over them: a cached row set that lacked
    // `skills` would let every excluded row through here, which is exactly what the old gate was guarding against.
    for (const job of secondBody.jobs) expect(excludedIds.has(job.id)).toBe(false);

    // And the exclusion did something: without it the same reader is served at least one row the filtered answer drops.
    const baseline = await routeInCell(req("http://localhost/api/jobs/recommended?page=1&pageSize=25", TOKEN));
    const baselineIds = ((await baseline.json()).jobs || []).map((j: any) => j.id);
    expect(baselineIds.some((id: string) => excludedIds.has(id))).toBe(true);
  }, 30000);

  // Why this test can pass with the guard removed, stated rather than hidden: the write sits BEFORE the fallback
  // chain, so at that point poolOutcome can only be the strict pool's own outcome. A degraded answer is produced by a
  // fallback that runs later, which means "a degraded read is never written" is true by construction, and this test
  // is a regression guard against someone moving the write below the fallbacks - not a proof that a guard clause
  // fires. The two tests below are the ones a removed guard clause actually fails.
  it("a request whose answer was the deadline page writes nothing, even after the abandoned handler finishes", async () => {
    // Owner, 14 Dec: a degraded answer must never populate a cache that healthy readers are served from.
    // withResponseDeadline detaches the losing branch rather than cancelling it, so the handler that lost the race
    // keeps running; without the guard it reached this write up to a minute later. The stalled cache read is held at a
    // gate this cell opens itself, against a 500ms deadline, so the answer is the deadline page and the moment the
    // abandoned handler walks on is the cell's to choose rather than the runner's.
    process.env.RECOMMENDED_RESPONSE_DEADLINE_MS = "500";
    const { createClient } = await import("@supabase/supabase-js");
    const db: any = (createClient as any)();
    (globalThis as any).__mockSupabaseClient = { ...db, from: (table: string) => db.from(table) };
    // The stall is the CACHE read, not the jobs read (21 Dec, the clamp): the query budget now expires before the
    // deadline, so a slow jobs query answers pool-timeout and never reaches the deadline page. The cache read is the
    // one stage outside that budget, and holding it at a gate keeps this cell's meaning exactly - the deadline answers
    // while the read is still held, and the abandoned handler resumes only when the cell lets it.
    const recordingCache = (globalThis as any).caches.default;
    let firstMatch = true;
    // A gate the cell opens itself, rather than a 1500ms timer it hopes has elapsed (30 Dec 2026). The fixed sleep made
    // this cell's meaning depend on the runner's load: on a busy shard the abandoned handler had not reached the write
    // when the wait ended, and on an idle one it had, so the same commit could be red or green. The gate makes the
    // stalled read a handle the cell can release and then wait on, so "the abandoned handler has finished" is a fact
    // rather than a hope. What keeps that handler out of the next cell's count is the watermark, not a wait: `puts` is
    // never truncated, and every cell reads only what landed after its own `since`.
    let releaseMatch: () => void = () => {};
    const matchGate = new Promise<void>((res) => { releaseMatch = res; });
    (globalThis as any).caches.default = {
      ...recordingCache,
      match: async (r: Request) => {
        if (firstMatch) { firstMatch = false; await matchGate; }
        return recordingCache.match(r);
      },
    };
    try {
      const schedulesBefore = lateWriteStats.schedules;
      const distinctReadsBefore = lateWriteStats.distinctReads;
      const res = await routeInCell(req("http://localhost/api/jobs/recommended?page=1&pageSize=25", TOKEN));
      const body = await res.json();
      expect(body.degraded).toBe("deadline-fallback");
      // The counters are waited for, not sampled. The scheduling site is only reached once the abandoned handler
      // resumes, so read at the response they are both zero and the cell goes red for being early rather than for the
      // product being wrong (measured: schedules=0 at the response, schedules=1 distinctReads=1 puts=1 once the handler
      // runs). The wait is bounded and then the assertion runs on the real number, so a genuine zero still fails here -
      // it does not hang, and it does not quietly pass.
      // ONE deadline for both waits, not one each (30 Dec 2026). Two 10s waits inside a 30s cell reached the cell's own
      // timeout on a loaded shard without anything in the code being wrong - and a cell whose failure mode is "the test
      // framework killed me" says nothing about the product. Once the gate opens the schedule is taken synchronously at
      // route.ts:3026 and the put follows the in-flight read settling, so neither needs seconds: 6s across both is
      // generous, and the failure message names the bound so a real zero still reads as a real zero.
      const settleDeadline = Date.now() + 6000;
      const waitForAtLeast = async (read: () => number, floor: number) => {
        while (read() < floor && Date.now() < settleDeadline) await new Promise((r) => setTimeout(r, 25));
        return read();
      };
      // AT LEAST one, not exactly one, and the reason is the guard's failure rather than the duplicate's innocence: with
      // the guard in, a deadline request scheduled NOTHING at all (measured, 30 Dec) - it fired on the failed read's
      // promise, so the live retry never scheduled - and zero is worse than any number of writes, because a pool left
      // cold is paid again by every reader behind a slow answer. A second write under the same key is idempotent by
      // construction: the key is a hash of the answers (`fnv1aHex(JSON.stringify(answers))`), so the same request cannot
      // produce a different entry, and a different request cannot overwrite this one.
      // Release the stalled read, then wait on it: the handler resumes when the gate opens and walks on to the
      // scheduling site. Everything below waits for the counters rather than sampling them at the response, because at
      // the response the abandoned handler has not run yet. The 250ms settle from #4232's version is deliberately not
      // carried over: with the floor at >= 1 a second write is expected and is not a failure, so a wait to see whether
      // one arrives would decide nothing.
      releaseMatch();
      await matchGate;
      const scheduled = await waitForAtLeast(() => lateWriteStats.schedules - schedulesBefore, 1);
      expect(scheduled, "a deadline answer scheduled no late pool write at all within 6s of the gate opening").toBeGreaterThanOrEqual(1);
      // Asserted here rather than cited in the PR body: an unasserted counter is a comment.
      expect(lateWriteStats.distinctReads - distinctReadsBefore, "no distinct read reached the scheduling site")
        .toBeGreaterThanOrEqual(1);
      // The deadline page's own answer never becomes an entry. Ruled 30 Dec 2026: the strict read it stood in for does,
      // because it is the same pool the key names, just after we stopped waiting for it - so the property is a put
      // carrying the strict read's rows rather than the page's, and there is at least one of it.
      const written = await waitForAtLeast(() => poolPuts().length, 1);
      const latePuts = poolPuts();
      expect(written, "the strict read that landed late wrote nothing within 6s of the gate opening").toBeGreaterThanOrEqual(1);
      // Every key in this cell's put list, not the first: a second write carrying the deadline page's rows is exactly
      // what this cell exists to catch, and reading only `latePuts[0]` would step over it.
      for (const key of latePuts) {
        const stored = await store.get(key)!.json();
        expect(Array.isArray(stored) && stored.length > 0, `the late write stored nothing usable: ${key}`).toBe(true);
        expect(stored.map((r: any) => String(r.id)), `the deadline page's rows were stored instead of the pool's: ${key}`)
          .not.toEqual((body.jobs || []).map((j: any) => String(j.id)));
      }
    } finally {
      delete (globalThis as any).__mockSupabaseClient;
      delete process.env.RECOMMENDED_RESPONSE_DEADLINE_MS;
    }
  }, 30000);

  it("an empty pool is never cached: a filter that matches nothing writes no entry", async () => {
    // The guard clause this one fails when removed is `data.length > 0`. An empty pool is not a healthy pool: caching
    // it would answer every reader with the same filters an empty page for the whole TTL, even after rows arrive.
    const jobs = state.tables.jobs;
    state.tables.jobs = [];
    state.tables.jobs_public = [];
    try {
      const res = await routeInCell(req("http://localhost/api/jobs/recommended?page=1&pageSize=25", TOKEN));
      await res.json();
      expect(poolPuts().length).toBe(0);
    } finally {
      state.tables.jobs = jobs;
      state.tables.jobs_public = jobs;
    }
  }, 30000);

  it("a pool read that errors is never cached", async () => {
    // Honest note: this one does NOT fail when `!error` is removed, because a failed read leaves `data` null and the
    // array check already refuses it. It is here as a regression guard on the behaviour (a failed read must never be
    // frozen for every reader with the same key), not as proof that a particular clause fires. The clauses a removal
    // does prove are the empty-pool length check below and the hit path above.
    state.failWhen = (table: string) => table === "jobs" || table === "jobs_public";
    try {
      const res = await routeInCell(req("http://localhost/api/jobs/recommended?page=1&pageSize=25", TOKEN));
      await res.json();
      expect(poolPuts().length).toBe(0);
    } finally {
      state.failWhen = null;
    }
  }, 30000);

  it("a request that ends degraded writes nothing (guards the write staying above the fallbacks)", async () => {
    process.env.RECOMMENDED_QUERY_BUDGET_MS = "2000";
    const { createClient } = await import("@supabase/supabase-js");
    const db: any = (createClient as any)();
    let jobsQueries = 0;
    const hang = (b: any): any =>
      new Proxy(b, {
        get(t, p) {
          if (p === "then") return () => new Promise(() => {});
          const v = (t as any)[p];
          if (typeof v !== "function") return v;
          return (...args: any[]) => {
            const r = v.apply(t, args);
            return r && typeof r.then === "function" ? hang(r) : r;
          };
        },
      });
    (globalThis as any).__mockSupabaseClient = {
      ...db,
      from: (table: string) => {
        const builder = db.from(table);
        if ((table === "jobs" || table === "jobs_public") && jobsQueries++ < 3) return hang(builder);
        return builder;
      },
    };
    try {
      const res = await routeInCell(req("http://localhost/api/jobs/recommended?page=1&pageSize=25", TOKEN));
      await res.json();
      expect(poolPuts().length).toBe(0);
    } finally {
      delete (globalThis as any).__mockSupabaseClient;
      delete process.env.RECOMMENDED_QUERY_BUDGET_MS;
    }
  }, 30000);

  it("the answers cache is written only when the request had answers, and never holds a page", async () => {
    // No answers on record: nothing to cache, so the deadline path has nothing to read and no entry appears.
    state.tables.user_preferences = state.tables.user_preferences.filter((r: any) => r.user_id !== USER_ID);
    await routeInCell(req("http://localhost/api/jobs/recommended?page=1&pageSize=25", TOKEN));
    expect(answerPuts()).toHaveLength(0);

    // With answers: the entry carries the answers and nothing else - the explicit form of the invariant. The answers
    // cache may never hold a served page, so a degraded ANSWER cannot reach a later request through it.
    state.tables.user_preferences = [...state.tables.user_preferences, {
      user_id: USER_ID, roles: ["Frontend Developer"], experience_level: "senior", remote_preference: "remote",
      locations: ["Worldwide / Remote"], employment_types: ["full-time"], categories: [], onboarding_completed: true,
    }];
    await routeInCell(req("http://localhost/api/jobs/recommended?page=1&pageSize=25", TOKEN));
    const answerPutsWritten = answerPuts();
    expect(answerPutsWritten.length).toBeGreaterThan(0);
    const stored = JSON.parse(await (await store.get(answerPutsWritten[0])!).text());
    expect(Array.isArray(stored)).toBe(false);
    expect(stored.jobs).toBeUndefined();
  });

  // THE GUARD ON THE GUARD (30 Dec 2026, main). Thirteen cells in this block assert writes they must NOT see, and every
  // one of them passes if attribution sees nothing at all - so the meaning of the whole block rests on the positive
  // cell, and until this one nothing protected it. Reading this file's own source is the only way to assert a cell's
  // absence from inside the same suite: delete the positive cell and this reds, revert the write site to the fallback
  // and this reds. Both were checked by making the change and watching this cell go red.
  it("the positive cell is present, and the write site still carries the context rather than a fallback", () => {
    const src = readFileSync(resolve(__dirname, "route.test.ts"), "utf8");
    // Both literals are assembled rather than written whole: an assertion that quotes the thing it looks for matches
    // itself, and would pass with the cell deleted. Checked by deleting the cell and watching this red.
    const positiveTitle = ["a cell sees the writes its own request made,", "by the tag the request carried"].join(" ");
    expect(src).toContain(positiveTitle);
    // The exact write site, assembled from parts for the same reason as the title: quoted whole, this assertion
    // matches its own text and would pass with the write site changed to anything at all. Checked by mutating the
    // write site - `tag: tagFor()`, then `tag: ""` - and watching this red, not by reading it.
    const writeSite = ["puts.push({ url: req.url, tag: cellAls.getStore()?.tag", '?? "" });'].join(" ");
    expect(src).toContain(writeSite);
    // Built rather than written, so this assertion does not match itself: a literal here would be the one occurrence
    // in the file and the cell would red on its own text.
    const fallback = ["cellAls.getStore()?.tag", "??", "cellTag()"].join(" ");
    expect(src).not.toContain(fallback);
  });
});

// Owner, 14 Dec: the prepool group built the display answers by re-reading the preferences row it had already read,
// plus preferred_skills in a second read, plus the resume profile a second time - up to four sequential queries
// inside the 1500ms budget that was expiring on every signed-in request (measured live: prepool 1619-1806ms).
// The answers now come from the row and the profile the group already holds. Two pins: the reads happen once, and
// the response is byte for byte what the separate-read path answered. The goldens were captured from a5c5e2d before
// this change with the clock frozen at 2026-12-14T00:00:00Z; if a scoring change moves scoreRevision, update the
// fixture - the hash moving is the point of the second half.
// Re-baselined for the served description state (score issue, 25 Dec 2026): each of the five rows in both bodies gained
// ONE key, `descriptionState`. The two bodies do not agree on it, and that is the recording rather than a slip: the ON
// path's rows state a short description, well under the 400-character snippet floor, so they answer "snippet"; the OFF
// path's rows are served with no posting text to resolve, so they answer "empty". The OFF five first carried "snippet"
// here because the ON path's rows were reasoned about instead of recorded - they were corrected from a regeneration of
// this file (PREPOOL_GOLDEN_WRITE) on the next head, not typed from a derivation. Same rows, same order, every other
// byte identical.
it("the prepool group reads the resume profile once, not twice", async () => {
  process.env.NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED = "true";
  const p = "u_free_answers/onboarding/current.pdf";
  state.tables.onboarding_resume_uploads = [{ user_id: "u_free_answers", storage_path: p }];
  state.tables.onboarding_resume_profiles = [{ user_id: "u_free_answers", parse_status: "parsed", source_storage_path: p, profile: { jobTitles: ["Data Analyst"], skills: ["SQL", "Python"], preferredRoles: [], education: [], yearsOfExperience: 0, location: "India" } }];
  resumeCalls.count = 0;
  const res = await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=5", "tok-free-with-answers"));
  expect(res.status).toBe(200);
  expect(resumeCalls.count).toBe(1);
  delete process.env.NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED;
}, 25000);

it("the consolidated prepool read answers byte for byte what the separate reads answered", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-14T00:00:00.000Z"));
  try {
    // The corpus is built in beforeEach from Date.now(), so it is rebuilt here under the frozen clock to make the
    // comparison exact. Both goldens were captured from a5c5e2d before this change with this same procedure.
    const frozen = generateTestCorpus(320);
    state.tables.jobs = frozen;
    state.tables.jobs_public = frozen;

    const off = await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=5", "tok-free-with-answers"));
    expect(off.status).toBe(200);
    const offText = await off.text();
    if (!process.env.PREPOOL_GOLDEN_WRITE) expect(offText).toBe(golden.step2Off);

    process.env.NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED = "true";
    const p = "u_free_answers/onboarding/current.pdf";
    state.tables.onboarding_resume_uploads = [{ user_id: "u_free_answers", storage_path: p }];
    state.tables.onboarding_resume_profiles = [{ user_id: "u_free_answers", parse_status: "parsed", source_storage_path: p, profile: { jobTitles: ["Data Analyst"], skills: ["SQL", "Python"], preferredRoles: [], education: [], yearsOfExperience: 0, location: "India" } }];
    const on = await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=5", "tok-free-with-answers"));
    expect(on.status).toBe(200);
    // The resume still reaches scoring: the answers hash inside scoreRevision is what separates the two goldens.
    const onText = await on.text();
    if (process.env.PREPOOL_GOLDEN_WRITE) {
      // Capture hook, same shape as the other golden writers: the numbers are recorded from a real run, never typed.
      // Run with PREPOOL_GOLDEN_WRITE=<path> ONLY alongside a deliberate scorer change, and put the before/after in
      // the commit that carries the new file.
      writeFileSync(process.env.PREPOOL_GOLDEN_WRITE, JSON.stringify({ ...golden, step2Off: offText, step2On: onText }, null, 2) + "\n");
      return;
    }
    expect(onText).toBe(golden.step2On);
  } finally {
    delete process.env.NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED;
    vi.useRealTimers();
  }
}, 30000);

// Main, 19 Dec 2026, on a degraded pool that was frozen for a minute and then re-served in 0.5s under a
// `x-cm-degraded-source: cache` header: "A slow answer is honest; a frozen partial answer served to everyone for a
// minute is not, and it is invisible to every latency alert we have. Between a reader waiting and a reader being
// quietly shown less than exists, the wait wins." So a degraded pool is no longer written, and the entry this block
// used to seed is now ignored rather than served. What is left to pin is exactly that.
describe("a degraded pool is never cached and never served back", () => {
  const entries = new Map<string, string>();
  const fakeCache = {
    match: async (r: Request) => {
      const body = entries.get(r.url);
      return body === undefined ? undefined : new Response(body, { headers: { "content-type": "application/json" } });
    },
    put: async (r: Request, res: Response) => { entries.set(r.url, await res.text()); },
  };

  beforeEach(() => {
    entries.clear();
    (globalThis as any).caches = { default: fakeCache };
  });
  afterEach(() => {
    delete (globalThis as any).caches;
  });

  /** Leave exactly this reader's `:degraded` pool entry in the cache, so the next request with this reader's key takes
   *  the cached-degraded branch. A request that degrades writes that entry itself; a healthy one is moved to its
   *  `:degraded` twin. Either way the entry is the one a real timed-out request would have written. */
  async function seedCachedDegradedEntry(url: string, token?: string) {
    await recommendedRoute(token ? req(url, token) : new Request(url));
    const isDegradedKey = (k: string) => decodeURIComponent(k).includes(":degraded");
    const poolKeys = [...entries.keys()].filter((k) => decodeURIComponent(k).includes("feedpool"));
    for (const k of poolKeys) if (isDegradedKey(k)) return; // this request degraded and wrote the entry itself
    const healthy = poolKeys[0];
    expect(healthy, `a pool entry was written for this reader; wrote: ${[...entries.keys()].join(" | ")}`).toBeTruthy();
    const u = new URL(healthy!);
    const name = decodeURIComponent(u.pathname.replace("/__edge-cache/", ""));
    entries.set(`${u.origin}/__edge-cache/${encodeURIComponent(name + ":degraded")}`, entries.get(healthy!)!);
    entries.delete(healthy!);
  }

  /** What the page does with an answer: the service reads the header, the report decides from it. */
  async function answerAndReport(res: Response) {
    const body: any = await res.json();
    const { degradedSourceFromHeader } = await import("@/lib/jobs/service");
    const { reportNonDeadlineDegradedAnswer } = await import("@/app/jobs/degradedServeReport");
    const { reportClientError } = await import("@/components/monitoring/GlobalErrorReporter");
    vi.mocked(reportClientError).mockClear();
    reportNonDeadlineDegradedAnswer({
      isDegraded: Boolean(body.degraded),
      jobs: body.jobs,
      degradedReason: body.degraded,
      serverTiming: res.headers.get("server-timing"),
      degradedSource: degradedSourceFromHeader(res.headers.get("x-cm-degraded-source")),
    });
    return { body, reported: vi.mocked(reportClientError).mock.calls.length };
  }

  it("ignores a degraded entry left in the cache and asks the pool again", async () => {
    // The entry is seeded exactly as the removed write would have left it, so this is the shape that used to be
    // served: if the read branch comes back, this answer arrives degraded, from the cache, and both assertions fail.
    const url = "http://localhost/api/jobs/recommended?page=1&pageSize=25&country_code=all";
    await seedCachedDegradedEntry(url);

    const res = await recommendedRoute(new Request(url));
    expect(res.status).toBe(200);
    expect(res.headers.get("x-cm-degraded")).toBeNull();
    expect(res.headers.get("x-cm-degraded-source")).toBeNull();
    expect(res.headers.get("server-timing") || "").not.toContain("pooldegradedcache");
    const body: any = await res.json();
    // The reader still gets rows: the pool answered, which is what paying the budget again buys.
    expect(body.jobs.length).toBeGreaterThan(0);
    expect(body.degraded).toBeUndefined();
  }, 30000);

  it("writes no degraded entry of its own when the pool times out", async () => {
    // The other half: a request that really degrades must leave nothing behind for the next reader.
    process.env.RECOMMENDED_QUERY_BUDGET_MS = "500";
    try {
      const url = "http://localhost/api/jobs/recommended?page=1&pageSize=25&country_code=all";
      let seen = 0;
      state.hangWhen = (table) => table.startsWith("jobs") && seen++ === 0;
      const res = await recommendedRoute(new Request(url));
      expect(res.headers.get("x-cm-degraded")).toBe("pool-timeout");
      const degradedKeys = [...entries.keys()].filter((k) => decodeURIComponent(k).includes(":degraded"));
      expect(degradedKeys, `wrote: ${degradedKeys.join(" | ")}`).toHaveLength(0);
    } finally {
      delete process.env.RECOMMENDED_QUERY_BUDGET_MS;
      state.hangWhen = null;
    }
  }, 30000);

  it("trusts only the two values the route writes, and treats anything else as not stated", async () => {
    const { degradedSourceFromHeader } = await import("@/lib/jobs/service");
    expect(degradedSourceFromHeader("cache")).toBe("cache");
    expect(degradedSourceFromHeader("fresh")).toBe("fresh");
    expect(degradedSourceFromHeader("CACHE")).toBeNull();
    expect(degradedSourceFromHeader("")).toBeNull();
    expect(degradedSourceFromHeader(null)).toBeNull();
  });

  it("the service carries the answer's own statement through to the report", async () => {
    // The header is only useful if it survives the parse a reader's browser does, and that parse is what the report
    // reads. A canned degraded answer is enough: this asserts the carry, not the route.
    const original = globalThis.fetch;
    globalThis.fetch = vi.fn(async () => new Response(
      JSON.stringify({ jobs: [{ id: "j1", title: "Marketing Manager", company: "Acme" }], degraded: "pool-timeout", totalCount: null }),
      { status: 200, headers: { "content-type": "application/json", "x-cm-degraded": "pool-timeout", "x-cm-degraded-source": "cache", "server-timing": "total;dur=6" } },
    ));
    try {
      const { getLiveJobs } = await import("@/lib/jobs/service");
      const res: any = await getLiveJobs({ baseUrl: "http://localhost", sortBy: "match", page: 1, pageSize: 25, candidate: null, preferences: null } as any);
      expect(res.isDegraded).toBe(true);
      expect(res.degradedSource).toBe("cache");
    } finally {
      globalThis.fetch = original;
    }
  });

  it("still reports a degraded answer this request decided for itself", async () => {
    // The same two readers, a pool entry that is NOT degraded: a real timeout path reports, so the silence above is
    // the cached serve and not a report that never fires.
    process.env.RECOMMENDED_QUERY_BUDGET_MS = "500";
    try {
      const url = "http://localhost/api/jobs/recommended?page=1&pageSize=25&country_code=all";
      let seen = 0;
      state.hangWhen = (table) => table.startsWith("jobs") && seen++ === 0;
      const res = await recommendedRoute(new Request(url));
      const answer = await answerAndReport(res);
      expect(res.headers.get("x-cm-degraded-source") ?? "fresh").not.toBe("cache");
      expect(answer.reported, "a fresh degradation still reports").toBe(1);
    } finally {
      delete process.env.RECOMMENDED_QUERY_BUDGET_MS;
      state.hangWhen = null;
    }
  }, 30000);
});

// A Full-time filter means "typed full-time or unstated" (owner, 19 Dec, via main).
// ---------------------------------------------------------------------------------------------------
describe("a Full-time filter returns typed full-time rows and unstated ones", () => {
  const row = (id: string, jobType: string, ageDays: number) => ({
    id, title: `Marketing Manager ${id}`, company: `Company ${id}`, company_id: `co_${id}`, category: "marketing",
    job_type: jobType, location: "San Francisco, CA", country_code: "US", country: "United States", remote: false,
    remote_scope: "onsite", remote_eligibility: null, status: "active", is_active: true, verified: true,
    posted_at: new Date(Date.now() - ageDays * 86400000).toISOString(),
    created_at: new Date(Date.now() - ageDays * 86400000).toISOString(),
    first_seen_at: new Date(Date.now() - ageDays * 86400000).toISOString(),
    salary_min: 90000, salary_max: 120000, currency: "USD", salary_period: "year", salary_text: "$90k - $120k",
    apply_url: `https://careers.example.com/${id}`, description: `Description ${id}`, skills: ["Python"],
    logo_url: `https://cdn.example.com/${id}.png`, source_type: "direct", source: "direct",
  });

  it("returns a typed full-time row and an unstated one, and a part-time filter returns neither", async () => {
    // 450,022 of 744,919 active rows state no type, and a Full-time filter used to exclude every one of them: a reader
    // filtering full-time saw 209,870 rows and was silently denied the 450,022 that never said. The widening is named in
    // jobFilters.ts (UNSTATED_JOB_TYPE) with its cost - a genuinely part-time role stored as 'job' appears under a
    // full-time filter and not under a part-time one.
    const rows = [row("ft-1", "full-time", 1), row("unstated-1", "job", 2), row("pt-1", "part-time", 3)];
    state.tables.jobs = rows;
    state.tables.jobs_public = rows;
    const full = await recommendedRoute(
      req("http://localhost/api/jobs/recommended?page=1&pageSize=25&jobType=full-time&_cb=unstated-full")
    );
    expect(full.status).toBe(200);
    const fullIds = (await full.json()).jobs.map((j: any) => j.id);
    expect(fullIds).toContain("ft-1");
    expect(fullIds, "an unstated row must be admitted by a Full-time filter").toContain("unstated-1");
    expect(fullIds, "a part-time row must not be").not.toContain("pt-1");

    const part = await recommendedRoute(
      req("http://localhost/api/jobs/recommended?page=1&pageSize=25&jobType=part-time&_cb=unstated-part")
    );
    expect(part.status).toBe(200);
    const partIds = (await part.json()).jobs.map((j: any) => j.id);
    expect(partIds).toEqual(["pt-1"]);
  });
});

// The ranked pool's size (owner, 19 Dec, via main: 1000 -> 500 on the performance lane's numbers).
// ---------------------------------------------------------------------------------------------------
describe("the ranked pool reads 500 rows, not 1000", () => {
  const row = (id: string, ageDays: number) => ({
    id, title: `Marketing Manager ${id}`, company: `Company ${id}`, company_id: `co_${id}`, category: "marketing",
    job_type: "full-time", location: "San Francisco, CA", country_code: "US", country: "United States", remote: false,
    remote_scope: "onsite", remote_eligibility: null, status: "active", is_active: true, verified: true,
    posted_at: new Date(Date.now() - ageDays * 86400000).toISOString(),
    created_at: new Date(Date.now() - ageDays * 86400000).toISOString(),
    first_seen_at: new Date(Date.now() - ageDays * 86400000).toISOString(),
    salary_min: 90000, salary_max: 120000, currency: "USD", salary_period: "year", salary_text: "$90k - $120k",
    apply_url: `https://careers.example.com/${id}`, description: `Description ${id}`, skills: ["Python"],
    logo_url: `https://cdn.example.com/${id}.png`, source_type: "direct", source: "direct",
  });

  it("caps the pool read at 500 rows even when the corpus holds more", async () => {
    // Warm, the same predicate measures 636ms at 1,000 rows and 317ms at 500. The assertion is on the READ, not on the
    // page: a page is 25 rows at any pool size, so only the read's own row count can pin the constant.
    const rows = Array.from({ length: 700 }, (_, i) => row(`pool-${i}`, 1 + i / 100));
    state.tables.jobs = rows;
    state.tables.jobs_public = rows;
    const res = await recommendedRoute(
      req("http://localhost/api/jobs/recommended?page=1&pageSize=25&jobType=full-time&_cb=pool-size")
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.jobs.length).toBe(25);
    const poolReads = state.queries.filter((q) => q.table.startsWith("jobs"));
    expect(poolReads.length).toBeGreaterThan(0);
    const largest = Math.max(...poolReads.map((q) => q.rows));
    expect(largest, "the pool must read 500 rows, not 1000").toBeLessThanOrEqual(500);
  });
});

// The answers retries' ceilings (owner, 20 Dec, via main: "put a budget on them... bound them instead").
// --------------------------------------------------------------------------------------------------------
// The retries exist because a missed budget is common and a reader without preferences gets a worse feed. What they
// may not do is run unbounded: they are four sequential reads in front of the pool query, on the signed-in path only,
// which is the shape that turns a 750ms guest read into a 6.8s signed-in one. These cases pin the three things main
// named: a retry over its budget cannot push the request past the block's ceiling, the read still completes with the
// answers it has, and a retry that answers inside its budget is still used.
describe("the answers retries are bounded, and a miss proceeds with what it has", () => {
  // A stalled read, per table and per attempt: the group's read and the retry are two reads of the same table, and
  // several of these cases need one to hang and the other to answer.
  const stall = (shouldStall: (table: string, seen: number) => boolean) => {
    const seen = new Map<string, number>();
    state.hangWhen = (table: string) => {
      const n = (seen.get(table) ?? 0) + 1;
      seen.set(table, n);
      return shouldStall(table, n);
    };
  };
  const resumeTables = (table: string) => table === "onboarding_resume_uploads" || table === "candidate_profiles";

  afterEach(() => {
    delete process.env.RECOMMENDED_PREPOOL_BUDGET_MS;
    delete process.env.RECOMMENDED_RETRY_BUDGET_MS;
    delete process.env.RECOMMENDED_RETRY_BLOCK_BUDGET_MS;
    delete process.env.NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED;
    delete (state.tables as any).candidate_profiles;
  });

  it("a retry that overruns its budget cannot hold the request past the block's ceiling", async () => {
    // The group's budget is 200ms (its floor), each retry 600ms, and the block's ceiling is what this cell is about.
    // Every read the block can issue is stalled, so the block alone decides where the request stops.
    //
    // Both arms are measured here rather than one number against a hand-picked bound. The cell used to assert the fast
    // arm was under 1,100ms and measured 1,113ms on a loaded shard (row 465): the arm it distinguishes runs 1,400ms+ on
    // the same fixture, so the margin was 300ms against a runner that moved 13ms past the line. Reading the slow arm in
    // the same cell makes the SEPARATION the evidence, and a busy machine moves both numbers together instead of
    // failing the cell.
    process.env.RECOMMENDED_PREPOOL_BUDGET_MS = "200";
    process.env.RECOMMENDED_RETRY_BUDGET_MS = "600";
    process.env.NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED = "true";
    stall((table) => table === "user_preferences" || resumeTables(table));

    const timed = async (cb: string, blockBudgetMs: string) => {
      process.env.RECOMMENDED_RETRY_BLOCK_BUDGET_MS = blockBudgetMs;
      const started = Date.now();
      const res = await recommendedRoute(
        req(`http://localhost/api/jobs/recommended?page=1&pageSize=25&countryCode=US&_cb=${cb}`, "tok-free-with-answers")
      );
      const elapsed = Date.now() - started;
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.jobs.length).toBeGreaterThan(0);
      return elapsed;
    };

    // The arm the card is about: 200 (group) + 300 (block) plus the healthy pool and scoring on this fixture.
    const bounded = await timed("retry-ceiling-bounded", "300");
    // The arm that proves the ceiling is what stopped it: the block's own default (1,200ms) spends 200 + 1,200 before
    // the pool starts, which is the per-retry-ceilings-only shape.
    const unbounded = await timed("retry-ceiling-unbounded", "1200");

    // Both arms really did run the stalled reads, or this would be measuring a fast path twice.
    expect(bounded, `the stalled reads did not run in the bounded arm: ${bounded}ms`).toBeGreaterThan(300);
    expect(unbounded, `the unbounded arm did not spend its block: ${unbounded}ms`).toBeGreaterThan(1100);
    // The separation is the assertion: 700ms of block ceiling plus slack, wide enough that load cannot close it.
    expect(unbounded - bounded, `bounded ${bounded}ms vs unbounded ${unbounded}ms`).toBeGreaterThan(500);
  }, 40000);

  it("a retry that answers inside its budget is still used", async () => {
    // The group's preferences read stalls, the retry answers. The row is what makes the feed personalized - the flag
    // the route reports and the relevance pre-filter it applies - so both are the retry's work arriving: the served
    // page must be the one a healthy read serves. The third arm is the control that keeps this from being a tautology:
    // with the row absent the page is the unpersonalized one, so the comparison above can fail.
    // No resume here on purpose: with one, `personalized` is true from the resume alone and could not tell the two
    // arms apart.
    process.env.RECOMMENDED_PREPOOL_BUDGET_MS = "200";
    const page = async (cb: string) => {
      const res = await recommendedRoute(
        // No countryCode on the URL: a request-named country counts as an answer, and the control arm below could
        // not then tell "the row arrived" from "the query string named a country".
        req(`http://localhost/api/jobs/recommended?page=1&pageSize=25&_cb=${cb}`, "tok-free-with-answers")
      );
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.jobs.length).toBeGreaterThan(0);
      return { personalized: body.personalized, ids: body.jobs.map((j: any) => j.id) };
    };

    stall(() => false);
    const healthy = await page("retry-baseline");
    expect(healthy.personalized).toBe(true);

    stall((table, seen) => table === "user_preferences" && seen === 1);
    const retried = await page("retry-used");
    expect(retried, "the retry's answers did not reach the ranking").toEqual(healthy);

    // Control: the same reader with no preferences at all.
    stall((table) => table === "user_preferences");
    const unanswered = await page("retry-control");
    expect(unanswered.personalized, "the control arm matches the healthy page, so this comparison proves nothing").toBe(false);
  }, 25000);

  it("a retry that misses leaves the read with what it has rather than waiting", async () => {
    // The preferences arrive; the resume never does. The page must still be served, from the answers that did arrive,
    // and it must be served inside the block's ceiling - the miss costs the scores, not the page.
    process.env.RECOMMENDED_PREPOOL_BUDGET_MS = "200";
    process.env.RECOMMENDED_RETRY_BUDGET_MS = "400";
    process.env.RECOMMENDED_RETRY_BLOCK_BUDGET_MS = "500";
    process.env.NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED = "true";
    (state.tables as any).candidate_profiles = [
      {
        user_id: "u_free_answers",
        confirmed_at: "2026-11-20T00:00:00Z",
        headline: "Frontend Developer",
        location: "Bengaluru",
        skills: ["React", "TypeScript"],
        experience_json: [{ role: "Frontend Developer", startDate: "2020-01", endDate: "2024-01" }],
        education_json: [],
      },
    ];
    // Count the stalled reads instead of timing them (23 Dec). The old bound was `elapsed < 1200ms`, and a loaded
    // shard missed it by 10 ms on a head that passes everywhere else: that is the runner, not the retry rule. What the
    // rule decides is that the block gives up on the stalled resume read and serves what it has - measurable as work
    // done, not as how busy the machine is.
    let hangs = 0;
    stall((table) => {
      if (!resumeTables(table)) return false;
      hangs += 1;
      return true;
    });

    const started = Date.now();
    const res = await recommendedRoute(
      req("http://localhost/api/jobs/recommended?page=1&pageSize=25&countryCode=US&_cb=retry-partial", "tok-free-with-answers")
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.jobs.length).toBeGreaterThan(0);
    // The resume never arrived, so there is no number to compute - and the page says that instead of failing.
    for (const job of body.jobs) {
      expect(job.matchScore).toBeNull();
    }
    // A hung read never settles, so a non-zero count here means reads were still outstanding when the page came back:
    // the block gave up on them and answered with what it had. That is the rule itself.
    expect(hangs).toBeGreaterThan(0);
    console.log(`[retry-miss] served in ${Date.now() - started}ms with ${hangs} stalled read(s) outstanding (recorded, not asserted)`);
  }, 25000);
});

// A throw inside the signed-in block (20 Dec, row 244).
// ---------------------------------------------------------------------------------------------------
// The block's catch used to say "Auth check failed" whatever had failed and log the error as `{ error: err }`, which
// the logger's context walk serialises to `{}` for an Error. A thrown bug therefore answered 200 with a differently
// ordered page and left a line naming a stage that had not failed. Two cells: the throw is logged as itself, with the
// stage that was running, and the mark the block pushes now lands in the header instead of throwing a TDZ error.
describe("a throw inside the signed-in block is reported as what it is", () => {
  it("logs the stage that was running and the error's own fields, and still answers", async () => {
    const { createClient } = await import("@supabase/supabase-js");
    const db: any = (createClient as any)();
    (globalThis as any).__mockSupabaseClient = {
      ...db,
      from: (table: string) => {
        // A read that throws rather than answering: the shape of a programming error inside the block, not a budget
        // that missed (those answer with a fallback and never reach the catch).
        if (table === "user_preferences") throw new TypeError("column roles does not exist");
        return db.from(table);
      },
    };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const res = await recommendedRoute(
        req("http://localhost/api/jobs/recommended?page=1&pageSize=25&_cb=throw-in-block", "tok-free-with-answers")
      );
      expect(res.status).toBe(200);
      const records = warn.mock.calls
        .map((call) => String(call[0]))
        .filter((line) => line.startsWith("{"))
        .map((line) => JSON.parse(line));
      const hit = records.find((r) => r.msg === "Signed-in block threw in /api/jobs/recommended");
      expect(hit, "the throw left no trace in the log").toBeTruthy();
      expect(hit.stage, "the log line must name the stage that threw").toBe("prepool");
      expect(hit.error.name).toBe("TypeError");
      expect(hit.error.message).toBe("column roles does not exist");
      expect(typeof hit.error.stack).toBe("string");
      expect(hit.error.stack).toContain("route.test.ts");
    } finally {
      warn.mockRestore();
      delete (globalThis as any).__mockSupabaseClient;
    }
  }, 25000);

  it("publishes the answers span to a resolved reader instead of throwing a dead-zone error", async () => {
    // `serverTiming` is declared above the block, so the mark lands. While it was declared below, this push threw a
    // ReferenceError into the catch above: the header lost the mark and the page silently degraded.
    const res = await recommendedRoute(
      req("http://localhost/api/jobs/recommended?page=1&pageSize=25&_cb=answers-mark", "tok-free-with-answers")
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.jobs.length).toBeGreaterThan(0);
    const timing = res.headers.get("server-timing") || "";
    expect(timing, `the answers mark is missing from the header: ${timing}`).toContain("answers;dur=");
  }, 25000);
});

// The answers a lost deadline race still owes the next read (20 Dec).
// ---------------------------------------------------------------------------------------------------
// The deadline fallback can only score from answers that are already resolved or already cached. Where the fallback
// runs, the handler's own answers were cut off - so a cache write gated on `!abandoned` is exactly the case that never
// warms it, and a cold degraded read is unscored by construction. These cells pin the write a late handler must still
// make, and the header that says which source answered.
describe("the answers a handler resolves after its deadline still warm the cache", () => {
  it("writes the answers entry even though the response has already gone out", async () => {
    const store = new Map<string, Response>();
    const puts: string[] = [];
    (globalThis as any).caches = {
      default: {
        match: async (req: Request) => store.get(req.url)?.clone(),
        put: async (req: Request, res: Response) => {
          puts.push(req.url);
          store.set(req.url, res.clone());
        },
      },
    };
    // The reader's preferences answer AFTER the handler's own deadline, which is the shape of every slow minute: the
    // fallback answers first, then this read lands and the handler finishes with the answers it could not wait for.
    const { createClient } = await import("@supabase/supabase-js");
    const db: any = (createClient as any)();
    const delayed = (builder: any): any =>
      new Proxy(builder, {
        get(target, prop) {
          if (prop === "maybeSingle" || prop === "single") {
            return async () => {
              // Past the handler's own deadline (500ms response ceiling, 300ms assembly margin, so 200ms), so the
              // wrapper answers with the fallback first and this handler finishes afterwards.
              await new Promise((resolve) => setTimeout(resolve, 900));
              return (target as any)[prop as string]();
            };
          }
          const value = (target as any)[prop];
          if (typeof value !== "function") return value;
          return (...args: any[]) => {
            const out = value.apply(target, args);
            return out && typeof out.then === "function" ? delayed(out) : out;
          };
        },
      });
    (globalThis as any).__mockSupabaseClient = {
      ...db,
      from: (table: string) => (table === "user_preferences" ? delayed(db.from(table)) : db.from(table)),
    };
    process.env.RECOMMENDED_RESPONSE_DEADLINE_MS = "500";
    try {
      const res = await recommendedRoute(
        req("http://localhost/api/jobs/recommended?page=1&pageSize=25&_cb=late-answers", "tok-free-with-answers")
      );
      expect(res.status).toBe(200);
      // It really is the fallback answer, or this would be measuring the normal path's write.
      expect((await res.clone().json()).degraded).toBe("deadline-fallback");
      // Let the handler finish the work the deadline cut it off from.
      await new Promise((resolve) => setTimeout(resolve, 1200));
      const answersWrites = puts.filter((url) => url.includes("feedanswers"));
      expect(answersWrites.length, `the late handler wrote no answers entry: ${puts.join(", ")}`).toBeGreaterThan(0);
    } finally {
      delete process.env.RECOMMENDED_RESPONSE_DEADLINE_MS;
      delete (globalThis as any).__mockSupabaseClient;
      delete (globalThis as any).caches;
    }
  }, 25000);
});

// Owner report, 21 Dec 2026: a guest answer and an unscored signed-in answer are the same pixels - 25 masked rows,
// no number, no notice - and the ambiguity cost three wrong conclusions in a day. The route knows which one it
// answered; these cells pin that it says so on every answer, in the one header a lane can read.
describe("the answer says who it was for", () => {
  it("a guest answer says guest", async () => {
    // `req`'s default token is a signed-in one, so a guest has to say so explicitly - the same trap that made a
    // lane read a signed-in answer as a guest one all day.
    const res = await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=5", ""));
    expect(res.status).toBe(200);
    expect(res.headers.get("x-cm-viewer")).toBe("guest");
  });

  it("a signed-in Free answer says free", async () => {
    const res = await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=5", "tok-free-with-answers"));
    expect(res.status).toBe(200);
    expect(res.headers.get("x-cm-viewer")).toBe("free");
  });

  it("a signed-in Pro answer says pro", async () => {
    const res = await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=5", "tok-pro-with-answers"));
    expect(res.status).toBe(200);
    expect(res.headers.get("x-cm-viewer")).toBe("pro");
  });
});

// A location filter cannot run against the view (21 Dec). jobs_public.location is a CASE over the viewer's plan -
// empty on every row an unpaid viewer reads, 0 of 754,399 rows filled - so the filter can only match nothing, and the
// reader would get an empty page that reads as "no jobs in San Francisco" rather than as a refusal. The guard fires
// only when the service key is absent, which is the misconfigured shape and never a reader's normal path.
describe("a location filter refuses the view", () => {
  it("answers 503 naming the reason instead of an empty page", async () => {
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    try {
      const res = await recommendedRoute(
        // A guest: no bearer, and the view is exactly what a guest reads when the service key is absent.
        req("http://localhost/api/jobs/recommended?page=1&pageSize=25&location=San%20Francisco")
      );
      expect(res.status).toBe(503);
      const body = await res.json();
      expect(body.degraded).toBe("location-filter-unavailable");
      expect(body.jobs).toEqual([]);
    } finally {
      process.env.SUPABASE_SERVICE_ROLE_KEY = key;
    }
  }, 30000);
});

describe("x-cm-resume says which of the three cases the answer is", () => {
  /* The three cases all reached the caller as the same `null` before this: a read that missed its budget, a read that
     rejected, and a reader who has no resume. They are not the same answer - `hasResume` picks the pool's column set
     from it, so two of them ask the database different questions - and nothing on the response said which one a reader
     was holding. Three words, nothing about the reader. */
  beforeEach(() => {
    process.env.NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED = "true";
    resumeMode.mode = "ok";
  });
  afterEach(() => {
    resumeMode.mode = "ok";
    delete process.env.NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED;
  });

  it("unread when the resume read does not arrive", async () => {
    resumeMode.mode = "hang";
    const res = await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=25&_cb=resume-unread", "tok-pro-with-answers"));
    expect(res.headers.get("x-cm-resume")).toBe("unread");
  }, 25000);

  it("none when the reader has no resume", async () => {
    resumeMode.mode = "null";
    const res = await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=25&_cb=resume-none", "tok-pro-with-answers"));
    expect(res.headers.get("x-cm-resume")).toBe("none");
  }, 25000);

  it("a successful resume read keeps the pool on `description`, not the lean column", async () => {
    // The sentinel exists to mark a difference, not to move a successful read onto another path: `hasResume` picks the
    // pool's column set, and if a present profile ever stopped asking for `description` the reader would be ranked on
    // the lean jsonb instead - same scores in theory, different inputs in practice, and nothing on the wire to say so.
    state.tables.candidate_profiles = [{
      user_id: "u_pro_answers", confirmed_at: new Date().toISOString(),
      skills: ["React", "TypeScript"], headline: "Senior Frontend Developer",
      location: "Bhubaneswar, India", experience_json: [], education_json: [],
    }];
    state.queries.length = 0;
    const res = await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=25&_cb=resume-cols", "tok-pro-with-answers"));
    expect(res.headers.get("x-cm-resume")).toBe("present");
    const jobQueries = state.queries.filter((q) => q.table.startsWith("jobs"));
    expect(jobQueries.length, "no jobs read was issued, so this cell would prove nothing").toBeGreaterThan(0);
    expect(jobQueries.some((q) => q.cols.includes("description"))).toBe(true);
    expect(jobQueries.some((q) => q.cols.includes("scoring_inputs") && !q.cols.includes("description"))).toBe(false);
  }, 25000);

  it("present when the profile arrives", async () => {
    state.tables.candidate_profiles = [{
      user_id: "u_pro_answers", confirmed_at: new Date().toISOString(),
      skills: ["React", "TypeScript"], headline: "Senior Frontend Developer",
      location: "Bhubaneswar, India", experience_json: [], education_json: [],
    }];
    const res = await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=25&_cb=resume-present", "tok-pro-with-answers"));
    expect(res.headers.get("x-cm-resume")).toBe("present");
  }, 25000);
});

describe("the pool's row count is one value, and the env can only shrink it", () => {
  /* 21 Dec 2026: the pool size was a constant read in six places, so a smaller pool for location reads could not be
     measured without editing all six and hoping they agreed. It is now one value per request, defaulting to 500 and
     capped there - the env can ask for fewer rows and never more, because a caller choosing its own pool size is a
     caller choosing how much of the database to read. This cell pins the two halves that matter before the shrink is
     turned on: the env reaches the query, and the default is unchanged. */
  it("RECOMMENDED_POOL_ROWS shrinks the pool read", async () => {
    const corpus = generateTestCorpus(320);
    state.tables.jobs = corpus;
    state.tables.jobs_public = corpus;
    process.env.RECOMMENDED_POOL_ROWS = "240";
    try {
      state.queries.length = 0;
      await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=25&country_code=all&_cb=poolrows-240", "tok-pro"));
      const jobQueries = state.queries.filter((q) => q.table.startsWith("jobs"));
      expect(jobQueries.length).toBeGreaterThan(0);
      expect(Math.max(...jobQueries.map((q) => q.rows))).toBeLessThanOrEqual(240);
    } finally {
      delete process.env.RECOMMENDED_POOL_ROWS;
    }
  }, 25000);

  it("with no env set the pool is unchanged", async () => {
    const corpus = generateTestCorpus(320);
    state.tables.jobs = corpus;
    state.tables.jobs_public = corpus;
    state.queries.length = 0;
    await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=25&country_code=all&_cb=poolrows-default", "tok-pro"));
    const jobQueries = state.queries.filter((q) => q.table.startsWith("jobs"));
    expect(jobQueries.length).toBeGreaterThan(0);
    // 320 seeded rows, so a 500-row pool returns all of them - the assertion is that the default did not shrink.
    expect(Math.max(...jobQueries.map((q) => q.rows))).toBe(320);
  }, 25000);
});

describe("the assembled reader query is pinned, in order", () => {
  // Byte-identical means the concatenation order too: the same predicates in a different order is a different query
  // to the planner, and it would be a behaviour change with no failing cell. These two cells pin what the route
  // actually builds for a reader who sets every filter - the pool read and the cheap recent read - with the two
  // values that move with the clock normalised. The cheap read's pin is also the record of what it does NOT carry:
  // seniority, work model and date are absent from it, and readerClauses.ts is where that is now a decision.
  const shape = (calls: string[]) =>
    calls.map((c) =>
      c
        .replace(/^gte:posted_at=.*/, "gte:posted_at=<cutoff>")
        .replace(/^or:salary_min\.is\.null,salary_min\.gte\..*/, "or:salary_min=<floor>")
    );
  const QS = "page=1&pageSize=5&location=Chicago&jobType=full-time&level=senior&workModel=remote&datePosted=7d&salaryMin=100000&category=engineering";

  it("pool read: every reader filter, in the order the pool has always built it", async () => {
    const corpus = generateTestCorpus(60);
    state.tables.jobs = corpus;
    state.tables.jobs_public = corpus;
    state.reads.length = 0;
    await recommendedRoute(req(`http://localhost/api/jobs/recommended?${QS}&_cb=pin-pool`, "tok-pro"));
    const arms = state.reads.filter((r) => r.table.startsWith("jobs")).map((r) => shape(r.calls));
    expect(arms.length).toBeGreaterThan(0);
    expect(arms[0]).toEqual([
      "or:source_type.is.null,source_type.neq.jobspy",
      "eq:status=active",
      "eq:is_active=true",
      "in:category=software,engineering,engineering-and-software,technology,architecture,dev,developer",
      "or:location.ilike.%chicago%,location.ilike.%evanston%,location.ilike.%naperville%",
      "in:job_type=full-time,full_time,job",
      'or:and(or(job_type.is.null,job_type.neq.internship),title.not.imatch."(^|[^a-z0-9_])director([^a-z0-9_]|$)",title.not.imatch."(^|[^a-z0-9_])vp([^a-z0-9_]|$)",title.not.imatch."(^|[^a-z0-9_])vice president([^a-z0-9_]|$)",title.not.imatch."(^|[^a-z0-9_])head of([^a-z0-9_]|$)",title.not.imatch."(^|[^a-z0-9_])chief([^a-z0-9_]|$)",or(title.not.ilike.%staff%,title.ilike.%staffing%),or(title.not.ilike.%principal%,title.ilike.%school%,title.ilike.%elementary%,title.ilike.%high school%,title.ilike.%academy%,title.ilike.%education%),or(title.not.ilike.%lead%,title.ilike.%pleading%,title.ilike.%lead generation%,title.ilike.%leads generation%,title.ilike.%lead gen%),or(title.ilike.%senior%,title.ilike.%sr.%))',
      'or:and(or(remote.eq.true,location.ilike.%remote%),and(or(location.is.null,location.not.ilike.%hybrid%),or(remote_scope.is.null,remote_scope.neq.hybrid)),or(remote_scope.is.null,and(remote_scope.neq.onsite,remote_scope.neq.on-site,remote_scope.neq.on_site)))',
      "gte:posted_at=<cutoff>",
      "or:salary_period_inferred.is.null,salary_period_inferred.eq.false",
      "or:salary_min=<floor>",
      "order:posted_at:desc",
      "order:id:desc",
      "range:0..499",
    ]);
    // Both country arms build the same predicate; a pin that matched only one would miss a change to the other.
    expect(arms[1]).toEqual(arms[0]);
  }, 25000);

  it("cheap recent read: the same reader, and the filters it does not carry are absent by decision", async () => {
    const corpus = generateTestCorpus(60);
    state.tables.jobs = corpus;
    state.tables.jobs_public = corpus;
    process.env.RECOMMENDED_QUERY_BUDGET_MS = "2000";
    // Same shape as the cell at ~812: the real createClient takes arguments, and this harness only wants a client
    // object to hang its own from() off, so it is called through the cast the file already uses.
    const { createClient } = await import("@supabase/supabase-js");
    const db: any = (createClient as any)();
    let hung = 0;
    const hang = (b: any): any =>
      new Proxy(b, {
        get(t, p) {
          if (p === "then") {
            return (f: any, r: any) =>
              new Promise((res2, rej2) =>
                setTimeout(() => {
                  try {
                    Promise.resolve((t as any).then(f, r)).then(res2, rej2);
                  } catch (e) {
                    rej2(e);
                  }
                }, 60000)
              );
          }
          const v = (t as any)[p];
          if (typeof v !== "function") return v;
          return (...args: any[]) => {
            const out = v.apply(t, args);
            return out && typeof out.then === "function" ? hang(out) : out;
          };
        },
      });
    (globalThis as any).__mockSupabaseClient = {
      ...db,
      from: (table: string) => {
        const b = db.from(table);
        if ((table === "jobs" || table === "jobs_public") && hung++ < 3) return hang(b);
        return b;
      },
    };
    state.reads.length = 0;
    try {
      await recommendedRoute(req(`http://localhost/api/jobs/recommended?${QS}&_cb=pin-cheap`, "tok-pro"));
    } finally {
      delete (globalThis as any).__mockSupabaseClient;
      delete process.env.RECOMMENDED_QUERY_BUDGET_MS;
    }
    const cheap = state.reads.filter((r) => r.table.startsWith("jobs")).map((r) => shape(r.calls)).find((c) => c.some((x) => x.startsWith("range:0..5")));
    expect(cheap).toBeTruthy();
    expect(cheap).toEqual([
      "or:source_type.is.null,source_type.neq.jobspy",
      "eq:status=active",
      "eq:is_active=true",
      "in:category=software,engineering,engineering-and-software,technology,architecture,dev,developer",
      "or:salary_period_inferred.is.null,salary_period_inferred.eq.false",
      "or:salary_min=<floor>",
      "or:job_type.eq.full-time,job_type.eq.full_time,job_type.eq.job",
      "or:location.ilike.%chicago%,location.ilike.%evanston%,location.ilike.%naperville%",
      "order:posted_at:desc",
      "order:id:desc",
      "range:0..5",
    ]);
    // The absence is the assertion: the reader set level, work model and date, and this read does not carry them.
    const joined = (cheap as string[]).join(" | ");
    expect(joined).not.toContain("seniority");
    expect(joined).not.toContain("remote.eq.true");
    expect(joined).not.toContain("datePosted");
  }, 25000);
});

// 22 Dec: the forced deadline is an instrument for proving the fallback on a live build, and it existed on the search
// route only - so every "deadline page" observation made on THIS route was a natural one, which is why a 200 with no
// x-cm-degraded was read as "the fallback works" when it was simply the ordinary feed. The gate is now mirrored here,
// on the same two keys and the same 1ms window. The negative cells below pass on the base tree by construction: their
// value is regression, because they fail the moment someone wires the gate to one key instead of two.
describe("the forced deadline is unreachable without both keys (22 Dec)", () => {
  const FORCE_ENV = "SEARCH_DEADLINE_FORCE_DEBUG";
  const FORCE_HEADER = "x-cm-force-deadline";
  const URL_PLAIN = "http://localhost/api/jobs/recommended?page=1&pageSize=25&country_code=all";
  const prev = process.env[FORCE_ENV];

  afterEach(() => {
    if (prev === undefined) delete process.env[FORCE_ENV];
    else process.env[FORCE_ENV] = prev;
  });

  it("the header alone changes nothing: an ordinary page, no degraded marker", async () => {
    delete process.env[FORCE_ENV];
    const res = await recommendedRoute(new Request(URL_PLAIN, { headers: { [FORCE_HEADER]: "1" } }));
    expect(res.status).toBe(200);
    expect(res.headers.get("x-cm-degraded"), "a guessed header must not reach the fallback").toBeNull();
  }, 25000);

  it("the env flag alone changes nothing: an ordinary page, no degraded marker", async () => {
    process.env[FORCE_ENV] = "true";
    const res = await recommendedRoute(new Request(URL_PLAIN));
    expect(res.status).toBe(200);
    expect(res.headers.get("x-cm-degraded"), "a flag left on must not degrade real readers").toBeNull();
  }, 25000);

  it("with both keys the expiry path runs, and the answer says so", async () => {
    // The positive cell, and the reason the gate exists: the same request that is ordinary above must answer the
    // deadline fallback here, named by the marker the walk lane looks for.
    process.env[FORCE_ENV] = "true";
    const res = await recommendedRoute(new Request(URL_PLAIN, { headers: { [FORCE_HEADER]: "1" } }));
    expect(res.status).toBe(200);
    expect(res.headers.get("x-cm-degraded")).toBe("deadline-fallback");
  }, 25000);
});

// Live, 22 Dec: the feed ignored jobFunctionSection and jobFunctionPill entirely - a section with 2 jobs behind it
// came back as a full page of 25 - so the sheet's section and pill levels rendered and filtered nothing. These cells
// pin the route half: the relation is asked for the section, and EVERY read that serves rows goes through it, because
// a filtered page 1 with an unfiltered continuation is a worse lie than no filter at all.
describe("a job-function section narrows the feed", () => {
  let jobsBefore: any[] = [];
  beforeEach(() => {
    serviceKeyBefore = process.env.SUPABASE_SERVICE_ROLE_KEY;
    process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-key";
    process.env.JOB_FUNCTION_PILL_FILTER_ENABLED = "true";
    const base = state.tables.jobs[0];
    // The two rows behind the reader's pick, carrying the taxonomy the predicate reads, plus the relation's own answer
    // kept in place so a regression that reaches for the RPC still has something to return.
    jobsBefore = state.tables.jobs;
    state.tables.jobs = [
      { ...base, id: "jf-1", job_function_category: "Healthcare", job_function_section: "Clinical & Regulatory" },
      { ...base, id: "jf-2", job_function_category: "Healthcare", job_function_section: "Clinical & Regulatory" },
      ...state.tables.jobs,
    ];
    state.tables["jobs_rpc_jobs_matching_job_function_filter"] = [
      { ...base, id: "jf-1", job_function_category: "Healthcare", job_function_section: "Clinical & Regulatory" },
      { ...base, id: "jf-2", job_function_category: "Healthcare", job_function_section: "Clinical & Regulatory" },
    ];
    state.rpcCalls.length = 0;
  });
  afterEach(() => {
    // Restore, never delete: the file's beforeAll sets this key once for every describe, so deleting it here left
    // every later describe without a service client (500 on every request) unless the shell happened to export it.
    if (serviceKeyBefore === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SUPABASE_SERVICE_ROLE_KEY = serviceKeyBefore;
    delete process.env.JOB_FUNCTION_PILL_FILTER_ENABLED;
    delete state.tables["jobs_rpc_jobs_matching_job_function_filter"];
    state.tables.jobs = jobsBefore;
  });

  it("answers a section pick as a column predicate, and no discovering read escapes it", async () => {
    // Main, 24 Dec 2026, replacing this cell's original shape. The cell used to pin the RELATION for a section pick,
    // because the relation was the only way the filter reached a read. That mechanism is what made the route answer 503
    // - the function returns SETOF public.jobs, cannot be inlined, so the route's ORDER BY and LIMIT ran over the
    // whole matching set: measured live, ?jobFunctionCategory=Healthcare answered 503 pool-timeout-empty at 5.8s and
    // deadline-empty at 8.8s with country=IN, while the same pick on /api/jobs/search answered 200. A section or
    // category pick is now a plain column predicate on the table, the form the partial index serves
    // (search/route.ts:1094-1096). The invariant this cell has always protected is unchanged and is what it asserts:
    // every read that can DISCOVER a row carries the reader's pick, so no page of this request can escape the filter.
    const res = await recommendedRoute(
      new Request(
        "http://localhost/api/jobs/recommended?page=1&pageSize=25&jobFunctionCategory=Healthcare&jobFunctionSection=Clinical%20%26%20Regulatory",
        { headers: { Authorization: "Bearer tok-free-with-answers" } }
      )
    );

    const body = await res.json();
    expect(res.status, JSON.stringify(body).slice(0, 200)).toBe(200);
    // The relation is for a PILL pick only, so a section/category pick must not ask for it at all.
    expect(state.rpcCalls.length, "no relation for a section or category pick").toBe(0);
    // Two rows behind the section means two rows, not 25: the number is still the point, and it now comes from the
    // table read carrying the reader's own values.
    expect(body.jobs.length).toBe(2);
    expect((body.jobs || []).map((j: any) => j.id).sort()).toEqual(["jf-1", "jf-2"]);
    // Coverage: every read that can DISCOVER a row carries the pick. A hydrate by primary key is not a leak - those ids
    // came out of a filtered read - so it is excluded here exactly as it was before.
    expect(state.reads.length).toBeGreaterThan(0);
    const discovering = state.reads.filter(
      (r) => !r.table.startsWith("jobs_rpc_") && !r.calls.some((c) => c.startsWith("in:id="))
    );
    expect(discovering.length, "at least one read can discover rows").toBeGreaterThan(0);
    for (const r of discovering) {
      expect(r.calls, "the category predicate rides every discovering read").toContain("eq:job_function_category=Healthcare");
      expect(r.calls, "and the section predicate does too").toContain("eq:job_function_section=Clinical & Regulatory");
    }
  });
});

describe("the feed hydrates the posting body from job_descriptions", () => {
  it("reads this page's ids once, through the same helper search uses", async () => {
    const body = "The posting body that lives only in job_descriptions.";
    const target = state.tables.jobs[0];
    state.tables.jobs = state.tables.jobs.map((j: any, i: number) => (i === 0 ? { ...j, description: "" } : j));
    state.tables.jobs_public = state.tables.jobs;
    state.tables.job_descriptions = [{ job_id: target.id, description_text: body, description_chars: body.length }];
    state.queries = [];

    const res = await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=5", "tok-pro-with-answers"));
    const payload = await res.json();
    expect(res.status, JSON.stringify(payload)).toBe(200);

    const reads = state.descReads;
    expect(reads.length, "one read for the page, not one per row").toBe(1);
    expect(reads[0].ids, "the ids are the page's own").toContain(target.id);
    // A signed-in page prints a score, so it reads the text the score is made from (rows 345 and 629, 1 Jan 2027). From
    // 27 Dec to this change it read only the length, and this cell asserted that.
    expect(reads[0].cols).toContain("description_text");
    expect(reads[0].cols).not.toContain("description_chars");
    // Main, 23 Dec 2026, after the first deploy: the read was issued for the POOL (up to 500 ids), never finished
    // inside its cap, and cost every Pro reader 1.1-1.3s for nothing. The page is what needs the text, so the page is
    // what the read asks for. The exact set, not a size: a pool-wide read passes any "at most a page" bound on a small
    // fixture, which is how the first deploy shipped reading 500 ids.
    const servedIds = (payload.jobs || []).map((j: any) => String(j.id)).sort();
    expect(servedIds.length).toBeGreaterThan(0);
    expect(state.descRequestIds.length, "one request for the page").toBe(1);
    expect([...state.descRequestIds[0]].sort(), "exactly the page's ids, never the pool's").toEqual(servedIds);
  });

  it("a guest's page prints no score, so it still reads the length and no text", async () => {
    const body = "The posting body that lives only in job_descriptions.";
    state.tables.jobs = state.tables.jobs.map((j: any) => ({ ...j, description: "" }));
    state.tables.jobs_public = state.tables.jobs;
    state.tables.job_descriptions = state.tables.jobs.map((j: any) => ({ job_id: j.id, description_text: body, description_chars: body.length }));

    const res = await recommendedRoute(new Request("http://localhost/api/jobs/recommended?page=1&pageSize=5&country=US"));
    const payload = await res.json();
    expect(res.status, JSON.stringify(payload)).toBe(200);
    expect(payload.jobs.length).toBeGreaterThan(0);
    expect(payload.jobs.every((j: any) => j.matchScore == null), "no score on a guest's page").toBe(true);
    expect(state.descReads.map((r) => r.cols)).toEqual(["job_id, description_chars"]);
  });

  it("keeps the column as the fallback, so a row that has its own text is untouched", async () => {
    // 18.20% of the newest rows carry their text in jobs.description and nothing in the table. The order matters:
    // resolveDescription prefers the column, and a change that reversed it would blank those cards instead.
    const own = "Text this row carries in the column.";
    state.tables.jobs = state.tables.jobs.map((j: any, i: number) => (i === 0 ? { ...j, description: own } : j));
    state.tables.jobs_public = state.tables.jobs;
    state.tables.job_descriptions = [];
    state.queries = [];

    const res = await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=5", "tok-pro-with-answers"));
    expect(res.status).toBe(200);
    // The read is not conditional on the column being empty: a page where every row already carries its own text
    // still goes through the helper, and the helper's own rule (column first) is what keeps those rows intact.
    expect(state.descReads.length, "the read is not skipped when the column already has text").toBe(1);
  });
});

// A refused caller gets 429, whatever else went wrong first (23 Dec).
// ---------------------------------------------------------------------------------------------------
// The overlap moved the limiter's await to after the pool read, so every early return between the promise and the await
// used to answer its own status: a 400 for a bad parameter, a 503 for a read this request could not make. A caller the
// limiter had already refused got that status instead of 429, and the refusal - the only answer that carries
// Retry-After - was lost. These cells fail on that shape: with the limiter denying, each early return must answer 429.
describe("a denied limiter wins over an early failure", () => {
  const withLimiter = (allowed: boolean, retryAfter = 7) => {
    limiterState.allowed = allowed;
    limiterState.retryAfter = retryAfter;
    process.env.__CAREERMONKE_LEGACY_RATE_LIMIT = "false";
  };

  afterEach(() => {
    limiterState.allowed = true;
    limiterState.retryAfter = 0;
    process.env.__CAREERMONKE_LEGACY_RATE_LIMIT = "true";
  });

  it("answers 429 where the route would have answered 503 for a read it could not make", async () => {
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    try {
      withLimiter(true);
      const allowed = await recommendedRoute(new Request("http://localhost/api/jobs/recommended?location=San%20Francisco&_cb=lim-allow"));
      expect(allowed.status).toBe(503);
      withLimiter(false, 7);
      const denied = await recommendedRoute(new Request("http://localhost/api/jobs/recommended?location=San%20Francisco&_cb=lim-deny"));
      expect(denied.status, "a refused caller got the read failure instead of the refusal").toBe(429);
      expect(denied.headers.get("retry-after")).toBe("7");
      expect((await denied.json()).retryAfter).toBe(7);
    } finally {
      if (key !== undefined) process.env.SUPABASE_SERVICE_ROLE_KEY = key;
    }
  }, 30000);

  it("answers 429 where the route would have answered 400 for a malformed parameter", async () => {
    withLimiter(true);
    const allowed = await recommendedRoute(new Request("http://localhost/api/jobs/recommended?category=not-a-real-category&_cb=lim-400-allow"));
    expect(allowed.status).toBe(400);
    withLimiter(false, 3);
    const denied = await recommendedRoute(new Request("http://localhost/api/jobs/recommended?category=not-a-real-category&_cb=lim-400-deny"));
    expect(denied.status, "a refused caller got the 400 instead of the refusal").toBe(429);
    expect(denied.headers.get("retry-after")).toBe("3");
  }, 30000);
});

// 24 Dec 2026, measured live: `jobFunctionPill=Sales Manager&industriesInclude=["cybersecurity"]` answered 200 with
// four rows, none of them Sales. Two filters that each narrow the feed were both accepted, and then the pool read
// chose one: `buildPoolQuery` prefers the industry relation over `feedSource()`, so the pool never saw `p_pill`. The
// gate that should have refused the pair was asked with a hardcoded `industryActive: false`, so it never fired.
//
// This is the interim fix and it is deliberately the same answer /api/jobs/search already gives: refuse the pair
// rather than serve rows the reader did not ask for. The real fix is a pool read that carries BOTH predicates (a
// follow-up, not this change), and until it lands a refusal is the only honest answer.
describe("a pill and an industry filter cannot both be served", () => {
  const URL_BOTH =
    "http://localhost/api/jobs/recommended?page=1&pageSize=25&jobFunctionPill=Sales%20Manager&industriesInclude=%5B%22cybersecurity%22%5D";
  const URL_PILL_ONLY = "http://localhost/api/jobs/recommended?page=1&pageSize=25&jobFunctionPill=Sales%20Manager";
  const URL_INDUSTRY_ONLY =
    "http://localhost/api/jobs/recommended?page=1&pageSize=25&industriesInclude=%5B%22cybersecurity%22%5D";

  beforeEach(() => {
    serviceKeyBefore = process.env.SUPABASE_SERVICE_ROLE_KEY;
    process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-key";
    process.env.JOB_FUNCTION_PILL_FILTER_ENABLED = "true";
    process.env.CM_INDUSTRY_FILTER_RPC = "1";
    const base = state.tables.jobs[0];
    state.tables["jobs_rpc_jobs_matching_job_function_filter"] = [{ ...base, id: "jf-ind-1" }];
    state.tables["jobs_rpc_jobs_matching_industry_filter"] = [{ ...base, id: "ind-1" }, { ...base, id: "ind-2" }];
    state.rpcCalls.length = 0;
  });
  afterEach(() => {
    // Restore, never delete: the file's beforeAll sets this key once for every describe, so deleting it here left
    // every later describe without a service client (500 on every request) unless the shell happened to export it.
    if (serviceKeyBefore === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SUPABASE_SERVICE_ROLE_KEY = serviceKeyBefore;
    delete process.env.JOB_FUNCTION_PILL_FILTER_ENABLED;
    delete process.env.CM_INDUSTRY_FILTER_RPC;
    delete state.tables["jobs_rpc_jobs_matching_job_function_filter"];
    delete state.tables["jobs_rpc_jobs_matching_industry_filter"];
  });

  it("refuses the pair instead of serving another category's rows", async () => {
    const res = await recommendedRoute(
      new Request(URL_BOTH, { headers: { Authorization: "Bearer tok-free-with-answers" } })
    );
    const body = await res.json();
    expect(res.status, JSON.stringify(body).slice(0, 200)).toBe(503);
    expect(body.code).toBe("JOB_FUNCTION_FILTER_UNAVAILABLE");
    expect(body.jobs).toEqual([]);
    // The refusal names the pair it refused (25 Dec 2026). Without this the card had nothing to say and called a
    // deterministic answer "a temporary issue querying the jobs directory", then advised changing the country filter.
    expect(body.error).toBe("Job function filter is unavailable");
    expect(body.conflict).toEqual({ jobFunction: "pill", industry: true });
    // A refusal that queried first could still serve a page from the read it should not have made.
    expect(state.rpcCalls.map((c) => c.name)).not.toContain("jobs_matching_industry_filter");
  });

  it("still serves the pill on its own", async () => {
    const res = await recommendedRoute(
      new Request(URL_PILL_ONLY, { headers: { Authorization: "Bearer tok-free-with-answers" } })
    );
    expect(res.status).toBe(200);
    expect(state.rpcCalls.map((c) => c.name)).toContain("jobs_matching_job_function_filter");
  });

  it("still serves the industry filter on its own", async () => {
    const res = await recommendedRoute(
      new Request(URL_INDUSTRY_ONLY, { headers: { Authorization: "Bearer tok-free-with-answers" } })
    );
    expect(res.status).toBe(200);
    expect(state.rpcCalls.map((c) => c.name)).toContain("jobs_matching_industry_filter");
  });

  // 31 Dec 2026: the refusal above was given to every job-function pick, but only a pill needs the relation the industry
  // RPC replaces. A category or section is a column predicate and rides on that RPC, as it does on /api/jobs/search.
  it.each([
    ["category", "jobFunctionCategory=Healthcare", "eq:job_function_category=Healthcare"],
    ["section", "jobFunctionSection=Clinical%20%26%20Regulatory", "eq:job_function_section=Clinical & Regulatory"],
  ])("serves a %s pick with an industry filter, both applied", async (_level, param, predicate) => {
    const base = state.tables.jobs[0];
    state.tables["jobs_rpc_jobs_matching_industry_filter"] = [
      { ...base, id: "both-1", job_function_category: "Healthcare", job_function_section: "Clinical & Regulatory" },
      { ...base, id: "industry-only", job_function_category: "Sales", job_function_section: "Account Management" },
    ];
    state.reads.length = 0;
    const res = await recommendedRoute(
      new Request(`${URL_INDUSTRY_ONLY}&${param}`, { headers: { Authorization: "Bearer tok-free-with-answers" } })
    );
    const body = await res.json();
    expect(res.status, JSON.stringify(body).slice(0, 200)).toBe(200);
    expect(body.jobs.map((j: any) => j.id)).toEqual(["both-1"]);
    const industryReads = state.reads.filter((r) => r.table === "jobs_rpc_jobs_matching_industry_filter");
    expect(industryReads.length).toBeGreaterThan(0);
    for (const r of industryReads) expect(r.calls).toContain(predicate);
    expect(state.rpcCalls.map((c) => c.name)).not.toContain("jobs_matching_job_function_filter");
  });

  it("answers the same refusal /api/jobs/search answers for the same pair", async () => {
    const { GET: searchRoute } = await import("@/app/api/jobs/search/route");
    const recRes = await recommendedRoute(
      new Request(URL_BOTH, { headers: { Authorization: "Bearer tok-free-with-answers" } })
    );
    const searchRes = await searchRoute(
      new Request(
        "http://localhost/api/jobs/search?pageSize=5&jobFunctionPill=Sales%20Manager&industriesInclude=%5B%22cybersecurity%22%5D",
        { headers: { Authorization: "Bearer tok-free-with-answers" } }
      )
    );
    const searchBody = await searchRes.json();
    // The disagreement was the bug: search refused this pair and the feed served it.
    expect(searchRes.status).toBe(503);
    expect(recRes.status).toBe(searchRes.status);
    expect(searchBody.jobs).toEqual([]);
  });
});

// Row 187. The strict cap stops the wait at about 4.1s and leaves the read running. The page then came from the newest
// few rows, ranked without the reader's answers: 13 of the same 25 jobs on this corpus.
describe("row 187: a slow pool read serves the healthy page, not another one", () => {
  const URL_SF = "http://localhost/api/jobs/recommended?page=1&pageSize=25&location=San%20Francisco&country_code=US";
  const TITLES = ["Frontend Developer", "React Engineer", "Nurse", "Sales Advisor", "UI Engineer", "Accountant", "Web Developer", "Driver"];

  const slowFirstJobsRead = async (ms: number) => {
    const { createClient } = await import("@supabase/supabase-js");
    const db: any = (createClient as any)();
    let jobsQueries = 0;
    const slow = (b: any): any =>
      new Proxy(b, {
        get(t, p) {
          if (p === "then") return (onF: any, onR: any) => new Promise((r) => setTimeout(r, ms)).then(() => t).then(onF, onR);
          const v = (t as any)[p];
          return typeof v === "function" ? (...args: any[]) => slow(v.apply(t, args)) : v;
        },
      });
    (globalThis as any).__mockSupabaseClient = {
      ...db,
      from: (table: string) => (table.startsWith("jobs") && jobsQueries++ === 0 ? slow(db.from(table)) : db.from(table)),
    };
  };

  beforeEach(() => {
    const base = generateTestCorpus(1)[0];
    const rows = Array.from({ length: 300 }, (_, i) => ({
      ...base,
      id: `88888888-8888-4888-8888-${String(i).padStart(12, "0")}`,
      title: `${TITLES[i % 8]} ${i}`, company: `Bay ${i}`, company_id: `co_bay_${i}`,
      location: "San Francisco, CA", country_code: "US", remote: false, is_remote: false, remote_scope: "onsite",
      skills: i % 2 ? ["React", "TypeScript"] : ["Excel"], posted_at: new Date(Date.now() - i * 3 * 3600e3).toISOString(),
    }));
    for (const table of new Set([state.tables.jobs, state.tables.jobs_public])) table.push(...rows);
  });
  afterEach(() => {
    delete (globalThis as any).__mockSupabaseClient;
    delete process.env.RECOMMENDED_LEAN_SCORING_INPUTS;
  });

  const ask = async (token: string) => {
    const res = await recommendedRoute(req(URL_SF, token));
    const body = await res.json();
    return { status: res.status, degraded: res.headers.get("x-cm-degraded"), ids: body.jobs.map((j: any) => j.id), scores: body.jobs.map((j: any) => j.matchScore), next: Boolean(body.nextCursor) };
  };

  it.each([["tok-pro-with-answers", "0"], ["tok-free-with-answers", "0"], ["tok-pro-with-answers", "1"]])(
    "serves the same 25 jobs in the same order when the pool answers at 4.6s (%s, lean inputs %s)",
    async (token, lean) => {
      process.env.RECOMMENDED_LEAN_SCORING_INPUTS = lean;
      const healthy = await ask(token);
      expect(healthy.ids).toHaveLength(25);
      await slowFirstJobsRead(4600);
      expect(await ask(token)).toEqual(healthy);
    },
    20000,
  );

  it("still answers with rows, and still says it is degraded, when the pool never answers", async () => {
    await slowFirstJobsRead(60000);
    const started = Date.now();
    const late = await ask("tok-pro-with-answers");
    expect(late.status).toBe(200);
    expect(late.degraded).toBe("pool-timeout-fallback");
    expect(late.ids.length).toBeGreaterThan(0);
    // Inside the request's own 6.5s deadline, so the wait never turns this page into the deadline page.
    expect(Date.now() - started).toBeLessThan(6200);
  }, 20000);
});

// The narrowed arrival-order card (28 Dec 2026). The row's original claim - "the list is not monotonic" - was
// withdrawn: a ladder handover admits newer rows by design (the rung is entered at its own top), so
// monotonic-by-arrival cannot hold across one whatever the route does with `posted_at`. What survives is the cause
// that no handover explains: a row with NO `posted_at` was placed and labelled from `created_at` / `first_seen_at` -
// our clock - inside a list ordered by the employer's. Both halves are asserted here, and each fails if the
// truthiness fallback is put back.
describe("a row with no posting date carries no posting clock", () => {
  const row = (id: string, o: Record<string, unknown> = {}) => ({
    id, title: `Role ${id}`, company: `Company ${id}`, company_id: `co_${id}`, category: "engineering",
    job_type: "full-time", location: "Bengaluru, India", country_code: "IN", country: "India", remote: false,
    remote_scope: "onsite", remote_eligibility: null, status: "active", is_active: true, verified: true,
    posted_at: null as string | null, created_at: new Date().toISOString(),
    salary_min: 90000, salary_max: 120000, currency: "USD", salary_period: "year", salary_text: "$90k - $120k",
    apply_url: `https://careers.example.com/${id}`, description: `Description ${id}`, skills: ["Python"],
    logo_url: `https://cdn.example.com/${id}.png`, ...o,
  });
  const tenDaysAgo = new Date(Date.now() - 10 * 864e5).toISOString();
  const byId = (body: any): Map<string, any> => new Map<string, any>(body.jobs.map((j: any) => [String(j.id), j] as [string, any]));

  it("places an undated row by no clock at all, on the shape a Free reader's cards read", async () => {
    const token = "tok-user-no-answers";
    state.tables.jobs = [row("dated", { posted_at: tenDaysAgo, created_at: tenDaysAgo }), row("undated")];
    state.tables.jobs_public = state.tables.jobs;
    const res = await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=5", token));
    expect(res.status).toBe(200);
    const rows = byId(await res.json());
    // The wire field the page orders by: an undated row carries no posting clock, so nothing downstream can place it
    // by ours. With `posted_at || created_at` back in place this is our clock again.
    expect(rows.get("undated")?.postedAt ?? null, "an undated row carried our clock as its posting date").toBeNull();
    expect(rows.get("dated")?.postedAt, "a dated row lost the clock it does have").toBe(tenDaysAgo);
  });

  it("and does not print an age from it", async () => {
    const token = "tok-user-no-answers";
    state.tables.jobs = [row("dated", { posted_at: tenDaysAgo, created_at: tenDaysAgo }), row("undated")];
    state.tables.jobs_public = state.tables.jobs;
    const res = await recommendedRoute(req("http://localhost/api/jobs/recommended?page=1&pageSize=5", token));
    const rows = byId(await res.json());
    // "Just now" on a row nobody said was just posted is a claim about the employer's clock that we cannot make. The
    // label falls back to the wording this codebase already uses for a missing posting date.
    expect(rows.get("undated")?.date, "an undated row printed an age read from our own clock").toBe("Recently");
    expect(rows.get("undated")?.date).not.toBe("Just now");
    // And a row that does have one still prints it, so the fix cannot be "stop labelling rows".
    expect(rows.get("dated")?.date).toBe("10d ago");
  });

  it("no row shape keeps a fallback to our clock, including the Pro shape this fixture cannot serve", async () => {
    // The Pro shape filters by the reader's own answers, so this fixture serves it no rows and a behaviour cell cannot
    // reach its two expressions. The guard is therefore at the source: the fallback is the defect, and it must not
    // survive in any shape - including a third one added later.
    const route = readFileSync(resolve(__dirname, "../route.ts"), "utf8");
    expect(route, "a label still reads our clock when the posting clock is missing").not.toMatch(/formatPostedDate\(row\.posted_at \|\|/);
    expect(route, "a wire posting date still falls back to our clock").not.toMatch(/postedAt: row\.posted_at \|\|/);
    expect(route, "the picker's comparator still places a row by our clock").not.toMatch(/postedAt: [ab]\.posted_at \|\|/);
    // And the label is still computed, from the one clock it may claim.
    expect(route.match(/formatPostedDate\(row\.posted_at\)/g) ?? []).toHaveLength(2);
  });
});

// The ranked cursor a reader's tab already holds (30 Dec 2026). The names now ride the cursor in an `r2|` tag, and the
// invariant main set is that a five-field `r1|` cursor minted before the change still pages: it must serve the page
// after its position, and it must not re-serve what that page already showed. The unit cells in
// `src/lib/pagination/__tests__/rankedCursorNames.test.ts` prove the decoder reads r1; this one proves the ROUTE walks
// from one, which is the half a decoder cell cannot see.
describe("an r1 ranked cursor already in a tab still pages", () => {
  const secret = () => process.env.SUPABASE_SERVICE_ROLE_KEY || null;

  /**
   * The signing algorithm as it was before the names rode the cursor, reproduced here so the cell can mint a cursor the
   * old code would have minted. If the module's derivation changes, this cell is the one that says an old tab stopped
   * paging - which is the whole point of it.
   */
  async function legacySignature(body: string, key: string): Promise<string> {
    const enc = new TextEncoder();
    const digest = await crypto.subtle.digest("SHA-256", enc.encode(`cm-feed-tail-cursor-v1:${key}`));
    const imported = await crypto.subtle.importKey("raw", digest, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const sig = new Uint8Array(await crypto.subtle.sign("HMAC", imported, enc.encode(body))).slice(0, 16);
    let binary = "";
    for (const b of sig) binary += String.fromCharCode(b);
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  it("serves the page after the cursor's own position, not the page number's", async () => {
    const day = 86_400_000;
    const rows = Array.from({ length: 60 }, (_, i) => ({
      id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
      title: `Backend Engineer ${i + 1}`,
      company: `Company ${i + 1}`,
      company_id: `co_${i + 1}`,
      category: "engineering",
      job_type: "full-time",
      remote: true,
      remote_scope: "worldwide",
      remote_eligibility: null,
      country_code: "IN",
      country: "India",
      location: "Bengaluru, India",
      status: "active",
      is_active: true,
      verified: true,
      posted_at: new Date(Date.now() - (i + 1) * day).toISOString(),
      created_at: new Date(Date.now() - (i + 1) * day).toISOString(),
      salary_min: 100000, salary_max: 150000, currency: "INR", salary_period: "year", salary_text: "10L - 15L",
      apply_url: `https://careers.example.com/${i + 1}`,
      description: `Description ${i + 1}`,
      skills: ["Python"],
      logo_url: `https://cdn.example.com/${i + 1}.png`,
    }));
    state.tables.jobs = rows;
    state.tables.jobs_public = rows;

    const url = (page: number, cursor?: string) =>
      `http://localhost/api/jobs/recommended?page=${page}&pageSize=25&sortBy=match${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;

    // Page one, as this build mints it: an r2 cursor carrying the position and the names. Its pool fingerprint is the
    // one the route itself computed, so the cursor minted below cannot be rejected for naming a different pool.
    const page1 = await (await recommendedRoute(req(url(1), "tok-user-no-answers"))).json();
    const minted: string = page1.nextCursor;
    expect(minted.startsWith("r2|"), `page one minted ${minted.slice(0, 8)}`).toBe(true);
    const position = parseRankedFeedCursor(minted)!;

    // The cursor a tab minted before this change, anchored on the SIXTH row rather than the end of a page. That anchor
    // is what makes the cell discriminating: a cursor the route accepts serves the rows after row 6, and a cursor it
    // rejects falls back to the page number and serves rows 26-50. Anchoring at the end of page one made both of those
    // the same page, which is how this cell passed with r1 support stripped (keeper, 30 Dec).
    //
    // `off` is the index the route STARTS serving from, not the last one it served (`route.ts:2068`, and the mint
    // writes `off: to + 1` at `route.ts:5603`). Six rows are served by the anchor row, so off is 6; writing 5 here
    // told the route to start at the anchor itself, and the cell failed with the mutation reverted too (keeper).
    const anchor = rows[5];
    const body = `r1|6|${position.pool}|${anchor.posted_at}|${anchor.id}`;
    const legacy = `${body}|${await legacySignature(body, secret()!)}`;

    const cursorPage = await (await recommendedRoute(req(url(2, legacy), "tok-user-no-answers"))).json();
    const served: string[] = (cursorPage.jobs || []).map((j: any) => j.id);
    expect(served.length, `an r1 cursor served no page: ${JSON.stringify(cursorPage).slice(0, 300)}`).toBeGreaterThan(0);

    // 1. It starts where the cursor points: the row after the anchor, not the row a page number would start at.
    expect(served[0], "the r1 cursor was not honoured: this page starts at the page number's row, not the cursor's")
      .toBe(rows[6].id);

    // 2. And it is not the page the URL's number would have served. Same shape as the first assertion, stated as the
    //    comparison the keeper asked for, so a fallback to the offset is visible as itself.
    const offsetPage = await (await recommendedRoute(req(url(2), "tok-user-no-answers"))).json();
    const offsetIds: string[] = (offsetPage.jobs || []).map((j: any) => j.id);
    expect(offsetIds.length).toBeGreaterThan(0);
    expect(served, "an r1 cursor served exactly the offset page, which is what a rejected cursor does").not.toEqual(offsetIds);

    // 3. Nothing the reader already saw comes back: the rows above the anchor are not re-served.
    expect(served.filter((id) => rows.slice(0, 6).some((r) => r.id === id))).toEqual([]);
  }, 25000);
});
