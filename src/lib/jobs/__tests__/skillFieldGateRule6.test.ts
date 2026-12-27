import { describe, expect, it } from "vitest";
import { extractJobSkills } from "../skillExtraction";

/**
 * Rule 6: a skill whose every occurrence sits inside the employer's own company-description region is not the role's
 * skill. Measured 24 Dec on three false positives that were all the same thing - a skill matched inside the "About us"
 * paragraph ("applying frontier AI" on a pharmacology role, "commercialization services" on a district sales manager).
 *
 * This file exists because the rule had no cell at all, which is why a coordinate-space defect lived in it unnoticed:
 * the region was computed over the description while every index it was compared against came from `title\n
 * description`. The window was short by `title.length + 1`, so it reached backwards into the role text by the length
 * of the title. The first cell below is that defect, and it fails on the shifted region.
 */
describe("rule 6: the company-description region", () => {
  // The skill sits 28 characters before the "About us" heading, so a title of 27 characters or more pushes the
  // shifted window back over it. The About paragraph is long on purpose: with a short one the shifted index runs off
  // the end of the description and escapes the window by luck, which is how the defect stayed invisible.
  const ABOUT = "We are a global company that builds tools for teams in every region. ".repeat(8);
  const DESCRIPTION = `The team operates Kubernetes clusters daily.\n\nAbout us\n${ABOUT}`;

  it("keeps a role skill that sits just before the About heading, whatever the title length", () => {
    const longTitle = "Senior Director of Commercial Strategy and Business Operations EMEA";
    const shortTitle = "Ops Lead";
    // The control: the same description under a short title was never affected, because the shift is the title's length.
    const short = extractJobSkills({ title: shortTitle, description: DESCRIPTION });
    expect(short.skills).toContain("Kubernetes");
    // The defect: the identical description under a long title dropped it.
    const long = extractJobSkills({ title: longTitle, description: DESCRIPTION });
    expect(long.skills).toContain("Kubernetes");
    expect(long.regionRejected).toBe(0);
  });

  it("drops a skill that appears only inside the About region, and counts it", () => {
    const out = extractJobSkills({
      title: "Account Manager",
      company: "Northwind",
      description: "You will manage client relationships and renewals.\n\nAbout us\nWe run Kubernetes and Terraform across our estate.",
    });
    expect(out.skills).not.toContain("Kubernetes");
    expect(out.skills).not.toContain("Terraform");
    // Surfaced rather than counted and thrown away: a rule whose rejections cannot be read cannot be measured.
    expect(out.regionRejected).toBe(2);
  });

  it("keeps a skill that appears once in the role text as well as in the About region", () => {
    // One occurrence outside the region is a real skill - the same all-occurrences test rule 3 uses, for the same
    // reason: a company that mentions a tool in its own paragraph and again in the role has still asked for it.
    const out = extractJobSkills({
      title: "Platform Engineer",
      company: "Northwind",
      description: "You will run Terraform for every environment.\n\nAbout us\nWe run Kubernetes and Terraform across our estate.",
    });
    expect(out.skills).toContain("Terraform");
  });

  it("does not read a region at all when the caller asked for the title only", () => {
    const out = extractJobSkills(
      { title: "Kubernetes Engineer", description: "About us\nWe run Kubernetes across our estate." },
      { titleOnly: true }
    );
    expect(out.skills).toContain("Kubernetes");
    expect(out.regionRejected).toBe(0);
  });
});
