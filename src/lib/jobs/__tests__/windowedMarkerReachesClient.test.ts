import { afterEach, describe, expect, it, vi } from "vitest";
import { getLiveJobs } from "@/lib/jobs/service";

/**
 * Both routes already report a narrowed page - `windowed` + `windowDays` in the body, `x-cm-windowed` in the headers
 * (search/route.ts:1923/1938, recommended/route.ts:3194/3200, one vocabulary for both since #1571/#1573) - and the
 * client dropped it, so a page shortened by a statement-timeout window was rendered as if the list simply ended there.
 * The marker has to survive the parse: that is what the notice line above the list reads.
 */
const row = {
  id: "11111111-1111-4111-8111-111111111111",
  title: "Backend Engineer",
  company: "Zqxv Holdings",
  company_id: "co-1",
  location: "Remote (Worldwide)",
  remote: true,
  remote_scope: "worldwide",
  job_type: "full-time",
  category: "engineering",
  country_code: "US",
  verified: true,
  source_type: "greenhouse",
  status: "active",
  is_active: true,
  posted_at: new Date(Date.now() - 3600e3).toISOString(),
  created_at: new Date(Date.now() - 3600e3).toISOString(),
  first_seen_at: new Date(Date.now() - 3600e3).toISOString(),
  companies: { name: "Zqxv Holdings", logo_url: null, domain: null, canonical_domain: null, category: null },
};

vi.mock("@/lib/supabase/client", () => {
  const builder: any = new Proxy(
    {},
    {
      get(_t, prop) {
        if (prop === "then") return (resolve: any) => Promise.resolve({ data: [row], error: null, count: 1 }).then(resolve);
        return () => builder;
      },
    }
  );
  return {
    createClient: () => ({
      from: () => builder,
      auth: { getSession: async () => ({ data: { session: null } }) },
      rpc: async () => ({ data: null, error: null }),
    }),
  };
});

const body = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({ jobs: [row], totalCount: null, hasNextPage: true, nextCursor: "c1", ...extra });

afterEach(() => { vi.unstubAllGlobals(); });

describe("a page the server narrowed to a posted_at window", () => {
  it("carries the window through the search parse", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(body({ windowed: true, windowDays: 30 }), { status: 200 })));

    const res = await getLiveJobs({ baseUrl: "http://t", sortBy: "newest" });

    expect(res.windowedDays).toBe(30);
    // The rows are still the answer: the window narrows the list, it does not degrade the request into an error.
    expect(res.jobs.length).toBe(1);
    expect(res.error).toBeUndefined();
  });

  it("reads the header when only the header carries it", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(body(), { status: 200, headers: { "x-cm-windowed": "7" } })));

    const res = await getLiveJobs({ baseUrl: "http://t", sortBy: "newest" });

    expect(res.windowedDays).toBe(7);
  });

  it("reads the window from a response object that has no headers at all, instead of throwing on it", async () => {
    // The CI script suites drive getLiveJobs with a scripted double that carries status, ok and json and nothing else.
    // An unguarded res.headers.get threw there, the throw landed in the retry/failure handling, and a 503 that had been
    // retried successfully came back marked degraded (#2601, scripts/test-jobs-detail-polish.ts case 1). A real fetch
    // Response always has headers, so the guard is about not reading a member we do not know exists.
    const headerless = { status: 200, ok: true, json: async () => JSON.parse(body()) } as unknown as Response;
    vi.stubGlobal("fetch", vi.fn(async () => headerless));

    const res = await getLiveJobs({ baseUrl: "http://t", sortBy: "newest" });

    expect(res.windowedDays).toBeUndefined();
    expect(res.jobs.length).toBe(1);
    expect(res.isDegraded).toBe(false);
    expect(res.error).toBeUndefined();
  });

  it("reports no window on a page that was never narrowed", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(body(), { status: 200 })));

    const res = await getLiveJobs({ baseUrl: "http://t", sortBy: "newest" });

    expect(res.windowedDays).toBeUndefined();
    expect(res.jobs.length).toBe(1);
  });
});
