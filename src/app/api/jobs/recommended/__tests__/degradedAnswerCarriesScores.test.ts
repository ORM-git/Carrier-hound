/**
 * Owner report, 20 Dec, on his Free feed: every card said "Not scored yet" under "This list could not be ranked in
 * time". Measured twice on the live site: `x-cm-degraded: deadline-fallback`, 25 rows, 0 scored, 6.8s.
 *
 * The fallback can only score what it has answers for, and it looked in three places - the answers this request
 * resolved, a one-minute edge cache, then a bounded read. When reads are slow for longer than that minute the cache is
 * empty and the page has no numbers, which is the state he photographed.
 *
 * This cell pins the half that matters to a reader: when the answers ARE available to the fallback, the page it serves
 * carries scores. Fails when the fallback stops consulting the cache, and fails when it serves rows without scoring.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const ANSWERS = {
  roles: ["engineering"],
  experienceLevel: "senior",
  remotePreference: "any",
  locations: ["Bengaluru, India"],
  employmentTypes: ["full-time"],
  categories: ["engineering"],
  minSalary: null,
  salaryCurrency: "INR",
  country: "India",
  countryCode: "IN",
  resumeProfile: {
    confirmedAt: "2026-12-01T00:00:00.000Z",
    skills: ["TypeScript", "PostgreSQL"],
    experience: [{ id: "e1", company: "Acme", role: "Engineer", startDate: "2021-01", endDate: "Present", bullets: ["Built services in TypeScript."] }],
  },
  preferredSkills: [],
};

const readEdgePayload = vi.fn(async () => ANSWERS as any);
const writeEdgePayload = vi.fn(async () => true);

vi.mock("@/lib/cache/edgePayloadCache", () => ({
  edgeCacheKey: (_url: string, key: string) => new Request(`https://cache.test/${encodeURIComponent(key)}`),
  readEdgePayload: (...args: any[]) => (readEdgePayload as any)(...args),
  writeEdgePayload: (...args: any[]) => (writeEdgePayload as any)(...args),
}));

function jobRows(n = 6) {
  return Array.from({ length: n }, (_, i) => ({
    id: `job-${i + 1}`,
    title: `Engineer ${i + 1}`,
    company: `Company ${i + 1}`,
    company_id: `co_${i + 1}`,
    category: "engineering",
    remote: false,
    remote_scope: "onsite",
    job_type: "full-time",
    location: "Bengaluru, India",
    country_code: "IN",
    country: "IN",
    salary_min: 100000,
    salary_max: 120000,
    currency: "INR",
    salary_period: "year",
    salary_text: "100k - 120k",
    description: "Build backend services in TypeScript and PostgreSQL.",
    skills: ["TypeScript", "PostgreSQL"],
    source_type: "direct",
    source: "direct",
    status: "active",
    is_active: true,
    posted_at: new Date().toISOString(),
    created_at: new Date().toISOString(),
  }));
}

function fakeClient(rows: any[]) {
  const builder: any = {};
  const read = () => Promise.resolve({ data: rows, count: rows.length, error: null });
  for (const method of ["select", "eq", "in", "or", "order", "range", "limit", "is", "not", "gte", "lte", "ilike", "filter", "match", "returns", "abortSignal"]) {
    builder[method] = () => builder;
  }
  builder.maybeSingle = read;
  builder.single = read;
  builder.then = (onFulfilled: any, onRejected: any) => read().then(onFulfilled, onRejected);
  builder.catch = () => builder;
  return { from: () => builder, rpc: () => builder, auth: { getUser: () => Promise.resolve({ data: { user: { id: "u-1" } }, error: null }) } };
}

async function fallback(req: Request, resolved: any) {
  (globalThis as any).__mockSupabaseClient = fakeClient(jobRows());
  const { cheapDegradedResponse } = await import("@/lib/jobs/deadlineFallback");
  const { recommendationTiming } = await import("@/lib/jobs/recommendationTiming");
  const timing = recommendationTiming(null);
  const res = await cheapDegradedResponse(
    req,
    timing,
    900,
    800,
    undefined,
    resolved,
    { server: [], stage: [], on: false },
    Date.now() + 3000,
  );
  return { res, body: await res.json() };
}

beforeEach(() => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-key";
  process.env.LOCK_LOCATION_SALARY_ENABLED = "true";
  readEdgePayload.mockClear();
  writeEdgePayload.mockClear();
});

afterEach(() => {
  delete (globalThis as any).__mockSupabaseClient;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  delete process.env.LOCK_LOCATION_SALARY_ENABLED;
});

describe("a degraded page carries the numbers when the answers are there", () => {
  it("scores every row it serves when the persisted answers are readable", async () => {
    const req = new Request("http://localhost/api/jobs/recommended?page=1&pageSize=25", {
      headers: { Authorization: "Bearer test-token" },
    });
    const { res, body } = await fallback(req, { isPro: false, userId: "u-1" });

    expect(res.headers.get("x-cm-degraded")).toBe("deadline-fallback");
    expect(body.jobs.length).toBeGreaterThan(0);
    for (const job of body.jobs) {
      expect(typeof job.matchScore, JSON.stringify({ id: job.id, basis: job.scoreBasis })).toBe("number");
      expect(job.scoreBasis).not.toBe("not-computed");
    }
  });
});
