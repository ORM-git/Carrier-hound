// Cold deploy, 11 Dec: a signed-in Pro's cold load showed an empty feed. The 12-column jobs_public select carries
// no company and no logo field, so the only source of a logo is the /api/jobs/pro enrichment. That call fires only
// when isPro is true at that moment AND getSession() hands back a token. On a cold load the cookie session is still
// refreshing when the feed runs, getSession() answers null, and the enrichment is skipped silently: no retry, no
// error, and the rows stay logo-less, which the #44 policy then hides. Every row disappears with hasNextPage true.
//
// This pins the trigger: a session that is not there yet must not cost the enrichment.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const reads: any[] = [];
let sessionReads = 0;

function fakeClient(sessions: Array<any>) {
  let call = 0;
  return {
    from() {
      const rec: any = { range: null };
      const b: any = {
        select() { return b; },
        or() { return b; },
        eq() { return b; },
        neq() { return b; },
        in() { return b; },
        is() { return b; },
        not() { return b; },
        lt() { return b; },
        gt() { return b; },
        gte() { return b; },
        lte() { return b; },
        order() { return b; },
        limit() { return b; },
        range(from: number, to: number) { rec.range = [from, to]; return b; },
        then(res: any, rej: any) {
          reads.push({ ...rec });
          return Promise.resolve({ data: POOL, error: null, count: null }).then(res, rej);
        },
      };
      return b;
    },
    rpc: async () => ({ data: null, error: null }),
    auth: {
      getUser: async () => ({ data: { user: { id: "u1" } }, error: null }),
      // A cold load: the first answer is null while the token refresh is still landing, then the session is there.
      getSession: async () => { sessionReads += 1; return { data: { session: sessions[Math.min(call++, sessions.length - 1)] ?? null }, error: null }; },
    },
  };
}

const candidate = { headline: "Backend Engineer", skills: ["Node.js"], experience: [] } as any;
const preferences = { roles: ["Backend Engineer"], experienceLevel: "mid", categories: [] } as any;

function row(n: number) {
  const d = new Date(Date.UTC(2026, 11, 1) - n * 3600 * 1000).toISOString();
  return {
    id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    title: `Backend Engineer ${n}`,
    location: "Remote",
    category: "engineering",
    remote: true,
    country_code: "IN",
    job_type: "full-time",
    verified: true,
    posted_at: d,
    created_at: d,
    first_seen_at: d,
  };
}
const POOL = Array.from({ length: 30 }, (_, i) => row(i));
const SESSION = { access_token: "tok-cold", user: { id: "u1" } };

let fetchCalls: string[] = [];

beforeEach(() => {
  reads.length = 0;
  sessionReads = 0;
  fetchCalls = [];
  (globalThis as any).fetch = vi.fn(async (url: any) => {
    fetchCalls.push(String(url));
    return { ok: true, status: 200, json: async () => ({ jobs: [] }) } as any;
  });
});
afterEach(() => {
  delete (globalThis as any).__mockSupabaseClient;
  delete (globalThis as any).fetch;
});

describe("the Pro enrichment on a cold load", () => {
  it("fires when the session arrives a moment after the feed asks for it", async () => {
    (globalThis as any).__mockSupabaseClient = fakeClient([null, SESSION]);
    const { getLiveJobs } = await import("@/lib/jobs/service");
    const res = await getLiveJobs({ sortBy: "match", candidate, preferences, page: 1, pageSize: 25, isPro: true });

    expect(res.jobs.length).toBe(25);
    // The pool carries no logo source: without this call every row is hidden.
    expect(fetchCalls.filter((u) => u.includes("/api/jobs/pro")).length).toBe(1);
  });

  it("still fires on the first answer when the session is already there", async () => {
    (globalThis as any).__mockSupabaseClient = fakeClient([SESSION]);
    const { getLiveJobs } = await import("@/lib/jobs/service");
    await getLiveJobs({ sortBy: "match", candidate, preferences, page: 1, pageSize: 25, isPro: true });
    expect(fetchCalls.filter((u) => u.includes("/api/jobs/pro")).length).toBe(1);
  });

  it("waits through a multi-second refresh instead of giving up after a second", async () => {
    vi.useFakeTimers();
    try {
      // QA measured the cold refresh at 4.5-5.5s. The session lands on the 13th read: 3.6s at the 300ms poll, which
      // a one-second bound would have missed inside exactly the case the wait exists for.
      (globalThis as any).__mockSupabaseClient = fakeClient([...Array(12).fill(null), SESSION]);
      const { getLiveJobs } = await import("@/lib/jobs/service");
      const pending = getLiveJobs({ sortBy: "match", candidate, preferences, page: 1, pageSize: 25, isPro: true });
      await vi.advanceTimersByTimeAsync(5000);
      const res = await pending;
      expect(res.jobs.length).toBe(25);
      expect(fetchCalls.filter((u) => u.includes("/api/jobs/pro")).length).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops at the deadline when no session ever arrives", async () => {
    vi.useFakeTimers();
    try {
      (globalThis as any).__mockSupabaseClient = fakeClient([null]);
      const { getLiveJobs } = await import("@/lib/jobs/service");
      const pending = getLiveJobs({ sortBy: "match", candidate, preferences, page: 1, pageSize: 25, isPro: true });
      await vi.advanceTimersByTimeAsync(9000);
      const res = await pending;
      // The rows still come back; only the enrichment is skipped, and it is skipped once, not forever.
      expect(res.jobs.length).toBe(25);
      expect(fetchCalls.filter((u) => u.includes("/api/jobs/pro")).length).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  // The wait is per page load, not per call: a cold load calls the feed up to four times, and a wait per call would
  // cost an expired-session Pro the ceiling four times over.
  it("waits once for the whole page load, not once per feed call", async () => {
    vi.useFakeTimers();
    try {
      const { getLiveJobs, __resetSessionWaitForTests, FEED_SESSION_WAIT_MS } = await import("@/lib/jobs/service");
      __resetSessionWaitForTests();
      (globalThis as any).__mockSupabaseClient = fakeClient([null]);

      const first = getLiveJobs({ sortBy: "match", candidate, preferences, page: 1, pageSize: 25, isPro: true });
      await vi.advanceTimersByTimeAsync(FEED_SESSION_WAIT_MS + 500);
      await first;
      const afterFirstPage = sessionReads;
      expect(afterFirstPage).toBeGreaterThan(1);
      expect(afterFirstPage).toBeLessThan(25);

      const second = getLiveJobs({ sortBy: "match", candidate, preferences, page: 1, pageSize: 25, isPro: true });
      await vi.advanceTimersByTimeAsync(FEED_SESSION_WAIT_MS + 500);
      await second;
      // The next page of the same load does not start a second wait: at most one direct read looking for a session.
      expect(sessionReads - afterFirstPage).toBeLessThanOrEqual(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("takes its ceiling from the page's bootstrap budget, not from a number of its own", async () => {
    const { FEED_SESSION_WAIT_MS } = await import("@/lib/jobs/service");
    const pageBudget = Math.max(200, parseInt(process.env.JOBS_CONTEXT_CAP_MS || "6000", 10) || 6000);
    expect(FEED_SESSION_WAIT_MS).toBe(pageBudget);
  });
});
