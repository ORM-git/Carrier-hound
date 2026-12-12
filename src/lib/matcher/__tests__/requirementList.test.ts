import { describe, expect, it } from "vitest";
import { requirementChecklist, REQUIREMENT_LIST_MAX } from "@/lib/matcher/requirementList";

const base = { requiredSkills: ["React", "TypeScript", "GraphQL"], matchedSkills: ["react", "typescript"], missingSkills: ["graphql"], hasConfirmedResume: true, isPro: true };

describe("requirement checklist (owner, 12 Dec)", () => {
  it("ticks what the resume meets and leaves the rest to check", () => {
    const r = requirementChecklist(base);
    expect(r.state).toBe("ready");
    expect(r.items).toEqual([{ label: "React", met: true }, { label: "TypeScript", met: true }, { label: "GraphQL", met: false }]);
    expect(r.line).toBe("2 of 3 listed requirements met");
  });

  it("never assumes an unclassified requirement is met", () => {
    const r = requirementChecklist({ ...base, matchedSkills: ["react"], missingSkills: [] });
    expect(r.items.find((i) => i.label === "TypeScript")!.met).toBe(false);
  });

  it("states absence instead of faking a list", () => {
    expect(requirementChecklist({ ...base, isPro: false }).state).toBe("locked");
    expect(requirementChecklist({ ...base, hasConfirmedResume: false }).state).toBe("no-resume");
    expect(requirementChecklist({ ...base, requiredSkills: [] }).state).toBe("no-requirements");
    expect(requirementChecklist({ ...base, requiredSkills: [] }).line).toBe("This posting does not list specific skills.");
  });

  it("caps the list and de-duplicates, so one posting cannot flood the panel", () => {
    const many = Array.from({ length: 20 }, (_, i) => `Skill ${i}`).concat(["React", "react"]);
    const r = requirementChecklist({ ...base, requiredSkills: many, matchedSkills: [], missingSkills: [] });
    expect(r.items.length).toBe(REQUIREMENT_LIST_MAX);
    expect(new Set(r.items.map((i) => i.label.toLowerCase())).size).toBe(r.items.length);
  });

  it("describes the posting's requirements, and says nothing about why the row was shown", () => {
    const r = requirementChecklist(base);
    expect(r.line.toLowerCase()).not.toContain("because");
    expect(r.line.toLowerCase()).not.toContain("recommended");
  });
});
