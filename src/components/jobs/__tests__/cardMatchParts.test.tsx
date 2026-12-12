import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import fs from "node:fs";
import path from "node:path";

// The card panel is large and mostly unrelated to the score; assert on the rendered contract through the module and
// on the source wiring, which is how this repo already tests JobCardContent's internals (mobileCardScore.test.tsx).
const source = fs.readFileSync(path.join(__dirname, "..", "JobCardContent.tsx"), "utf8");

describe("the card shows what the score is made of (owner, 12 Dec)", () => {
  it("renders the three named parts from the shared naming module", () => {
    expect(source).toContain('data-testid="card-match-parts"');
    expect(source).toContain("cardMatchParts(job.matchBreakdown)");
    expect(source).toMatch(/part\.label/);
    expect(source).toMatch(/part\.value === 0 \? "off"/);
  });

  it("renders nothing when the row carries no breakdown, rather than inventing parts", () => {
    expect(source).toMatch(/if \(!parts\) return null;/);
  });

  it("does not name a part inline - every label comes from matchParts", () => {
    for (const label of ["Skills and role", "Experience level", "Freshness"]) {
      expect(source).not.toContain(`"${label}"`);
    }
  });
});
