/**
 * Row 261: drives one set of jobs down the ranked branch and down each branch that answers in its place.
 *
 * Not a test file. The cells that are green on main and the cells that are red on main are in two test files, and both use
 * this one, so that they ask the same question of the same pages.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { matchesPostgrestOr } from "@/lib/jobs/__tests__/postgrestLogicTree";

export type Reader = "guest" | "free" | "pro";
export type Branch = "ranked" | "relaxed" | "pool-timeout" | "pool-timeout-fallback" | "deadline";
export type Page = {
  status: number; headers: Headers; body: any; jobs: any[]; ids: string[];
  /** Every id in the database, newest first by `posted_at`: the column that every recency read orders by. */
  newest: string[];
};

const HOUR = 3_600_000;
export const PAGE_SIZE = 8;
export const companyOf = (id: string) => `Fixture Employer ${Number(id.slice(-12))}`;

/** What the fake database holds, and what it does wrong. */
export const db = {
  tables: {} as Record<string, any[]>,
  /** How many of the next jobs list reads never answer. */
  hang: 0,
  /** Runs once, after the next jobs list read has its rows: a write that lands between two reads of one request. */
  afterRead: null as null | (() => void),
};

/** Honours the column list, so a branch that does not ask for a column does not get it. */
const project = (row: any, cols: string | null) => {
  if (!cols || cols.trim() === "*") return { ...row };
  const names = cols.replace(/\([^)]*\)/g, "").split(",").map((c) => c.trim());
  return Object.fromEntries(names.filter((n) => n in row).map((n) => [n, row[n]]));
};

export const fakeClient = () => ({
  auth: {
    getUser: async (token: string) => (token === "free" || token === "pro"
      ? { data: { user: { id: token, email: `${token}@example.com`, user_metadata: {} } }, error: null }
      : { data: { user: null }, error: { message: "invalid" } }),
    getSession: async () => ({ data: { session: null }, error: null }),
  },
  rpc: async () => ({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }),
  from: (table: string) => {
    const preds: Array<(r: any) => boolean> = [];
    const orders: Array<{ col: string; asc: boolean }> = [];
    let cols: string | null = null;
    let slice: [number, number] | null = null;
    const run = () => {
      const rows = (db.tables[table] ?? []).filter((r) => preds.every((p) => p(r))).sort((a, b) => {
        for (const { col, asc } of orders) {
          if (a[col] === b[col]) continue;
          if (a[col] == null) return 1;
          if (b[col] == null) return -1;
          return (a[col] > b[col] ? 1 : -1) * (asc ? 1 : -1);
        }
        return 0;
      });
      const data = (slice ? rows.slice(slice[0], slice[1] + 1) : rows).map((r) => project(r, cols));
      if (slice && table.startsWith("jobs") && db.afterRead) {
        const write = db.afterRead;
        db.afterRead = null;
        write();
      }
      return { data, count: rows.length, error: null };
    };
    const where = (p: (r: any) => boolean) => (preds.push(p), builder);
    const steps: Record<string, (...args: any[]) => any> = {
      select: (c: string) => ((cols = c), builder),
      eq: (c, v) => where((r) => r[c] === v),
      neq: (c, v) => where((r) => r[c] !== v),
      in: (c, vs) => where((r) => vs.includes(r[c])),
      gte: (c, v) => where((r) => r[c] != null && r[c] >= v),
      lte: (c, v) => where((r) => r[c] != null && r[c] <= v),
      gt: (c, v) => where((r) => r[c] != null && r[c] > v),
      lt: (c, v) => where((r) => r[c] != null && r[c] < v),
      is: (c, v) => where((r) => (r[c] ?? null) === v),
      ilike: (c, p) => where((r) => matchesPostgrestOr(`${c}.ilike.${p}`, r)),
      not: (c, op, v) => where((r) => matchesPostgrestOr(`${c}.not.${op}.${v}`, r)),
      or: (expr) => where((r) => matchesPostgrestOr(expr, r)),
      order: (col, o) => (orders.push({ col, asc: o?.ascending !== false }), builder),
      range: (from, to) => ((slice = [from, to]), builder),
      limit: (n) => ((slice = [0, n - 1]), builder),
      maybeSingle: async () => ({ data: run().data[0] ?? null, error: null }),
      single: async () => ({ data: run().data[0] ?? null, error: null }),
      then: (ok, fail) => {
        if (slice && table.startsWith("jobs") && db.hang > 0) {
          db.hang -= 1;
          return new Promise(() => {});
        }
        return Promise.resolve(run()).then(ok, fail);
      },
    };
    const builder: any = new Proxy({}, { get: (_t, step) => steps[String(step)] ?? (() => builder) });
    return builder;
  },
});

