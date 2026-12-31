// @vitest-environment jsdom
// Divergence cell (main, 20 Dec): education_json reaches candidate_profiles by more than one path. The client save and
// the /api/resume/profile route stored what they were given; the onboarding parse runs the same entries through its
// cleaning (placeholder degrees dropped, the year reduced to four digits, the list capped). The fixture carries exactly
// those shapes, so the cell shows whether the writers agree with each other and with the parse's rule.
import { beforeEach, describe, expect, it, vi } from "vitest";

const CAPTURED = vi.hoisted(() => ({ payloads: [] as any[] }));

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: {
      getSession: async () => ({ data: { session: { access_token: "tok", user: { id: "u-1", email: "r@example.invalid" } } } }),
      getUser: async () => ({ data: { user: { id: "u-1", email: "r@example.invalid" } } }),
    },
  }),
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    auth: { getUser: async () => ({ data: { user: { id: "u-1", email: "r@example.invalid" } }, error: null }) },
  }),
}));

vi.mock("@/lib/resume/serverProfileWrite", () => ({
  upsertCandidateProfileRow: async (_client: any, _userId: string, row: any) => {
    CAPTURED.payloads.push({ path: "route", payload: row });
    return { error: null };
  },
}));

vi.mock("@/lib/auth/paidOnboardingGate", () => ({ evaluatePaidGate: async () => "paid" }));

import { saveCandidateProfileToSupabase } from "@/lib/resume/storage";
import { educationForStorage } from "@/lib/onboarding/resumeProfile";

// A placeholder degree, a year written as free text, and an entry with no real degree at all.
const EDUCATION = [
  { degree: "B.Tech", institution: "N/A", year: "Graduated 2021" },
  { degree: "Not specified", institution: "Acme Institute", year: "2020" },
];

function profile() {
  return {
    name: "RAVI KUMAR",
    email: "r@example.invalid",
    phone: "",
    location: "",
    headline: "",
    summary: "",
    skills: ["Python"],
    experience: [],
    education: EDUCATION,
    certifications: [],
    rawText: "RAVI KUMAR\nEDUCATION\nB.Tech, Acme Institute, 2021",
    updatedAt: "2026-12-20T07:35:00Z",
    confirmedAt: "2026-12-20T07:35:00Z",
  } as any;
}

const normalise = (list: any[]) =>
  (list || []).map((e) => ({
    degree: String(e.degree || "").trim(),
    institution: String(e.institution || "").trim(),
    year: String(e.year || "").trim(),
  }));

describe("the paths that store education_json agree on the same entries", () => {
  beforeEach(() => {
    CAPTURED.payloads.length = 0;
    // What the browser sends: every save goes to the route.
    vi.stubGlobal("fetch", async (_url: string, init: any) => {
      CAPTURED.payloads.push({ path: "client", payload: JSON.parse(init.body).profile });
      return new Response("{}", { status: 200 });
    });
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-fake";
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://fake.supabase.co";
  });

  it("the client save stores the shape the onboarding parse would store", async () => {
    await saveCandidateProfileToSupabase(profile());
    const clientWrite = CAPTURED.payloads.find((p) => p.path === "client");
    expect(normalise(clientWrite?.payload.education_json)).toEqual(normalise(educationForStorage(EDUCATION)));
  });

  it("the server route stores the same shape", async () => {
    const { POST } = await import("@/app/api/resume/profile/route");
    const res = await POST(
      new Request("http://localhost:3000/api/resume/profile", {
        method: "POST",
        headers: { Authorization: "Bearer tok", "content-type": "application/json" },
        body: JSON.stringify({ profile: { education_json: EDUCATION, updated_at: "2026-12-20T07:35:00Z" } }),
      }) as any,
    );
    expect(res.status).toBeLessThan(400);
    const routeWrite = CAPTURED.payloads.find((p) => p.path === "route");
    expect(normalise(routeWrite?.payload.education_json)).toEqual(normalise(educationForStorage(EDUCATION)));
  });
});
