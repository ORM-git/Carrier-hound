// 18 Dec: the failing page-3 read answers at the handler deadline while every statement it issues costs 1.5ms in the
// database and about 190ms round trip alone. The seconds are between statements, so the sequence has to be visible
// inside one request. This header is that, and it is off unless the request asks for it: a diagnostic must not change
// what a reader sees.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { SEARCH_DEADLINE_ENV } from "@/lib/api/responseDeadline";

const state = vi.hoisted(() => ({ rows: [] as any[], delayMs: 0 }));

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));
vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any) => {
          const rows = table.startsWith("jobs") ? state.rows.map((r) => ({ ...r })) : [];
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
    // One signed-in token: the trace is a diagnostic for a signed-in reader, so the cells that read it have to be
    // signed in (main, 20 Dec 2026 - an anonymous caller could otherwise ask for the timing with one request header).
    auth: {
      getUser: async (token: string) =>
        token === "tok-debug"
          ? { data: { user: { id: "u-debug", email: "debug@example.com", user_metadata: {} } }, error: null }
          : { data: { user: null }, error: { message: "invalid" } },
    },
    from,
    rpc: async () => ({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }),
  };
  return { createClient: () => client };
});

let GET: (r: Request) => Promise<Response>;
const prevBudget = process.env.SEARCH_QUERY_BUDGET_MS;
const prevDeadline = process.env[SEARCH_DEADLINE_ENV];

const row = (id: string, location: string) => ({
  id, title: "Mechanical Engineer", company: "Verified Employer", location,
  posted_at: "2026-12-16T10:00:00+00:00", created_at: "2026-12-16T10:00:00+00:00", first_seen_at: "2026-12-16T10:00:00+00:00",
  is_active: true, status: "active", source: "greenhouse", source_type: "ats", country_code: "IN",
  category: "engineering", job_type: "full-time", remote: false, verified: true, description: "",
});

beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    NEXT_PUBLIC_BILLING_ENABLED: "true",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
    SEARCH_QUERY_BUDGET_MS: "400",
    [SEARCH_DEADLINE_ENV]: "6000",
  });
  GET = (await import("@/app/api/jobs/search/route")).GET;
}, 30000);

beforeEach(() => {
  state.rows = [];
  state.delayMs = 0;
});

describe("the debug timing trace", () => {
  it("is absent unless the request asks for it", async () => {
    state.rows = [row("j1", "Nashik, Maharashtra, India")];
    const res = await GET(new Request("http://localhost/api/jobs/search?page=1&pageSize=25&location=Nashik"));
    expect(res.status).toBe(200);
    expect(res.headers.get("x-cm-timing")).toBeNull();
  }, 20000);

  it("is not handed to an anonymous caller even when it asks", async () => {
    // The header says what each stage of the read costs. A caller with no session asking for it is a probe, not a
    // reader, so the trace stays on the server side for them.
    state.rows = [row("j1", "Nashik, Maharashtra, India")];
    const res = await GET(new Request("http://localhost/api/jobs/search?page=1&pageSize=25&location=Nashik", {
      headers: { "x-cm-debug-timing": "1" },
    }));
    expect(res.status).toBe(200);
    expect(res.headers.get("x-cm-timing")).toBeNull();
  }, 20000);

  it("records the client, each window in order, and the gap between them", async () => {
    state.rows = [
      row("j1", "Nashik, Maharashtra, India"),
      row("j2", "Nashik, Maharashtra, India"),
      ...Array.from({ length: 99 }, (_, i) => row(`m${i}`, "Mansfield, Massachusetts")),
    ];
    state.delayMs = 50;
    const res = await GET(new Request("http://localhost/api/jobs/search?page=1&pageSize=25&location=Nashik", {
      headers: { "x-cm-debug-timing": "1", Authorization: "Bearer tok-debug" },
    }));
    const trace = res.headers.get("x-cm-timing") || "";
    expect(res.status).toBe(200);
    expect(trace).toContain("t_client_created=");
    expect(trace).toContain("window1_issued_at=");
    expect(trace).toContain("window1_resolved=");
    // The second window is where the live read stops answering, so its issue must be visible too.
    expect(trace).toContain("window2_issued_at=");
    expect(trace).toContain("gap_to_window2=");
    expect(trace).toContain("trace_total=");
  }, 20000);

  it("says a statement was issued and never came back, rather than omitting it", async () => {
    // The handler deadline arrives while the first window is still in flight: the trace must name it as unresolved,
    // which is the fact that separates a hanging fetch from a slow query.
    state.rows = [row("j1", "Nashik, Maharashtra, India")];
    state.delayMs = 1500;
    const prev = process.env[SEARCH_DEADLINE_ENV];
    process.env[SEARCH_DEADLINE_ENV] = "300";
    try {
      const res = await GET(new Request("http://localhost/api/jobs/search?page=1&pageSize=25&location=Nashik", {
        headers: { "x-cm-debug-timing": "1", Authorization: "Bearer tok-debug" },
      }));
      const trace = res.headers.get("x-cm-timing") || "";
      expect(res.status).toBe(503);
      expect(["handler-deadline", "wrapper-deadline"]).toContain(res.headers.get("x-cm-degraded"));
      expect(trace).toContain("window1_issued_at=");
      expect(trace).toContain("window1_unresolved");
      expect(trace).not.toContain("window1_resolved=");
    } finally {
      process.env[SEARCH_DEADLINE_ENV] = prev;
    }
  }, 20000);
});

