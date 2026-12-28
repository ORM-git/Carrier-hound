// Live on the release preview, 22 Dec 2026 (build 7b0e87073162): `/api/jobs/search?q=Embedded` still answered
// "ECT2_Embedded-IoT-TestEngineer_Kadi" and "IN_RBIC_BPS Co-ordinator and Industrial Engineer_VDS_IN" - the scraped
// requisition strings - while the recommended feed had already been cleaned. The search route builds its own rows,
// so the feed's fix never reached the shape a guest and a Free reader see. These cells pin the wire formatter on this
// route, not the helper: the helper was green while this route was not.
import { describe, it, expect, vi, beforeAll } from "vitest";

const SLUG = "ECT2_Embedded-IoT-TestEngineer_Kadi";
const SLUG_CLEANED = "Embedded IoT Test Engineer Kadi";
const PLAIN = "Senior Backend Engineer";

const row = (over: Record<string, unknown> = {}) => ({
  id: "00000000-0000-4000-8000-000000000001",
  title: SLUG,
  company: "Bosch",
  company_id: null,
  location: "Kadi, India",
  country_code: "IN",
  country: "IN",
  remote: false,
  remote_scope: "onsite",
  job_type: "full-time",
  posted_at: new Date().toISOString(),
  created_at: new Date().toISOString(),
  status: "active",
  is_active: true,
  source_type: "direct",
  source: "direct",
  category: "engineering",
  apply_url: "https://employer.example/jobs/1",
  salary_min: null,
  salary_max: null,
  currency: null,
  salary_period: null,
  salary_text: null,
  description: "Build things.",
  skills: [],
  ...over,
});

const rows = vi.hoisted(() => ({ data: [] as any[] }));
vi.mock("@supabase/supabase-js", () => {
  function from(_table: string) {
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any, rej: any) => Promise.resolve({ data: rows.data, count: rows.data.length, error: null }).then(res, rej);
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: rows.data[0] ?? null, error: null });
        return () => b;
      },
    });
    return b;
  }
  const client = {
    auth: {
      getUser: async () => ({ data: { user: null }, error: null }),
      getSession: async () => ({ data: { session: null }, error: null }),
    },
    from,
    rpc: async () => ({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }),
  };
  return { createClient: () => client };
});

vi.mock("@/lib/billing/serverEntitlement", () => ({ getServerEntitlement: async () => ({ isPro: false }), getServerEntitlementOrNull: async () => ({ isPro: false }) }));
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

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

async function titlesFor(rowsIn: any[]): Promise<string[]> {
  rows.data = rowsIn;
  const res = await search(new Request("https://x.test/api/jobs/search?pageSize=5&q=Embedded"));
  expect(res.status).toBe(200);
  const body = await res.json();
  return (body.jobs || []).map((j: any) => j.title);
}

describe("the search shape shows the role, not the requisition string", () => {
  it("cleans a scraped title on the row the reader is served", async () => {
    const titles = await titlesFor([row()]);
    expect(titles).toContain(SLUG_CLEANED);
    expect(titles).not.toContain(SLUG);
  });

  // The single-id read is a DIFFERENT row builder on the same route (search/route.ts:609), and it is the one the page
  // swaps the tapped feed card with (service.ts:2713 -> page.tsx:3892-3901). It had no cleaner, so the title visibly
  // changed from clean to raw as the detail loaded; the owner's screenshot of "Head of Global Marketing_MPIN" is that
  // swap. The list cell above was green while this path was not, which is why this is its own cell.
  it("cleans the scraped title on the single-id read, the one the tapped card is replaced with", async () => {
    rows.data = [row()];
    const res = await search(new Request(`https://x.test/api/jobs/search?id=${row().id}`));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect((body.jobs || []).map((j: any) => j.title)).toEqual([SLUG_CLEANED]);
  });

  it("leaves a title that was never a slug alone", async () => {
    const titles = await titlesFor([row({ id: "00000000-0000-4000-8000-000000000002", title: PLAIN })]);
    expect(titles).toContain(PLAIN);
  });
});
