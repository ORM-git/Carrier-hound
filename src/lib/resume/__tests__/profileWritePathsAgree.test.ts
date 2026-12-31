// @vitest-environment jsdom
// Divergence cell 1 (main, 20 Dec): the same profile facts are written to candidate_profiles by more than one path.
// The fixture carries a value each path could treat differently - a location that is really a skills list - because
// the divergence that matters is what happens to a value one writer cleans and another treats as a string.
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

const FIXTURE_LOCATION = "Python, SQL";

function clientProfile() {
  return {
    name: "RAVI KUMAR",
    email: "r@example.invalid",
    phone: "+91 98765 43210",
    location: FIXTURE_LOCATION,
    headline: "",
    summary: "",
    skills: ["Python"],
    experience: [],
    education: [],
    certifications: [],
    rawText: "RAVI KUMAR ... TECHNICAL SKILLS Python, SQL",
    updatedAt: "2026-12-20T07:35:00Z",
    confirmedAt: "2026-12-20T07:35:00Z",
  } as any;
}

function locationWritten(payload: any): unknown {
  return payload && Object.prototype.hasOwnProperty.call(payload, "location") ? payload.location : "<absent>";
}

describe("the two writers of candidate_profiles agree on a value that is not a place", () => {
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

  it("the client save and the server route write the same location", async () => {
    await saveCandidateProfileToSupabase(clientProfile());
    const clientWrite = CAPTURED.payloads.find((p) => p.path === "client");

    const { POST } = await import("@/app/api/resume/profile/route");
    const res = await POST(
      new Request("http://localhost:3000/api/resume/profile", {
        method: "POST",
        headers: { Authorization: "Bearer tok", "content-type": "application/json" },
        body: JSON.stringify({ profile: { location: FIXTURE_LOCATION, headline: "", updated_at: "2026-12-20T07:35:00Z" } }),
      }) as any,
    );
    expect(res.status).toBeLessThan(400);
    const routeWrite = CAPTURED.payloads.find((p) => p.path === "route");

    // Both paths must refuse to store a value that is not a place, or both must store it: a reader must not get a
    // different stored location depending on which surface saved their profile.
    expect(locationWritten(routeWrite?.payload)).toEqual(locationWritten(clientWrite?.payload));
  });
});
