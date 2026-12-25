// Owner, 11 Dec: "hata do if count query kuch kaam nahi he." The exact count on a filtered browse is the half that
// takes the page down: pgrst_source_count over a 594k-row index-only scan, 30s while an autovacuum dirties the
// visibility map, and the rows never arrive. This pins both halves of the decision - the filtered browse stops
// asking for a total, and a feed that has no total only claims the end of the list when a short page proves it.
import { describe, expect, it, vi } from "vitest";

type Call = { m: string; a: any[] };

const calls: Call[] = [];
let rows: any[] = [];
let count: number | null = null;

const row = (i: number) => ({
  id: `row-${i}`, title: `Product Manager ${i}`, company: "Fixture", location: "Remote", remote: true,
  remote_scope: "worldwide", remote_eligibility: "worldwide", job_type: "full-time",
  country: "India", country_code: "IN", category: "product",
  posted_at: "2026-12-10T00:00:00Z", created_at: "2026-12-10T00:00:00Z", first_seen_at: "2026-12-10T00:00:00Z",
  is_active: true, status: "active", source_type: null, salary_min: null, salary_max: null,
});

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => {
    const b: any = {};
    for (const m of ["select", "eq", "in", "is", "not", "ilike", "or", "order", "range", "limit"]) {
      b[m] = (...a: any[]) => { calls.push({ m, a }); return b; };
    }
    b.then = (res: any, rej: any) => Promise.resolve({ data: rows, error: null, count }).then(res, rej);
    return { from: () => b, auth: { getSession: async () => ({ data: { session: null } }) } };
  },
}));

const profile = {
  roles: ["product manager"], experienceLevel: "senior", employmentTypes: ["full-time"],
  categories: ["product"], countryCode: "IN", country: "India",
} as any;

const selects = () => calls.filter((c) => c.m === "select");
const askedForExactCount = () => selects().some((c) => (c.a[1] as any)?.count === "exact");

const run = async (options: Record<string, unknown>) => {
  calls.length = 0;
  const { getLiveJobs } = await import("@/lib/jobs/service");
  return getLiveJobs({ sortBy: "newest", pageSize: 25, preferences: profile, ...options } as any);
};

describe("the count on a browse", () => {
  it("is not requested on a filtered browse", async () => {
    rows = [row(1)];
    count = null;
    await run({ category: "product" });
    expect(selects().length).toBeGreaterThan(0);
    expect(askedForExactCount(), "a filtered browse must not ask for an exact total").toBe(false);
  });

  it("is not requested when a filter other than the category is set", async () => {
    rows = [row(1)];
    count = null;
    await run({ location: "Bengaluru" });
    expect(askedForExactCount(), "a filtered browse must not ask for an exact total").toBe(false);
  });

  // The 11 Dec decision stopped asking on a FILTERED browse and kept the count on the plain feed and the guest path
  // "because their total is what the page prints". Nothing prints it (25 Dec 2026, owner via main): the only reader
  // that ever saw a total is the first-jobs welcome line, and it already falls back when the total is unknown. So the
  // count is gone from every path, and these two cells now pin that instead of the exception they used to pin.
  it("is not requested on the plain newest-first feed either", async () => {
    rows = [row(1)];
    count = 1;
    const result = await run({});
    expect(askedForExactCount(), "no path on this read asks for an exact total").toBe(false);
    expect(result.totalCount).toBeNull();
  });

  it("is not requested for a reader without a profile (the guest path)", async () => {
    rows = [row(1)];
    count = 1;
    const result = await getLiveJobsGuest();
    expect(askedForExactCount(), "the guest path does not ask for a total either").toBe(false);
    expect(result.totalCount).toBeNull();
  });
});

async function getLiveJobsGuest() {
  calls.length = 0;
  const { getLiveJobs } = await import("@/lib/jobs/service");
  return getLiveJobs({ sortBy: "newest", pageSize: 25, category: "product" } as any);
}

describe("a feed with no total", () => {
  it("claims the end of the list only when the probe row proves it", async () => {
    // A full page with one row behind it: there is more to ask for. The probe row is what proves it - a full page on
    // its own does not, which is the cell below.
    rows = Array.from({ length: 26 }, (_, i) => row(i + 1));
    count = null;
    const full = await run({ category: "product" });
    expect(full.totalCount).toBeNull();
    expect(full.hasNextPage).toBe(true);

    // A short page with no count: the probe row says there is nothing after it.
    rows = [row(1), row(2)];
    count = null;
    const short = await run({ category: "product" });
    expect(short.totalCount).toBeNull();
    expect(short.hasNextPage).toBe(false);
  });
});
