/**
 * A fallback page must not serve a page of cards with no text.
 *
 * Row 334 (25 Dec 2026): the deadline path selected `description` from the table and then built every row with
 * `description: ""`, so a reader whose ranked read missed its deadline got a full page of cards with nothing on them -
 * the state reported as the feed looking broken. The text sits in `job_descriptions` for three rows in four, which is
 * exactly what the ranked feed and search already read; this path read neither.
 *
 * The cells below pin the two halves that can regress separately: the fallback reads the stored text when the column
 * is empty, and it still prefers the column when the column has something to say.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const DESCRIPTIONS: Record<string, string> = {
  "job-1": "Stored in job_descriptions, not in the column.",
};

function jobRows(columnText: string | null) {
  return Array.from({ length: 3 }, (_, i) => ({
    id: `job-${i + 1}`,
    title: `Engineer ${i + 1}`,
    company: `Company ${i + 1}`,
    category: "engineering",
    remote: false,
    job_type: "full-time",
    location: "City, India",
    country_code: "IN",
    country: "IN",
    status: "active",
    is_active: true,
    posted_at: new Date().toISOString(),
    created_at: new Date().toISOString(),
    skills: [],
    description: columnText,
  }));
}

/** Answers job_descriptions from DESCRIPTIONS and every other table from the rows handed in. */
function fakeClient(rows: any[]) {
  const builderFor = (table: string): any => {
    const builder: any = {};
    const read = () =>
      Promise.resolve({
        data: table === "job_descriptions"
          ? rows.filter((r) => DESCRIPTIONS[r.id]).map((r) => ({ job_id: r.id, description_text: DESCRIPTIONS[r.id] }))
          : rows,
        count: rows.length,
        error: null,
      });
    for (const method of ["select", "eq", "in", "or", "order", "range", "limit", "is", "not", "gte", "lte", "ilike", "filter", "match", "returns", "abortSignal"]) {
      builder[method] = () => builder;
    }
    builder.maybeSingle = read;
    builder.single = read;
    builder.then = (onF: any, onR: any) => read().then(onF, onR);
    builder.catch = () => builder;
    return builder;
  };
  return {
    from: (table: string) => builderFor(table),
    rpc: () => builderFor("jobs"),
    auth: { getUser: () => Promise.resolve({ data: { user: { id: "u-1" } }, error: null }) },
  };
}

const ANSWERS = { roles: ["Engineer"], experienceLevel: "senior" };

describe("a fallback card carries the posting text", () => {
  async function run(columnText: string | null) {
    const rows = jobRows(columnText);
    (globalThis as any).__mockSupabaseClient = fakeClient(rows);
    const { cheapDegradedResponse } = await import("@/lib/jobs/deadlineFallback");
    const { recommendationTiming } = await import("@/lib/jobs/recommendationTiming");
    const req = new Request("http://localhost/api/jobs/recommended?page=1&pageSize=25", {
      headers: { Authorization: "Bearer test-token" },
    });
    const res = await cheapDegradedResponse(req, recommendationTiming(null), 900, 800, undefined, { isPro: false, userId: "u-1", answers: ANSWERS }, { server: [], stage: [], on: false }, Date.now() + 3000);
    const body = await res.json();
    return body.jobs || [];
  }

  beforeEach(() => {
    process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-key";
    process.env.LOCK_LOCATION_SALARY_ENABLED = "true";
  });

  afterEach(() => {
    delete (globalThis as any).__mockSupabaseClient;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.LOCK_LOCATION_SALARY_ENABLED;
  });

  it("reads the stored text when the column is empty", async () => {
    const jobs = await run(null);
    expect(jobs.length).toBeGreaterThan(0);
    expect(jobs[0].description).toBe("Stored in job_descriptions, not in the column.");
  });

  it("keeps the column's own text when the column has some", async () => {
    const jobs = await run("Written by a small board source.");
    expect(jobs[0].description).toBe("Written by a small board source.");
  });
});
