// The default feed never read the job function pick, so the picker changed nothing on the sort most readers are on.
// These cells run the route, and its deadline answer, over a corpus where most rows are outside the pick: whatever
// read serves the page, and however far the ladder widens, no row from outside it may come back.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { matchesPostgrestOr } from "@/lib/jobs/__tests__/postgrestLogicTree";

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const FUNCTIONS = [
  ["Sales", "Inside Sales"], ["Sales", "Inside Sales"], ["Sales", "Retail Sales"],
  ["Marketing", "Growth Marketing"], ["Marketing", "Growth Marketing"], ["Finance", "Banking"], ["Finance", "Banking"], [null, null],
] as const;
const PILL_TITLES: Record<string, string> = { "Account Executive, SMB": "Role 1" };

const ROWS = FUNCTIONS.map(([category, section], i) => ({
  id: `job-${i + 1}`, title: `Role ${i + 1}`, company: `Company ${i + 1}`, company_id: `co_${i + 1}`, category: "other",
  job_function_category: category, job_function_section: section,
  remote: false, remote_scope: "onsite", job_type: "full-time", location: "Austin, Texas, United States", country_code: "US", country: "US",
  source_type: "direct", source: "direct", status: "active", is_active: true, apply_url: `https://employer${i + 1}.example/jobs/${i + 1}`,
  description: "", skills: [], posted_at: new Date(Date.now() - i * 60_000).toISOString(), created_at: new Date().toISOString(),
}));

const rpcCalls: Array<{ name: string; args: any }> = [];
function builder(rows: any[]) {
  const preds: Array<(r: any) => boolean> = [];
  let window: [number, number] | null = null;
  const run = () => {
    const all = rows.filter((r) => preds.every((p) => p(r)));
    return Promise.resolve({ data: window ? all.slice(window[0], window[1] + 1) : all, count: all.length, error: null });
  };
  const b: any = new Proxy({}, {
    get(_t, prop) {
      if (prop === "then") return (ok: any, err: any) => run().then(ok, err);
      if (prop === "eq") return (c: string, v: unknown) => (preds.push((r) => r[c] === v), b);
      if (prop === "in") return (c: string, v: unknown[]) => (preds.push((r) => v.includes(r[c])), b);
      if (prop === "or") return (expr: string) => (preds.push((r) => matchesPostgrestOr(expr, r)), b);
      if (prop === "range") return (from: number, to: number) => ((window = [from, to]), b);
      if (prop === "limit") return (n: number) => ((window = [0, n - 1]), b);
      if (prop === "maybeSingle" || prop === "single") return async () => ({ data: null, error: null });
      return () => b;
    },
  });
  return b;
}

beforeEach(() => {
  rpcCalls.length = 0;
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "group-secret-for-tests-0123456789", __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
    JOB_FUNCTION_PILL_FILTER_ENABLED: "true", TIER_CONTINUATION_ENABLED: "true",
  });
  (globalThis as any).__mockSupabaseClient = {
    auth: { getUser: async () => ({ data: { user: null }, error: null }) },
    from: (table: string) => builder(table.startsWith("jobs") ? ROWS : []),
    rpc: (name: string, args: any) => {
      rpcCalls.push({ name, args });
      if (name !== "jobs_matching_job_function_filter") return Promise.resolve({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null });
      return builder(ROWS.filter((r) => args.p_pill.some((p: string) => PILL_TITLES[p] === r.title)));
    },
  };
});
afterEach(() => {
  delete (globalThis as any).__mockSupabaseClient;
  for (const k of ["SUPABASE_SERVICE_ROLE_KEY", "JOB_FUNCTION_PILL_FILTER_ENABLED", "TIER_CONTINUATION_ENABLED"]) delete process.env[k];
});

const url = (pick: Record<string, string>) => `http://localhost/api/jobs/recommended?${new URLSearchParams({ page: "1", pageSize: "25", ...pick })}`;
const ids = (body: any) => body.jobs.map((j: any) => j.id).sort();

async function fromRoute(pick: Record<string, string>) {
  const { GET } = await import("@/app/api/jobs/recommended/route");
  const res = await GET(new Request(url(pick)));
  return { status: res.status, body: await res.json() };
}
async function fromDeadline(pick: Record<string, string>) {
  const { cheapDegradedResponse } = await import("@/lib/jobs/deadlineFallback");
  const { recommendationTiming } = await import("@/lib/jobs/recommendationTiming");
  const res = await cheapDegradedResponse(
    new Request(url(pick)), recommendationTiming(null), 6500, 6500, undefined,
    { isPro: false, userId: null, answers: null }, { server: [], stage: [], on: false }, Date.now() + 3000,
  );
  return { status: res.status, body: await res.json() };
}

describe.each([["the route", fromRoute], ["the deadline answer", fromDeadline]])("the job function pick on %s", (_name, read) => {
  it("a category returns every row in it and none outside it", async () => {
    const { status, body } = await read({ jobFunctionCategory: "Sales" });
    expect(status, JSON.stringify(body)).toBe(200);
    expect(ids(body)).toEqual(["job-1", "job-2", "job-3"]);
  });

  it("a section narrows inside the category", async () => {
    const { body } = await read({ jobFunctionCategory: "Sales", jobFunctionSection: "Inside Sales" });
    expect(ids(body)).toEqual(["job-1", "job-2"]);
  });

  it("a pill is read through its relation function, comma and all", async () => {
    const { body } = await read({ jobFunctionCategory: "Sales", jobFunctionSection: "Inside Sales", jobFunctionPill: "Account Executive, SMB" });
    expect(ids(body)).toEqual(["job-1"]);
    expect(rpcCalls.some((c) => c.name === "jobs_matching_job_function_filter")).toBe(true);
  });

  it("no pick, or the flag off, leaves the feed as it was", async () => {
    expect((await read({})).body.jobs).toHaveLength(ROWS.length);
    process.env.JOB_FUNCTION_PILL_FILTER_ENABLED = "false";
    expect((await read({ jobFunctionCategory: "Sales" })).body.jobs).toHaveLength(ROWS.length);
  });
});
