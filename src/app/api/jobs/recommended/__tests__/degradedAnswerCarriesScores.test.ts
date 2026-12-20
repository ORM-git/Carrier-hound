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

/* A cache that behaves like the edge one: an entry written with a TTL is readable until that TTL has passed, and the
   clock is the test's to move. That is what lets a cell ask the question that matters - does a degraded read ten
   minutes after the answers were cached still find them - rather than asserting a number in the source. */
const cacheStore = new Map<string, { payload: any; expiresAt: number }>();
let cacheClock = Date.now();

const readEdgePayload = vi.fn(async (key: any) => {
  const entry = cacheStore.get(String(key?.url ?? key));
  if (!entry) return null;
  return entry.expiresAt > cacheClock ? entry.payload : null;
});
const writeEdgePayload = vi.fn(async (key: any, payload: any, ttlSeconds: number) => {
  cacheStore.set(String(key?.url ?? key), { payload, expiresAt: cacheClock + ttlSeconds * 1000 });
  return true;
});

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
  // The answers read asks user_preferences for the reader's row; everything else in this path asks for job rows.
  const prefsBuilder: any = {};
  const prefsRead = () => Promise.resolve({ data: { roles: ["engineering"], preferred_skills: [], locations: ["Bengaluru, India"], experience_level: "senior" }, error: null });
  for (const method of ["select", "eq", "in", "or", "order", "range", "limit", "is", "not", "gte", "lte", "ilike", "filter", "match", "returns", "abortSignal"]) {
    prefsBuilder[method] = () => prefsBuilder;
  }
  prefsBuilder.maybeSingle = prefsRead;
  prefsBuilder.single = prefsRead;
  prefsBuilder.then = (ok: any, bad: any) => prefsRead().then(ok, bad);
  prefsBuilder.catch = () => prefsBuilder;
  return {
    from: (table?: string) => (table === "user_preferences" ? prefsBuilder : builder),
    rpc: () => builder,
    auth: { getUser: () => Promise.resolve({ data: { user: { id: "u-1" } }, error: null }) },
  };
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
  cacheStore.clear();
  cacheClock = Date.now();
});

afterEach(() => {
  delete (globalThis as any).__mockSupabaseClient;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  delete process.env.LOCK_LOCATION_SALARY_ENABLED;
});

describe("a degraded page carries the numbers when the answers are there", () => {
  it("scores every row it serves when the persisted answers are readable", async () => {
    const { FEED_ANSWERS_CACHE_TTL_SECONDS } = await import("@/lib/jobs/deadlineFallback");
    const { edgeCacheKey } = await import("@/lib/cache/edgePayloadCache");
    await writeEdgePayload(
      edgeCacheKey("http://localhost/api/jobs/recommended?page=1", "feedanswers:v1:u-1"),
      ANSWERS,
      FEED_ANSWERS_CACHE_TTL_SECONDS
    );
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

describe("the answers survive a slow minute", () => {

  async function seedAnswersAsTheHandlerWould() {
    const { FEED_ANSWERS_CACHE_TTL_SECONDS } = await import("@/lib/jobs/deadlineFallback");
    const { edgeCacheKey } = await import("@/lib/cache/edgePayloadCache");
    const key = edgeCacheKey("http://localhost/api/jobs/recommended?page=1", "feedanswers:v1:u-1");
    await writeEdgePayload(key, ANSWERS, FEED_ANSWERS_CACHE_TTL_SECONDS);
  }

  /* Owner, 20 Dec: the cache was one minute, and the page he photographed is what a slow minute produces - the handler
     never wrote it, so the degraded read had nothing to score with. Ten minutes after the write is the property that
     matters, and it fails the moment the TTL goes back to a minute. */
  it("still scores a degraded read ten minutes after the answers were cached", async () => {
    await seedAnswersAsTheHandlerWould();
    cacheClock += 10 * 60 * 1000;

    const req = new Request("http://localhost/api/jobs/recommended?page=1&pageSize=25", {
      headers: { Authorization: "Bearer test-token" },
    });
    const { body } = await fallback(req, { isPro: false, userId: "u-1" });

    expect(body.jobs.length).toBeGreaterThan(0);
    for (const job of body.jobs) {
      expect(typeof job.matchScore, JSON.stringify({ id: job.id, basis: job.scoreBasis })).toBe("number");
    }
  });

  /* A reader's very first degraded read has no cache to read from, so the fallback pays for the answers itself. If it
     does not leave them behind, every later degraded read pays again and the slow minute still empties the page. */
  it("writes back the answers it had to fetch, so the next degraded read finds them", async () => {
    const req = new Request("http://localhost/api/jobs/recommended?page=1&pageSize=25", {
      headers: { Authorization: "Bearer test-token" },
    });
    await fallback(req, { isPro: false, userId: "u-1" });

    const { FEED_ANSWERS_CACHE_TTL_SECONDS } = await import("@/lib/jobs/deadlineFallback");
    expect(writeEdgePayload).toHaveBeenCalled();
    const [key, payload, ttl] = writeEdgePayload.mock.calls[0] as any[];
    expect(payload).toBeTruthy();
    expect(ttl).toBe(FEED_ANSWERS_CACHE_TTL_SECONDS);

    // And it is readable ten minutes later, which is the whole point of writing it.
    cacheClock += 10 * 60 * 1000;
    const found = await readEdgePayload(key);
    expect(found).toBeTruthy();
  });
});
