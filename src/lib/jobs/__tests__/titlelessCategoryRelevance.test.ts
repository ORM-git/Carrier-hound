// A saved category has to reach the recommendation pipeline, or the six titleless rows would save a value that
// changes nothing. These pin both ends: the SQL prefilter carries the category, and the relevance gate keeps the
// category's jobs and drops jobs from another field.
import { describe, expect, it } from "vitest";
import { buildRelevancePrefilter, isRelevantToProfile } from "../recommendations";
import { TITLELESS_CATEGORY_VALUES } from "@/lib/jobs/jobFunctions";

const job = (over: Record<string, unknown>) => ({ id: "j1", company: "Acme", location: "Pune", ...over }) as any;

describe("a titleless saved category reaches the recommendation pipeline", () => {
  it.each([...TITLELESS_CATEGORY_VALUES])("%s produces a pool prefilter that names its category", (id) => {
    const prefilter = buildRelevancePrefilter({ categories: [id] });
    expect(prefilter).not.toBeNull();
    expect(prefilter!.orClause).toContain(`category.in.(${id})`);
  });

  it("keeps that category's jobs and drops a job from another field", () => {
    const answers = { categories: ["other"] };
    expect(isRelevantToProfile(job({ title: "Warehouse Picker", category: "other" }), answers)).toBe(true);
    expect(isRelevantToProfile(job({ title: "Account Executive", category: "sales" }), answers)).toBe(false);
  });

  it("a title that names no field is decided by the stored category, for each of the six", () => {
    for (const id of TITLELESS_CATEGORY_VALUES) {
      const answers = { categories: [id] };
      expect(isRelevantToProfile(job({ title: "Team Member", category: id }), answers)).toBe(true);
      expect(isRelevantToProfile(job({ title: "Team Member", category: "engineering" }), answers)).toBe(false);
    }
  });

  it("keeps the roles' own category terms and adds the picked one to the same pool clause", () => {
    const prefilter = buildRelevancePrefilter({ roles: ["Frontend Developer"], categories: ["engineering", "retail"] });
    expect(prefilter!.orClause).toContain('title.imatch."(');
    expect(prefilter!.orClause).toContain("frontend developer");
    expect(prefilter!.orClause).toMatch(/category\.in\.\([^)]*retail[^)]*\)/);
  });
});
