// A page-number request with a location filter whose strict set is exhausted used to serve the relaxed set from its own
// top, so every page returned page one's rows. Measured live on 01fe49c878e4 (22 Dec): `location=Kohima` gave the same 25
// rows for pages 1, 2, 3, 2500 and 2501 - an endless feed of one screen. The position block stands down when a location
// filter is active, so the ladder ran with no anchor; the refusal now covers that way in, not only the budget-cut one.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ rowsAtZero: [] as any[] }));

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

// Rows exist only at offset 0, like a small city: the strict window at page two's offset is empty, and the relaxed read
// from the top would find the same rows page one already served.
vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any) => Promise.resolve({ data: table.startsWith("jobs") ? state.rowsAtZero : [], count: table.startsWith("jobs") ? state.rowsAtZero.length : 0, error: null }).then(res);
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: null, error: null });
        if (prop === "range") return (a: number) => (a === 0 ? b : { then: (res: any) => Promise.resolve({ data: [], count: 0, error: null }).then(res) });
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
const row = (id: string) => ({
  id, title: "Engineer", company: "Verified Employer", location: "", posted_at: "2026-12-16T10:00:00+00:00",
  created_at: "2026-12-16T10:00:00+00:00", first_seen_at: "2026-12-16T10:00:00+00:00", is_active: true, status: "active",
  source: "greenhouse", source_type: "ats", country_code: "IN", category: "engineering", job_type: "full-time",
  remote: false, verified: true, description: "", comp_masked: true,
});
const url = (page: number) => new Request(`http://localhost/api/jobs/search?page=${page}&pageSize=25&location=Kohima`);

beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
  });
  GET = (await import("@/app/api/jobs/search/route")).GET;
}, 30000);

beforeEach(() => { state.rowsAtZero = Array.from({ length: 25 }, (_, i) => row(`k${i}`)); });

describe("a page-number walk with a location filter never repeats a page", () => {
  it("page two does not serve page one's rows again", async () => {
    const first = await (await GET(url(1))).json();
    const second = await (await GET(url(2))).json();
    const firstIds = new Set((first.jobs || []).map((j: any) => j.id));
    const repeats = (second.jobs || []).filter((j: any) => firstIds.has(j.id));
    expect(repeats).toHaveLength(0);
    // With no position to build from, the honest answer is the end of the walk, not page one again.
    expect(second.jobs).toHaveLength(0);
    expect(second.hasNextPage).toBe(false);
  });
});
