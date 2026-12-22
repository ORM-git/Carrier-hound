// The forced deadline is an instrument for proving the deadline fallback on a live build: a client cannot make a
// deadline happen, so two rows (106 and the deadline-selection defect) could not be verified live. It is gated on the
// env flag AND the request header, and these cells pin both halves - that it is inert without both, and that it really
// does reach the cut path when both are set.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { SEARCH_DEADLINE_FORCE_ENV, SEARCH_DEADLINE_FORCE_HEADER } from "@/lib/api/responseDeadline";

const state = vi.hoisted(() => ({ rows: [] as any[], delayMs: 0, grow: false, reads: 0 }));

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));
vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any) => {
          const rows = table.startsWith("jobs")
            ? state.rows.map((r, i) => ({ ...r, ...(state.grow ? { id: `${r.id}-${state.reads}-${i}` } : {}) }))
            : [];
          state.reads += 1;
          const settle = () => Promise.resolve({ data: rows, count: null, error: null }).then(res);
          return state.delayMs > 0 ? new Promise((r) => setTimeout(r, state.delayMs)).then(settle) : settle();
        };
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: null, error: null });
        return () => b;
      },
    });
    return b;
  }
  const client = {
    auth: { getUser: async () => ({ data: { user: null }, error: { message: "invalid" } }) },
    from,
    rpc: async () => ({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }),
  };
  return { createClient: () => client };
});

let GET: (r: Request) => Promise<Response>;
const row = (id: string, location: string) => ({
  id, title: "Mechanical Engineer", company: "Verified Employer", location,
  posted_at: "2026-12-16T10:00:00+00:00", created_at: "2026-12-16T10:00:00+00:00",
  first_seen_at: "2026-12-16T10:00:00+00:00", is_active: true, status: "active",
  source: "greenhouse", source_type: "ats", country_code: "IN", category: "engineering",
  job_type: "full-time", remote: false, verified: true, description: "",
});

const url = "http://localhost/api/jobs/search?page=1&pageSize=25&location=Nashik";
const withHeader = () => new Request(url, { headers: { [SEARCH_DEADLINE_FORCE_HEADER]: "1" } });

beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    NEXT_PUBLIC_BILLING_ENABLED: "true",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
  GET = (await import("@/app/api/jobs/search/route")).GET;
}, 30000);

afterAll(() => { delete process.env[SEARCH_DEADLINE_FORCE_ENV]; });

beforeEach(() => {
  delete process.env[SEARCH_DEADLINE_FORCE_ENV];
  state.rows = [
    row("j1", "Nashik, Maharashtra, India"),
    row("j2", "Nashik, Maharashtra, India"),
    ...Array.from({ length: 99 }, (_, i) => row(`m${i}`, "Mansfield, Massachusetts")),
  ];
  // 10ms, not 60 (22 Dec): the forced deadline clamps the scan budget to its 400ms floor, so a 60ms simulated read left a
  // 6.7x margin and a loaded CI runner ate it - the scan accumulated nothing before the budget expired, the ladder ran, and
  // the cell saw the 503 it exists to distinguish itself from (run 51039137350, twice on the same cell). The fixture's job is
  // to make the budget expire WITH rows in hand, not to measure the runner's clock; `grow` keeps every window returning new
  // ids, so the scan still runs until the budget is spent. 10ms is a 40x margin against the budget and 150x against the
  // ladder floor, which is more than any runner's jitter.
  state.delayMs = 10;
  state.grow = true;
  state.reads = 0;
});

describe("the forced deadline is unreachable without both keys", () => {
  it("the header alone changes nothing: the page comes back whole, not cut", async () => {
    const res = await GET(withHeader());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.partial).toBeUndefined();
    expect(res.headers.get("x-cm-partial")).toBeNull();
    expect(body.jobs.length).toBeGreaterThan(0);
  });
});

describe("with the env flag as well, the cut path runs", () => {
  it("the same request answers a cut page, and the cut it reports is the scan budget", async () => {
    process.env[SEARCH_DEADLINE_FORCE_ENV] = "true";
    const res = await GET(withHeader());
    const body = await res.json();
    expect(res.status).toBe(200);
    // The instrument's whole purpose: reach the fallback the defect lives in, and say on the answer which cut it was.
    // Asserting the reason, not just that something was cut, is what makes this a cell about the mechanism: a request that
    // outlives the handler's own deadline reports `deadline` instead, which is a different path and fails here rather than
    // passing for the wrong reason (21 Dec: this cell passed alone and failed inside the parallel suite for exactly that).
    expect(body.partial).toBe(true);
    expect(body.partialReason).toBe("budget");
    expect(res.headers.get("x-cm-partial")).toBe("budget");
  });
});
