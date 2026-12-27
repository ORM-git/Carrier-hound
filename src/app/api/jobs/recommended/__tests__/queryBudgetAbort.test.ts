// Owner, 19 Dec 2026, on a feed that took 3.5-6.2s while the database answered in 130ms: a read the query budget gives
// up on used to keep running, so the retry that follows competed with the abandoned read for the same connection pool -
// a timeout cost more than the read it abandoned. This pins the cancellation itself: when the budget wins, the signal
// the query carries is aborted.
//
// The budget is driven by the existing test seam (a symbol on globalThis the harness installs and removes), so this
// asserts which path ran rather than a duration.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ signals: [] as AbortSignal[] }));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any, rej: any) => Promise.resolve({ data: [], error: null }).then(res, rej);
        if (prop === "abortSignal") return (signal: AbortSignal) => (state.signals.push(signal), b);
        if (prop === "select" || prop === "eq" || prop === "or" || prop === "in" || prop === "ilike" || prop === "gte" || prop === "range" || prop === "order" || prop === "not") return () => b;
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: null, error: null });
        return () => b;
      },
    });
    void table;
    return b;
  }
  const client = {
    auth: { getUser: async () => ({ data: { user: { id: "u-budget", email: "u@example.com", user_metadata: {} } }, error: null }) },
    from,
    rpc: async () => ({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }),
  };
  return { createClient: () => client };
});

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));
vi.mock("@/lib/cache/redis", () => ({ getRedis: () => null }));

const SEAM = Symbol.for("careermonke.queryBudgetRace");
let GET: (r: Request) => Promise<Response>;

beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "test-hmac-secret-012345678901234567890",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
  // Every budget expires immediately: the race resolves with the timeout branch, which is the state this test needs.
  (globalThis as any)[SEAM] = async (_work: Promise<unknown>, _ms: number, onTimeout: unknown) => onTimeout;
  GET = (await import("@/app/api/jobs/recommended/route")).GET;
}, 60000);

afterAll(() => { delete (globalThis as any)[SEAM]; });

describe("a read the budget gives up on is cancelled", () => {
  it("aborts the signal the query carries when the budget wins", async () => {
    state.signals.length = 0;
    const res = await GET(new Request("http://localhost/api/jobs/recommended?page=1&pageSize=10", {
      headers: { Authorization: "Bearer tok" },
    }));
    // Whatever the degraded answer is, the request must complete rather than hang.
    expect([200, 503]).toContain(res.status);

    // At least one query was handed a signal, and every one of them was aborted - a read left running is exactly the
    // defect this pins.
    expect(state.signals.length).toBeGreaterThan(0);
    expect(state.signals.every((signal) => signal.aborted)).toBe(true);
  });
});