describe("the plain page read carries its own marks (22 Dec)", () => {
  // The unfiltered deep page goes through withQueryBudget, not the ladder, and it emitted no marks at all: a live
  // page=2500 answered 503 at 4300ms with a trace of exactly `t_client_created=0; trace_total=4300`, and a SUCCESSFUL
  // page=100 emitted exactly as little. That control is the reason this block exists - an empty trace proved nothing
  // about where the time went, because the branch never wrote to it. One cell per mark, so each mark is pinned by a
  // cell that fails without it rather than by the block as a whole.
  const SIGNED = { "x-cm-debug-timing": "1", Authorization: "Bearer tok-debug" };
  const DEEP = "http://localhost/api/jobs/search?page=2&pageSize=25";

  it("names the window it is about to spend, before it spends it", async () => {
    state.rows = Array.from({ length: 60 }, (_, i) => row(`r${i}`, "Nashik, Maharashtra, India"));
    state.delayMs = 20;
    const res = await GET(new Request(DEEP, { headers: SIGNED }));
    const trace = res.headers.get("x-cm-timing") || "";
    expect(res.status).toBe(200);
    // The width of the window, not the time it took: 4300 on live is this number, and reading it as a duration is what
    // turned "the window closed" into "the query took 4.3s".
    expect(trace).toContain("querybudget_window=");
  }, 20000);

  it("says the page read was issued", async () => {
    state.rows = Array.from({ length: 60 }, (_, i) => row(`r${i}`, "Nashik, Maharashtra, India"));
    state.delayMs = 20;
    const res = await GET(new Request(DEEP, { headers: SIGNED }));
    const trace = res.headers.get("x-cm-timing") || "";
    expect(trace).toContain("page_issued_at=");
  }, 20000);

  it("records the page read's own duration when it settles, which is the arm that answered", async () => {
    state.rows = Array.from({ length: 60 }, (_, i) => row(`r${i}`, "Nashik, Maharashtra, India"));
    state.delayMs = 20;
    const res = await GET(new Request(DEEP, { headers: SIGNED }));
    const trace = res.headers.get("x-cm-timing") || "";
    expect(res.status).toBe(200);
    expect(trace).toContain("page_resolved=");
    expect(trace).not.toContain("page_unresolved");
  }, 20000);

  it("says the page read never came back, and names the window as the bound that closed it", async () => {
    // A read slower than the window: the response is the query-timeout 503, and the trace has to say that the read was
    // issued and did not return, plus which bound fired. Without both, a cancelled statement and a statement that
    // finished at the deadline are the same three marks.
    state.rows = Array.from({ length: 60 }, (_, i) => row(`r${i}`, "Nashik, Maharashtra, India"));
    state.delayMs = 1500;
    const res = await GET(new Request(DEEP, { headers: SIGNED }));
    const trace = res.headers.get("x-cm-timing") || "";
    expect(res.status).toBe(503);
    expect(res.headers.get("x-cm-degraded")).toBe("query-timeout");
    expect(trace).toContain("page_issued_at=");
    expect(trace).toContain("page_unresolved");
    expect(trace).toContain("querybudget_expired=");
    expect(trace).not.toContain("page_resolved=");
  }, 20000);
});

afterAll(() => {
  if (prevBudget === undefined) delete process.env.SEARCH_QUERY_BUDGET_MS;
  else process.env.SEARCH_QUERY_BUDGET_MS = prevBudget;
  if (prevDeadline === undefined) delete process.env[SEARCH_DEADLINE_ENV];
  else process.env[SEARCH_DEADLINE_ENV] = prevDeadline;
});
