import { readFileSync } from "fs";
import { describe, expect, it } from "vitest";
import { inferJobLevel } from "@/lib/jobs/jobLevel";

describe("inferJobLevel: one label for the card and the detail", () => {
  it("labels the title from the owner's 12 Dec report as Mid-Senior, not blank", () => {
    // The card used to draw an empty level chip for this one while the detail said Mid-Senior Level.
    expect(inferJobLevel("Change Management and Adoption Consultant")).toBe("Mid-Senior Level");
  });

  it("covers every bucket the two old copies knew between them", () => {
    expect(inferJobLevel("Staff Frontend Engineer")).toBe("Staff / Lead");
    expect(inferJobLevel("Principal Product Designer")).toBe("Staff / Lead");
    expect(inferJobLevel("Lead Data Analyst")).toBe("Staff / Lead");
    expect(inferJobLevel("Senior Backend Engineer")).toBe("Senior Level");
    expect(inferJobLevel("Sr. QA Engineer")).toBe("Senior Level");
    expect(inferJobLevel("Junior Developer")).toBe("Entry Level");
    expect(inferJobLevel("Entry Level Analyst")).toBe("Entry Level");
    expect(inferJobLevel("Associate Consultant")).toBe("Entry Level");
    // The old card copy did not know this bucket at all, so an internship card showed nothing.
    expect(inferJobLevel("Software Engineering Intern")).toBe("Internship");
  });

  it("defaults to Mid-Senior rather than blank, which is the app's own mid bucket", () => {
    expect(inferJobLevel("Product Manager")).toBe("Mid-Senior Level");
    expect(inferJobLevel("")).toBe("Mid-Senior Level");
  });
});

describe("there is only one copy", () => {
  const read = (p: string) => readFileSync(p, "utf8");

  it("neither surface defines its own inferJobLevel", () => {
    for (const path of ["src/app/jobs/page.tsx", "src/components/jobs/JobDetailView.tsx"]) {
      const src = read(path);
      expect(src).not.toMatch(/function\s+inferJobLevel\s*\(/);
      expect(src).toContain('from "@/lib/jobs/jobLevel"');
    }
  });
});