/**
 * `count` jobs, one an hour, job 1 the newest. Every column that a card prints is filled. Even jobs match the reader's
 * skills and odd ones do not, so rank order and date order differ. The rows are stored oldest first, so a read that
 * forgets its ORDER BY is not in order by luck. `jobs.logo_url` is empty, as it is on most rows: the mark is the company's.
 */
export function serve(count: number) {
  const now = Date.now();
  const jobs = Array.from({ length: count }, (_, k) => count - k).map((i) => {
    const id = `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
    const at = new Date(now - i * HOUR).toISOString();
    return {
      id, title: `Frontend Developer ${i}`, company: companyOf(id), company_id: `co_${i}`, logo_url: null,
      companies: { name: companyOf(id), domain: `employer-${i}.test`, logo_url: `https://logo.test/${i}.png` },
      category: "engineering", role_category: "frontend", job_function_category: "Software Engineering",
      country: "IN", country_code: "IN", location: `City ${i}, India`, remote: true, remote_scope: "remote", remote_eligibility: "country",
      job_type: "full-time", experience_level: "mid", experience_years_min: 2, experience_years_max: 4,
      salary_min: 1200000, salary_max: 1800000, currency: "INR", salary_period: "year", salary_text: "12L - 18L",
      apply_url: `https://careers.employer-${i}.test/apply`, skills: i % 2 ? ["Excel"] : ["React", "TypeScript"],
      description: "You build the web app with the product team, and you own what you ship to our customers.",
      verified: true, status: "active", is_active: true, posted_at: at, first_seen_at: at, created_at: at,
    };
  });
  const users = ["free", "pro"];
  db.hang = 0;
  db.afterRead = null;
  db.tables = {
    jobs, jobs_public: jobs,
    subscriptions: [{ user_id: "pro", status: "active", plan_id: "monthly", current_period_end: new Date(now + 720 * HOUR).toISOString() }],
    user_preferences: users.map((user_id) => ({
      user_id, roles: ["Frontend Developer"], experience_level: "mid", remote_preference: null, locations: [], employment_types: [], categories: [],
    })),
    onboarding_resume_profiles: users.map((user_id) => ({
      user_id, parse_status: "parsed", source_storage_path: `resumes/${user_id}.pdf`,
      profile: { jobTitles: ["Frontend Developer"], skills: ["React", "TypeScript"], preferredRoles: ["Frontend Developer"], education: [], yearsOfExperience: 3, location: null },
    })),
    onboarding_resume_uploads: users.map((user_id) => ({ user_id, storage_path: `resumes/${user_id}.pdf` })),
  };
}

const ENV = {
  NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
  COMPANY_GROUP_ID_SECRET: "group-secret-for-tests-0123456789", __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  LOCK_LOCATION_SALARY_ENABLED: "true", NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED: "true",
  RECOMMENDED_QUERY_BUDGET_MS: "1800", SEARCH_DEADLINE_FORCE_DEBUG: "true",
};
export const setEnv = () => { Object.assign(process.env, ENV); };
export const clearEnv = () => { for (const name of Object.keys(ENV)) delete process.env[name]; };

