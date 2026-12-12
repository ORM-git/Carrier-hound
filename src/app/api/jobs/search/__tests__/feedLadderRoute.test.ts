import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";

// The ladder on /api/jobs/search: when the strict filters return nothing on page 1, the feed lightens them one rung
// at a time instead of ending the list, and the response names the rung it used. The case below is the one that
// matters - the strict query matches nothing and the ladder is what fills the page - and it goes red when the ladder
// is switched off, which is the only thing that makes it a test of the ladder rather than of the fixture.
//
// The mock applies `eq` filters only, so the strict miss is built with one: every job is on-site, and the request asks
// for remote-only. The ladder's first applicable rung is the work model.

const state = vi.hoisted(() => ({
  users: {} as Record<string, { id: string; email: string; user_metadata: Record<string, unknown> }>,
  tables: {} as Record<string, any[]>,
  // Every query builder that had an AbortSignal attached. Counted so a test can prove the ladder's queries carry one.
  aborts: 0,
}));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const filters: Array<[string, unknown]> = [];
    // `gte` is honoured so a date window can be tested: without it the mock ignores the posted_at cutoff entirely and
    // a "the window is never relaxed" case would pass for the wrong reason.
    const atLeast: Array<[string, any]> = [];
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then")
          return (res: any, rej: any) => {
            const data = (state.tables[table] || []).filter(
              (r) => filters.every(([c, v]) => r[c] === v) && atLeast.every(([c, v]) => r[c] != null && r[c] >= v)
            );
            return Promise.resolve({ data, count: data.length, error: null }).then(res, rej);
          };
        if (prop === "eq") return (c: string, v: unknown) => (filters.push([c, v]), b);
        if (prop === "gte") return (c: string, v: any) => (atLeast.push([c, v]), b);
        if (prop === "abortSignal") return () => (state.aborts++, b);
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: null, error: null });
        return () => b;
      },
    });
    return b;
  }
  const client = {
    auth: {
      getUser: async (token: string) => {
        const user = state.users[token];
        return user ? { data: { user }, error: null } : { data: { user: null }, error: { message: "invalid" } };
      },
    },
    from,
    rpc: async () => ({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }),
  };
  return { createClient: () => client };
});

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const mk = (n: number) => ({
  id: `00000000-0000-4000-8000-0000000001${String(n).padStart(2, "0")}`, title: `Role ${n}`, company: "Acme",
  location: "Bengaluru, India", category: "engineering", remote: false, remote_scope: "onsite", country_code: "IN",
  job_type: "full-time", verified: false,
  posted_at: new Date(Date.UTC(2026, 11, 8, 12, 0) - n * 3600e3).toISOString(), created_at: new Date().toISOString(),
  top_keywords: [], company_id: "co_1", status: "active", is_active: true,
});

let search: (r: Request) => Promise<Response>;

beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "group-secret-for-tests-0123456789",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
  search = (await import("@/app/api/jobs/search/route")).GET;
}, 60000);

beforeEach(() => {
  delete process.env.TIER_CONTINUATION_ENABLED;
  // The ladder is signed-in only (owner's ask was his own feed; a guest's page is unchanged).
  state.users = { "tok-signed": { id: "u_signed", email: "signed@example.com", user_metadata: {} } };
  const jobs = [mk(1), mk(2), mk(3)];
  state.tables = { jobs, jobs_public: jobs, subscriptions: [], user_preferences: [] };
});

const get = (qs: string, token: string | null = "tok-signed") =>
  search(new Request(`http://localhost/api/jobs/search?${qs}`, token ? { headers: { Authorization: `Bearer ${token}` } } : {}));

describe("the feed ladder on /api/jobs/search", () => {
  it("strict filters return nothing: the ladder fills the page and names the rung", async () => {
    const res = await get("remoteOnly=true&pageSize=25");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.jobs.length).toBeGreaterThan(0);
    expect(body.relaxed).toContain("work_model");
    expect(res.headers.get("x-cm-relaxed")).toContain("work_model");
    expect(res.headers.get("server-timing")).toContain("work_model");
    // Every row on the page came from the rung, and each one says so by name.
    for (const job of body.jobs) expect(job.relaxation).toBe("work_model");
  });

  it("a strict row carries no marker", async () => {
    process.env.TIER_CONTINUATION_ENABLED = "false";
    const res = await get("pageSize=25");
    const body = await res.json();
    expect(body.jobs.length).toBeGreaterThan(0);
    for (const job of body.jobs) expect(job.relaxation).toBeUndefined();
  });

  it("a guest gets no ladder: the strict miss stays empty and says nothing", async () => {
    // Signed-in only (main's ruling): the owner's ask was his own feed, and a guest already gets a full page signed
    // out. Red if the gate is dropped - the guest would get the same work_model rows the signed-in case above gets.
    const res = await get("remoteOnly=true&pageSize=25", null);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.jobs).toEqual([]);
    expect(body.relaxed).toBeUndefined();
    expect(res.headers.get("x-cm-relaxed")).toBeNull();
  });

  it("the ladder's own queries run under an abort signal", async () => {
    // A guest runs the route's window query and no ladder; a signed-in reader runs the window and then one query per
    // rung. If the ladder's query goes back to running bare, the two counts match and this goes red.
    state.aborts = 0;
    await get("remoteOnly=true&pageSize=25", null);
    const guest = state.aborts;
    state.aborts = 0;
    const res = await get("remoteOnly=true&pageSize=25");
    const body = await res.json();
    expect(body.relaxed).toContain("work_model"); // the ladder ran
    expect(state.aborts).toBeGreaterThan(guest);
  });

  it("an explicit date window is never relaxed on this route either", async () => {
    // Same exemption as the recommended route (owner, 11 Dec). The fixture rows are about three days old, so a 24h
    // window matches nothing; the ladder may relax other rungs but must keep the window, so the page stays empty.
    const narrow = await (await get("datePosted=24h&remoteOnly=true&pageSize=25")).json();
    expect(narrow.jobs).toEqual([]);
    expect(narrow.relaxed ?? []).not.toContain("date");
    // And the ladder does run here when the window is absent, so the empty page is the window's doing, not a dead ladder.
    const wide = await (await get("remoteOnly=true&pageSize=25")).json();
    expect(wide.jobs.length).toBeGreaterThan(0);
    expect(wide.relaxed).toContain("work_model");
  });

  it("an explicit off value gives today's behaviour: no rows, no relaxed field", async () => {
    process.env.TIER_CONTINUATION_ENABLED = "false";
    const res = await get("remoteOnly=true&pageSize=25");
    const body = await res.json();
    expect(body.jobs).toEqual([]);
    expect(body.relaxed).toBeUndefined();
    expect(res.headers.get("x-cm-relaxed")).toBeNull();
  });
});
