// @vitest-environment jsdom
// Row 34, 20 Dec: the profile row is written from a client-held profile object, and that write took the location
// as given. A resume with no place in it ended up stored as "Python, SQL" - the skills line - which the profile page
// then showed and the ranker scored. This pins the write door: only a value that names a place is stored.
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

import { saveCandidateProfileToSupabase } from "@/lib/resume/storage";

function profile(location: string) {
  return {
    name: "RAVI KUMAR",
    email: "r@example.invalid",
    phone: "+91 98765 43210",
    location,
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

describe("the profile write stores a place, never a skills line", () => {
  beforeEach(() => {
    CAPTURED.payloads.length = 0;
    // What the browser sends: every save goes to the route.
    vi.stubGlobal("fetch", async (_url: string, init: any) => {
      CAPTURED.payloads.push(JSON.parse(init.body).profile);
      return new Response("{}", { status: 200 });
    });
  });

  it("does not store a skills line as the location", async () => {
    await saveCandidateProfileToSupabase(profile("Python, SQL"));
    expect(CAPTURED.payloads.length).toBeGreaterThan(0);
    expect(CAPTURED.payloads[0].location).toBeUndefined();
  });

  it("stores a real city", async () => {
    await saveCandidateProfileToSupabase(profile("Bengaluru, Karnataka, India"));
    expect(CAPTURED.payloads[0].location).toBe("Bengaluru, Karnataka, India");
  });

  it("stores a country", async () => {
    await saveCandidateProfileToSupabase(profile("India"));
    expect(CAPTURED.payloads[0].location).toBe("India");
  });
});
