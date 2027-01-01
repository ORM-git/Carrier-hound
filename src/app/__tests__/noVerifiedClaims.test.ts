import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { describe, expect, it } from "vitest";

// Row 191: a claim stays only if a reader can see it happen on the site. Nothing shows a listing or an employer being
// verified: jobs.verified is set to true for every posting we read. "Verified Employer" itself is the server's word for a
// hidden company, compared in code and never printed.
const CLAIM = /verified,? (?:active|unindexed|listings?|roles?|jobs?|openings?|direct source|compan(?:y|ies)|employers?)\b(?!")/i;

describe("no page tells a reader that a listing or an employer is verified", () => {
  const files = ["public/manifest.webmanifest", ...execFileSync("git", ["ls-files", "src/app", "src/components"], { encoding: "utf8" }).split("\n")]
    .filter((f) => /\.(tsx|webmanifest)$/.test(f) && !/__tests__|\.test\./.test(f));

  it("looks at the pages", () => expect(files).toContain("src/app/pricing/page.tsx"));

  it.each([
    ["Verified listings only", true],
    ["We focus on verified, active openings", true],
    ["every verified unindexed remote job", true],
    ['company !== "Verified Employer"', false],
    ["Jobs from company careers pages", false],
  ])("reads %s", (text, isClaim) => expect(CLAIM.test(text)).toBe(isClaim));

  it("finds none", () => {
    const found = files.flatMap((file) =>
      fs.readFileSync(file, "utf8").split("\n")
        .map((line, i) => [`${file}:${i + 1}`, line] as const)
        .filter(([, line]) => !/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(line) && CLAIM.test(line.replace(/\/\/ .*$/, "")))
        .map(([at]) => at));
    expect(found).toEqual([]);
  });
});
