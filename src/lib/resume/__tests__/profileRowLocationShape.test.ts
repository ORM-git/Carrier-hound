// @vitest-environment jsdom
// Row 34, live 20 Dec: the verification lane read /profile in a fresh session on an account created that morning and
// the location field showed "Python, SQL" - a skills line stored as the reader's place. /profile and the resume
// review panel read the row through getCandidateProfile, which maps `data.location` straight into the profile and
// never passed it through the place check the parse uses. These cells pin that door.
import { beforeEach, describe, expect, it, vi } from "vitest";

const ROW = vi.hoisted(() => ({ value: null as any }));

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: {
      getSession: async () => ({ data: { session: { user: { id: "u-1", email: "r@example.invalid" } } } }),
      getUser: async () => ({ data: { user: { id: "u-1", email: "r@example.invalid" } } }),
    },
    from: () => ({
      select: () => ({
        eq: () => ({ maybeSingle: async () => ({ data: ROW.value, error: null }) }),
      }),
    }),
  }),
}));

import { getCandidateProfile } from "@/lib/resume/storage";

function rowWith(location: string | null) {
  return {
    user_id: "u-1",
    name: "RAVI KUMAR",
    email: "r@example.invalid",
    phone: "",
    location,
    headline: "",
    summary: "",
    skills: ["Python"],
    experience_json: [],
    education_json: [],
    confirmed_at: "2026-12-20T07:35:00Z",
  };
}

describe("the profile page does not show a stored non-place", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it("drops a stored skills line", async () => {
    ROW.value = rowWith("Python, SQL");
    const profile = await getCandidateProfile("u-profile-a");
    expect(profile?.location).toBe("");
  });

  it("keeps a stored real city", async () => {
    ROW.value = rowWith("Bengaluru, Karnataka, India");
    const profile = await getCandidateProfile("u-profile-b");
    expect(profile?.location).toBe("Bengaluru, Karnataka, India");
  });

  it("keeps a stored country", async () => {
    ROW.value = rowWith("India");
    const profile = await getCandidateProfile("u-profile-c");
    expect(profile?.location).toBe("India");
  });
});
