import { afterEach, describe, expect, it, vi } from "vitest";
import { getLiveJobs } from "@/lib/jobs/service";

/**
 * A 5xx on the search is answered from the public-preview list. That is a defensible answer - an error page is worse -
 * but it is not the list the reader asked for, and serving it silently is the same lie as a failed load painted as an
 * empty market. The fallback stays; what changes is that it is marked, so the page shows the notice above the rows.
 *
 * The marking must be exactly that narrow: the ordinary preview path (a guest with no server to ask) is the answer,
 * not a fallback, and must not be marked.
 */
const previewRow = {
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
        if (prop === "then") {
          return (resolve: any) => Promise.resolve({ data: [previewRow], error: null, count: 1 }).then(resolve);
        }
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

afterEach(() => { vi.unstubAllGlobals(); });

describe("a search answered from the preview list", () => {
  it("is marked as the fallback it is, and still carries its rows", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "boom" }), { status: 500 })));

    const res = await getLiveJobs({ baseUrl: "http://t", sortBy: "newest" });

    // The rows are still served: this change is about visibility, not about removing the fallback.
    expect(res.jobs.length).toBe(1);
    expect(res.widerSet).toBe(true);
    expect(res.degradedReason).toBe("preview-fallback");
    // Marked as a fallback answer the way the other fallbacks are (so the page renders these rows rather than
    // re-filtering them), and not an error: the reader gets the list with a notice, not a card where the list is.
    expect(res.isDegraded).toBe(true);
    expect(res.error).toBeUndefined();
  });

  it("the ordinary preview path is the answer, not a fallback, and is not marked", async () => {
    // No baseUrl and no window: there is no server to ask, so the preview list is what this reader gets by design.
    const res = await getLiveJobs({ sortBy: "newest" });

    expect(res.jobs.length).toBe(1);
    expect(res.widerSet).toBeUndefined();
    expect(res.degradedReason ?? null).toBeNull();
    expect(res.isDegraded).toBeFalsy();
  });
});
