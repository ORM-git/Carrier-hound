import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

const source = fs.readFileSync(path.join(__dirname, "..", "JobDetailView.tsx"), "utf8");

describe("the detail view shows the requirement checklist from the shared module (owner, 12 Dec)", () => {
  it("builds the list with requirementChecklist rather than inline rules", () => {
    expect(source).toContain("requirementChecklist({");
    expect(source).toContain('data-testid="requirement-checklist"');
    expect(source).toContain("Requirements in this posting");
  });

  it("passes the posting's own requirements and the reader's resume state", () => {
    expect(source).toMatch(/requiredSkills: diagnostics\?\.jobRequiredSkills/);
    expect(source).toMatch(/hasConfirmedResume: Boolean\(resumeFeedsScore\)/);
    expect(source).toMatch(/isPro: Boolean\(isUnlocked\)/);
  });

  it("does not claim the list explains why the row was shown", () => {
    expect(source).not.toMatch(/Requirements in this posting[\s\S]{0,400}recommended because/i);
  });
});
