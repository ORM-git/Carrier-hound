import { readFileSync, readdirSync, statSync } from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import { inferJobLevel } from "@/lib/jobs/jobLevel";

describe("inferJobLevel: one label for the card and the detail", () => {
  it("labels the title from the owner's 12 Dec report as Mid-Senior, not blank", () => {
    // The card used to draw an empty level chip for this one while the detail said Mid-Senior Level.
    expect(inferJobLevel("Change Management and Adoption Consultant")).toBe("Mid-Senior");
  });

  it("covers every bucket the two old copies knew between them", () => {
    expect(inferJobLevel("Staff Frontend Engineer")).toBe("Staff");
    expect(inferJobLevel("Principal Product Designer")).toBe("Staff");
    expect(inferJobLevel("Lead Data Analyst")).toBe("Staff");
    expect(inferJobLevel("Senior Backend Engineer")).toBe("Senior");
    expect(inferJobLevel("Sr. QA Engineer")).toBe("Senior");
    expect(inferJobLevel("Junior Developer")).toBe("Entry");
    expect(inferJobLevel("Entry Level Analyst")).toBe("Entry");
    expect(inferJobLevel("Associate Consultant")).toBe("Entry");
    // The old card copy did not know this bucket at all, so an internship card showed nothing.
    expect(inferJobLevel("Software Engineering Intern")).toBe("Intern");
  });

  it("defaults to Mid-Senior rather than blank, which is the app's own mid bucket", () => {
    expect(inferJobLevel("Product Manager")).toBe("Mid-Senior");
    expect(inferJobLevel("")).toBe("Mid-Senior");
  });

  it("reads a director title as director, the same bucket experienceLevels classifies it as (owner, 13 Dec)", () => {
    // The card printed "Mid-Senior" for "Account Director, Digital Natives" while the Level facet already
    // called the same title director. Director wins over the senior/lead/associate words around it.
    expect(inferJobLevel("Account Director, Digital Natives")).toBe("Director");
    expect(inferJobLevel("Senior Director of Sales")).toBe("Director");
    expect(inferJobLevel("Associate Director")).toBe("Director");
    expect(inferJobLevel("VP of Engineering")).toBe("Director");
    expect(inferJobLevel("Head of Design")).toBe("Director");
  });
});

describe("there is only one copy", () => {
  const read = (p: string) => readFileSync(p, "utf8");

  // A definition in any syntax, not just `function inferJobLevel(...)`: the first version of this guard only matched
  // the declaration form in the two surfaces, so a `const inferJobLevel = (t) => ...` in the detail, or a copy in any
  // other file, passed it. Both of those are the regression it exists to stop, so the scan is repo-wide and matches
  // every way a local copy can be written.
  const DEFINITIONS = [
    /function\s+inferJobLevel\s*\(/,
    /\b(?:const|let|var)\s+inferJobLevel\s*[:=]/,
    /\binferJobLevel\s*=\s*(?:\(|function\b)/,
  ];

  function sourceFiles(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
      const p = path.join(dir, name);
      if (statSync(p).isDirectory()) {
        if (name !== "__tests__" && name !== "node_modules") sourceFiles(p, out);
      } else if (/\.tsx?$/.test(name)) out.push(p);
    }
    return out;
  }

  it("neither surface defines its own inferJobLevel, and both read the shared facts", () => {
    for (const path of ["src/app/jobs/page.tsx", "src/components/jobs/JobDetailView.tsx", "src/components/jobs/JobCardContent.tsx"]) {
      expect(DEFINITIONS.some((r) => r.test(read(path)))).toBe(false);
    }
    // The detail no longer imports the level directly: it takes all six facts from one call.
    expect(read("src/components/jobs/JobDetailView.tsx")).toContain('from "@/lib/jobs/jobFacts"');
    expect(read("src/components/jobs/JobCardContent.tsx")).toContain('from "@/lib/jobs/jobFacts"');
    // The page computes no facts of its own any more.
    expect(read("src/app/jobs/page.tsx")).not.toContain("inferJobLevel");
    expect(read("src/app/jobs/page.tsx")).not.toContain("parseJobLocation");
  });

  it("no other file in src defines inferJobLevel either", () => {
    const offenders = sourceFiles("src")
      .filter((p) => p !== path.join("src", "lib", "jobs", "jobLevel.ts"))
      .filter((p) => {
        const src = read(p);
        return DEFINITIONS.some((r) => r.test(src));
      });
    expect(offenders).toEqual([]);
  });
});
