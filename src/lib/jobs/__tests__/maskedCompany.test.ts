import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { companyNameForReader, MASKED_COMPANY_LABEL, SERVER_MASKED_COMPANY } from "@/lib/jobs/maskedCompany";

describe("companyNameForReader", () => {
  it("shows the real name a paying reader is sent", () => {
    expect(companyNameForReader("AECOM")).toBe("AECOM");
  });

  it("never prints the server's placeholder as a company name", () => {
    expect(companyNameForReader(SERVER_MASKED_COMPANY)).toBe(MASKED_COMPANY_LABEL);
    expect(companyNameForReader("  Verified Employer  ")).toBe(MASKED_COMPANY_LABEL);
  });

  it("falls back to the hidden label when there is no name at all", () => {
    expect(companyNameForReader(null)).toBe(MASKED_COMPANY_LABEL);
    expect(companyNameForReader("")).toBe(MASKED_COMPANY_LABEL);
    expect(companyNameForReader(undefined)).toBe(MASKED_COMPANY_LABEL);
  });

  it("is the only thing the radar's two lists use to name a company", () => {
    // The drawer and the older globe both mapped `row.company || "Company hidden"`, which printed the
    // placeholder for every non-paying reader. A pin on the source keeps a future edit from putting it back.
    const files = [
      join(process.cwd(), "src/components/radar/cmGlobe/runtime.ts"),
      join(process.cwd(), "src/components/JobRadarGlobe.tsx"),
    ];
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      expect(text).toContain("companyNameForReader(");
      expect(text).not.toContain('|| "Company hidden"');
    }
  });
});
