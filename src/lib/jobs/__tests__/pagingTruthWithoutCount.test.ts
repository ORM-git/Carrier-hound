// QA, 11 Dec: with the exact count removed from the client pool, `count` is null, and null used to read as
// "no more pages" - `(page * pageSize) < (count ?? 0)` is false - so every page after the first reported
// hasNextPage false and the page printed "You've reached the end of this list" over a feed it had not
// finished. A feed that cannot prove it is finished must not say it is finished.
import { describe, expect, it, vi } from "vitest";

type Row = Record<string, any>;

const rows = (n: number): Row[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `job-${i}`,
    title: "Senior Software Engineer",
    company: "Fixture Co",
    location: "Remote",
    remote: true,
    remote_scope: "worldwide",
    remote_eligibility: "worldwide",
    job_type: "full-time",
    country: "India",
    country_code: "IN",
    category: "software",
    posted_at: "2026-12-10T00:00:00Z",
    created_at: "2026-12-10T00:00:00Z",
    first_seen_at: "2026-12-10T00:00:00Z",
    is_active: true,
    status: "active",
    source_type: null,
    salary_min: null,
    salary_max: null,
  }));

/** Records what the code asks of the database and answers with a page of rows and NO count. */
function fakeSupabase(data: Row[]) {
  const selects: any[][] = [];
  const builder: any = {
    from: () => builder,
    select: (...args: any[]) => {
      selects.push(args);
      return builder;
    },
    eq: () => builder,
    in: () => builder,
    is: () => builder,
    not: () => builder,
    ilike: () => builder,
    or: () => builder,
    order: () => builder,
    range: () => builder,
    limit: () => builder,
    // No count comes back: this is the shape the pool read now has.
    then: (resolve: any, reject: any) => Promise.resolve({ data, error: null, count: null }).then(resolve, reject),
  };
  const client = {
    from: () => builder,
    auth: { getSession: async () => ({ data: { session: null } }) },
  };
  return { client, selects };
}

let selects: any[][] = [];
let pageRows: Row[] = [];

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => {
    const fake = fakeSupabase(pageRows);
    selects = fake.selects;
    return fake.client;
  },
}));

const preferences = {
  roles: ["software engineer"],
  experienceLevel: "senior",
  countryCode: "IN",
  country: "India",
  employmentTypes: ["full-time"],
} as any;

const run = async (n: number, pageSize: number) => {
  pageRows = rows(n);
  const { getLiveJobs } = await import("@/lib/jobs/service");
  return getLiveJobs({ sortBy: "match", preferences, pageSize } as any);
};

describe("a feed with no count tells the truth about whether it is finished", () => {
  it("a short first page with an unknown count is not the end and reports no more", async () => {
    const res = await run(7, 25);
    expect(res.totalCount).toBeNull(); // unknown, not 0
    expect(res.hasNextPage).toBe(false);
  });

  it("a full page with an unknown count reports more available", async () => {
    const res = await run(25, 25);
    expect(res.totalCount).toBeNull();
    expect(res.hasNextPage).toBe(true);
  });

  it("the pool read asks for no exact count", async () => {
    await run(7, 25);
    const withCount = selects.filter((args) => args[1] && (args[1] as any).count);
    expect(withCount).toEqual([]);
  });
});
