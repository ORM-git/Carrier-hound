/**
 * Row 215, third pair (20 Dec): the same candidate_profiles row is read by two hand-written mappings -
 * getCandidateProfile, which is what /profile and the resume panel show a person, and profileFromCandidateRow, which
 * is what the ranker scores. Nothing compared them.
 *
 * A probe found one disagreement that mattered: the ranker has always blanked a placeholder institution
 * ("University / College") and the reader showed it to the person as their school. The writers have blanked it since
 * educationForStorage landed, so the reader was the last path still saying it. These cells pin the agreement, and the
 * second one pins what the fix must not cost: an entry's id and any field of study the reader typed survive the read.
 */
import { describe, expect, it, vi } from "vitest";

const ROW = {
  name: "Ravi Kumar",
  email: "ravi@example.invalid",
  phone: "+91 98765 43210",
  headline: "Software Engineer",
  summary: "Summary text",
  skills: ["Python", "SQL"],
  location: "Bengaluru, Karnataka, India",
  experience_json: [{ id: "e1", company: "Acme", role: "Engineer", startDate: "2022-01", endDate: "", bullets: [] }],
  education_json: [
    { id: "d1", degree: "B.Tech", institution: "University / College", year: "2021", fieldOfStudy: "Computer Science" },
    { id: "d2", degree: "Needs confirmation", institution: "Somewhere", year: "2020" },
  ],
  certifications: [],
  raw_resume_text: "raw",
  confirmed_at: "2026-12-20T00:00:00Z",
  updated_at: "2026-12-20T00:00:00Z",
};

const state = vi.hoisted(() => ({ row: null as any }));

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: { getSession: async () => ({ data: { session: { user: { id: "u-1", email: "ravi@example.invalid" } } } }) },
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: state.row, error: null }) }) }),
    }),
  }),
}));

import { getCandidateProfile } from "@/lib/resume/storage";
import { profileFromCandidateRow } from "@/lib/onboarding/resumeProfile";

const core = (entries: any[]) => entries.map((e) => ({ degree: e.degree, institution: e.institution, year: e.year }));

describe("the two readers of one candidate_profiles row agree about education", () => {
  it("a placeholder institution is blanked for the reader, as the ranker and the writers already blank it", async () => {
    state.row = ROW;
    const profile = await getCandidateProfile("u-1");
    const ranking = profileFromCandidateRow(ROW);
    expect(profile?.education ?? []).not.toHaveLength(0);
    expect(core(profile!.education)).toEqual(core(ranking.education));
    // The specific value a person was being shown as their school.
    expect(profile!.education[0].institution).toBe("");
    expect(profile!.education[0].degree).toBe("B.Tech");
  });

  it("a placeholder degree is not an entry for either reader", async () => {
    state.row = ROW;
    const profile = await getCandidateProfile("u-1");
    expect(profile!.education.map((e) => e.degree)).toEqual(["B.Tech"]);
  });

  it("the read keeps the fields the rule does not own: the id and the field of study the reader typed", async () => {
    state.row = ROW;
    const profile = await getCandidateProfile("u-1");
    expect(profile!.education[0].id).toBe("d1");
    expect(profile!.education[0].fieldOfStudy).toBe("Computer Science");
  });

  it("location and skills are already the same on both paths", async () => {
    state.row = ROW;
    const profile = await getCandidateProfile("u-1");
    const ranking = profileFromCandidateRow(ROW);
    expect(profile!.location || null).toBe(ranking.location);
    expect(profile!.skills).toEqual(ranking.skills);
  });
});