export const request = (reader: Reader, query = "", { pageSize = PAGE_SIZE, headers = {} as Record<string, string> } = {}) =>
  new Request(`http://localhost/api/jobs/recommended?page=1&pageSize=${pageSize}${query}`, {
    headers: { ...(reader === "guest" ? {} : { Authorization: `Bearer ${reader}` }), ...headers },
  });

export const read = async (res: Response): Promise<Page> => {
  const body = await res.json();
  const jobs = body.jobs ?? [];
  const newest = [...db.tables.jobs].sort((a, b) => b.posted_at.localeCompare(a.posted_at)).map((j) => j.id);
  return { status: res.status, headers: res.headers, body, jobs, ids: jobs.map((j: any) => String(j.id)), newest };
};

export const get = async (req: Request) => read(await (await import("@/app/api/jobs/recommended/route")).GET(req));

/** One page one for `reader`, answered by `branch`. */
export async function drive(branch: Branch, reader: Reader): Promise<Page> {
  serve(12);
  if (branch === "deadline") {
    // Called the way GET calls it when the handler runs out of time. The reader's answers are read by the page itself,
    // so the page is scored on every run and does not depend on how far a race got.
    const { cheapDegradedResponse } = await import("@/lib/jobs/deadlineFallback");
    const { recommendationTiming } = await import("@/lib/jobs/recommendationTiming");
    return read(await cheapDegradedResponse(
      request(reader), recommendationTiming(null), 900, 800, undefined,
      { isPro: reader === "pro", userId: reader === "guest" ? null : reader }, undefined, Date.now() + 3000,
    ));
  }
  // The strict read hangs, and the plain read then answers. With two hung reads only the cheap recent read is left.
  db.hang = branch === "pool-timeout" ? 1 : branch === "pool-timeout-fallback" ? 2 : 0;
  // No job in the fixture is a contract, so the job-type rung is the first thing that can answer.
  const page = await get(request(reader, branch === "relaxed" ? "&jobType=contract" : ""));
  db.hang = 0;
  return page;
}

const filled = (v: unknown) => v !== undefined && v !== null && v !== "" && !(Array.isArray(v) && v.length === 0);

/**
 * The fields that the ranked card fills and the other branch's card leaves out or leaves empty. Only the same job, in the
 * same state (open or masked) for the same reader, is compared: a masked card is empty on purpose.
 */
export function lostFields(ranked: Page, other: Page): { compared: { open: number; masked: number }; lost: string[] } {
  const byId = new Map(other.jobs.map((j) => [j.id, j]));
  const pairs = ranked.jobs.map((j) => [j, byId.get(j.id)]).filter(([a, b]) => b && a.comp_masked === b.comp_masked);
  const lost = new Set(pairs.flatMap(([a, b]) => Object.keys(a).filter((k) => filled(a[k]) && !filled(b[k]))));
  const open = pairs.filter(([a]) => a.comp_masked === false).length;
  return { compared: { open, masked: pairs.length - open }, lost: [...lost].sort() };
}

/** The ids whose card, drawn from the response by the feed's own component, shows the reader who the employer is. */
export async function drawnOpen(page: Page, reader: Reader): Promise<string[]> {
  const { default: JobCardContent } = await import("@/components/jobs/JobCardContent");
  const nothing = () => {};
  return page.jobs.filter((job, index) => renderToStaticMarkup(createElement(JobCardContent, {
    job, index, isPro: reader === "pro", isSaved: false, matchScore: job.matchScore ?? null, isRecent: false, postedRelative: null,
    companyPills: [], getTagColorClass: () => "", formatRelativeTime: () => "", handleToggleApplied: nothing, handleSaveJob: nothing,
    handleSelectJob: nothing, handleLockedAction: nothing, signedIn: reader !== "guest",
  } as any)).includes(companyOf(job.id))).map((job) => job.id);
}

export const markedOpen = (page: Page) => page.jobs.filter((j) => j.comp_masked === false).map((j) => String(j.id));
export const repeated = (page: Page) => page.ids.filter((id, i) => page.ids.indexOf(id) !== i);
