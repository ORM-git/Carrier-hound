/**
 * Row 391: the company's "Other open jobs" list printed the scraper's requisition string ("IN_RBIC_BPS Co-ordinator
 * and Industrial Engineer_VDS_IN") while the same posting's card in the feed printed the cleaned title, so one job had
 * two titles depending on where the reader looked.
 *
 * The feed, the recommended route and top10 all clean at the payload boundary (cleanJobTitle in jobTitle.ts); this
 * list was the one surface that mapped `job.title` straight through. The cell asserts the two surfaces agree on the
 * SAME posting, by holding this route's answer to the same function the search path applies - not that the string is
 * merely cleaner.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { getUserMock, fromMock, entitlementMock, banMock } = vi.hoisted(() => ({
  getUserMock: vi.fn(), fromMock: vi.fn(), entitlementMock: vi.fn(), banMock: vi.fn(),
}));

const RAW = "IN_RBIC_BPS Co-ordinator and Industrial Engineer_VDS_IN";

const CURRENT = {
  id: "job-1", company_id: "company-1", title: "Backend Engineer", company: "Acme", location: "Remote",
  description: "Build things", skills: ["TypeScript"], apply_url: "https://acme.test/apply", remote: true,
  job_type: "full_time", category: "engineering", country: "India", country_code: "IN",
  posted_at: "2026-12-01T00:00:00Z", first_seen_at: "2026-12-01T00:00:00Z", status: "active", is_active: true,
  companies: { name: "Acme", logo_url: "https://cdn.acme.test/logo.png", category: "tech" },
};
const SIBLING = { ...CURRENT, id: "job-2", title: RAW };

/** Chainable stub. It answers the same-company read separately, because that read is the one under test. */
function tableBuilder(table: string) {
  let sameCompanyRead = false;
  const builder: any = {
    select: () => builder,
    eq: () => builder,
    or: () => builder,
    order: () => builder,
    limit: () => builder,
    in: () => builder,
    neq: () => { sameCompanyRead = true; return builder; },
    maybeSingle: () => Promise.resolve({ data: table === "jobs" ? CURRENT : null, error: null }),
    single: () => Promise.resolve({ data: table === "jobs" ? CURRENT : null, error: null }),
    then: (ok: any, no: any) => {
      const rows = table === "jobs" ? (sameCompanyRead ? [SIBLING] : [CURRENT]) : table === "user_preferences" ? [] : [];
      return Promise.resolve({ data: rows, error: null }).then(ok, no);
    },
  };
  return builder;
}

vi.mock("@supabase/supabase-js", () => ({ createClient: () => ({ auth: { getUser: getUserMock }, from: fromMock }) }));
vi.mock("@/lib/billing/serverEntitlement", () => ({ getServerEntitlement: entitlementMock }));
vi.mock("@/lib/admin/auth", () => ({ verifyUserNotBanned: banMock }));

import { GET } from "../route";
import { cleanJobTitle } from "@/lib/jobs/jobTitle";

beforeEach(() => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-only-service-key";
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://unit-test.supabase.co";
  getUserMock.mockReset(); fromMock.mockReset(); entitlementMock.mockReset(); banMock.mockReset();
  getUserMock.mockResolvedValue({ data: { user: { id: "pro-user", user_metadata: {} } }, error: null });
  banMock.mockResolvedValue({ isBlocked: false });
  entitlementMock.mockResolvedValue({ isPro: true, status: "active" });
  fromMock.mockImplementation(() => tableBuilder("jobs"));
});

describe("the company's other open jobs list", () => {
  it("shows the same title the feed shows for the same posting", async () => {
    const response = await GET(new Request("https://careermonke.test/api/jobs/pro?id=job-1", {
      headers: { authorization: "Bearer test-session" },
    }));
    expect(response.status).toBe(200);
    const body = await response.json();
    const list = body.job?.companyProfile?.jobs?.jobs ?? [];
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe("job-2");
    // The same posting, named the way the search path names it.
    expect(list[0].title).toBe(cleanJobTitle(RAW));
    expect(list[0].title).not.toContain("_");
    expect(list[0].title).not.toContain("RBIC");
  });
});
