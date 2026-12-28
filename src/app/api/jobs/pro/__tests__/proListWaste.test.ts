import { beforeEach, describe, expect, it, vi } from "vitest";

const { getUserMock, fromMock, entitlementMock, banMock, tableReads, createClientMock } = vi.hoisted(() => ({
  getUserMock: vi.fn(),
  fromMock: vi.fn(),
  entitlementMock: vi.fn(),
  banMock: vi.fn(),
  tableReads: [] as string[],
  createClientMock: vi.fn(),
}));

const JOB = {
  id: "job-1",
  company_id: "company-1",
  title: "Backend Engineer",
  company: "Acme",
  location: "Remote",
  salary_text: null,
  salary_min: null,
  salary_max: null,
  currency: "USD",
  salary_period: null,
  description: "Build things",
  skills: ["TypeScript"],
  apply_url: "https://acme.test/apply",
  remote: true,
  remote_scope: null,
  remote_eligibility: null,
  job_type: "full_time",
  category: "engineering",
  country: "India",
  country_code: "IN",
  posted_at: "2026-12-01T00:00:00Z",
  first_seen_at: "2026-12-01T00:00:00Z",
  status: "active",
  is_active: true,
  role_category: "engineering",
  top_keywords: ["typescript"],
  is_remote: true,
  logo_url: "https://cdn.acme.test/logo.png",
  companies: { name: "Acme", logo_url: "https://cdn.acme.test/logo.png", category: "tech", canonical_domain: "acme.test", domain: "acme.test" },
};

function rowsFor(table: string): any[] {
  if (table === "user_preferences") return [{ salary_currency: "INR", roles: [], locations: [], employment_types: [], categories: [], experience_level: "mid" }];
  if (table === "jobs") return [JOB];
  return [];
}

/** Chainable stub: every builder method returns the same object, and awaiting it resolves the table's rows. */
function tableBuilder(table: string) {
  const rows = rowsFor(table);
  const builder: any = {
    select: () => builder,
    eq: () => builder,
    neq: () => builder,
    in: () => builder,
    or: () => builder,
    order: () => builder,
    limit: () => builder,
    maybeSingle: () => Promise.resolve({ data: rows[0] ?? null, error: null }),
    single: () => Promise.resolve({ data: rows[0] ?? null, error: null }),
    then: (onFulfilled: any, onRejected: any) => Promise.resolve({ data: rows, error: null }).then(onFulfilled, onRejected),
  };
  return builder;
}

vi.mock("@supabase/supabase-js", () => ({
  createClient: (...args: any[]) => {
    createClientMock(...args);
    return { auth: { getUser: getUserMock }, from: fromMock };
  },
}));
// The route reads the OrNull form since 28 Dec 2026 (a failed read is not a Free verdict), so the same mock answers
// both names: these cells are about the gate, not about which reader the route uses.
vi.mock("@/lib/billing/serverEntitlement", () => ({ getServerEntitlement: entitlementMock, getServerEntitlementOrNull: entitlementMock }));
vi.mock("@/lib/admin/auth", () => ({ verifyUserNotBanned: banMock }));

import { POST } from "../route";

const PROFILE_TABLES = [
  "company_profile_facts",
  "company_profile_leadership",
  "company_profile_news",
  "company_profile_refresh_state",
];

function proPost(body: Record<string, unknown>) {
  return POST(
    new Request("https://careermonke.test/api/jobs/pro", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer test-session" },
      body: JSON.stringify(body),
    }),
  );
}

describe("POST /api/jobs/pro does no work the list does not read", () => {
  beforeEach(() => {
    process.env.SUPABASE_SERVICE_ROLE_KEY = "test-only-service-key";
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://unit-test.supabase.co";
    tableReads.length = 0;
    getUserMock.mockReset(); fromMock.mockReset(); entitlementMock.mockReset(); banMock.mockReset(); createClientMock.mockReset();
    getUserMock.mockResolvedValue({ data: { user: { id: "pro-user", user_metadata: {} } }, error: null });
    banMock.mockResolvedValue({ isBlocked: false });
    entitlementMock.mockResolvedValue({ isPro: true, status: "active" });
    fromMock.mockImplementation((table: string) => {
      tableReads.push(table);
      return tableBuilder(table);
    });
  });

  it("a lean batch never reads the four company_profile tables", async () => {
    const response = await proPost({ ids: ["job-1"], lean: true });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.jobs).toHaveLength(1);
    // No list card reads companyProfile: the detail view fetches the company block for the job it opens.
    expect(body.jobs[0].companyProfile).toBeNull();
    for (const table of PROFILE_TABLES) expect(tableReads).not.toContain(table);
  });

  it("the full record still carries the company profile", async () => {
    const response = await proPost({ ids: ["job-1"] });
    expect(response.status).toBe(200);
    for (const table of PROFILE_TABLES) expect(tableReads).toContain(table);
  });

  it("reads user_preferences once per request, for both the answers and the currency", async () => {
    const response = await proPost({ ids: ["job-1"], lean: true });
    expect(response.status).toBe(200);
    expect(tableReads.filter((t) => t === "user_preferences")).toHaveLength(1);
  });
});
