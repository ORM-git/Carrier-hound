// A bare `page=` is an OFFSET read, and at depth that read does not finish: on build 37ac41ba1, page 1500 served in
// db 318ms while page 2500 and page 25000 answered 503 with zero rows, `db;dur=0` and `app;dur=4300` - the window
// closing on a read that had been cancelled. The reader waited 4.3s and got nothing, with no way forward.
//
// So a page number past the bound is refused instead of served, and the refusal is machine-readable rather than a 503 or
// a 200 with an empty list (an empty list reads as "no more jobs", which is the lie this whole guard exists to avoid).
// Nothing a reader reaches is capped: the UI walks with `nextCursor`, and a cursor request is served at any depth.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { encodeCursor } from "@/lib/pagination/cursor";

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
    auth: { getUser: async () => ({ data: { user: null }, error: { message: "invalid" } }) },
    from,
    rpc: async () => ({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }),
  };
  return { createClient: () => client };
});

let GET: (r: Request) => Promise<Response>;

const row = (id: string, postedAt: string) => ({
  id, title: "Mechanical Engineer", company: "Verified Employer", location: "Nashik, Maharashtra, India",
  posted_at: postedAt, created_at: postedAt, first_seen_at: postedAt, is_active: true, status: "active",
  source: "greenhouse", source_type: "ats", country_code: "IN", category: "engineering",
  job_type: "full-time", remote: false, verified: true, description: "",
});

const BASE = "http://localhost/api/jobs/search?pageSize=25";

beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    NEXT_PUBLIC_BILLING_ENABLED: "true",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
  GET = (await import("@/app/api/jobs/search/route")).GET;
}, 30000);

afterAll(() => {
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
});

beforeEach(() => {
  state.delayMs = 10;
  state.rows = Array.from({ length: 60 }, (_, i) => row(`r${i}`, `2026-12-16T10:${String(i).padStart(2, "0")}:00+00:00`));
});

describe("a bare page number is bounded, and the refusal is usable", () => {
  it("page 100 still serves", async () => {
    const res = await GET(new Request(BASE + "&page=100"));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(Array.isArray(body.jobs)).toBe(true);
    expect(body.jobs.length).toBeGreaterThan(0);
  }, 20000);

  it("page 101 refuses with a reason, the bound, and a way forward - never a 503, never a silent empty list", async () => {
    const res = await GET(new Request(BASE + "&page=101"));
    const body = await res.json();
    expect(res.status).toBe(400);
    expect(body.reason).toBe("offset-page-out-of-range");
    expect(body.maxPage).toBe(100);
    expect(body.page).toBe(101);
    expect(String(body.error)).toContain("nextCursor");
    expect(String(body.howToContinue)).toContain("nextCursor");
    // The absence is the point: nothing here may claim the list has ended, because it has not been read.
    expect(body.hasNextPage).toBeUndefined();
    expect(body.hasMore).toBeUndefined();
    // The whole body, field for field: how an unreadable cursor is read (row 420) must not change this refusal.
    expect(body).toEqual({
      error: "page is limited to 100; continue with nextCursor instead of a page number",
      code: "OFFSET_PAGE_OUT_OF_RANGE",
      reason: "offset-page-out-of-range",
      page: 101,
      maxPage: 100,
      howToContinue: "request page 1 and follow nextCursor for deeper pages",
      jobs: [],
      totalCount: null,
      nextCursor: null,
    });
  }, 20000);

  it("a cursor request is served at any depth, so the UI's own walk is untouched", async () => {
    const cursor = encodeCursor(state.rows[5].posted_at, state.rows[5].id, { verified: true });
    const res = await GET(new Request(BASE + "&page=5000&cursor=" + encodeURIComponent(cursor)));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(Array.isArray(body.jobs)).toBe(true);
  }, 20000);

  it("page 1 still answers with a cursor to follow, which is the path the bound leaves open", async () => {
    const res = await GET(new Request(BASE + "&page=1"));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.jobs.length).toBeGreaterThan(0);
    expect(typeof body.nextCursor).toBe("string");
  }, 20000);
});
