import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";

// Guard for the guide surfaces: a guide may not claim that its listings, stats
// or companies are verified. A tick in front of a stat reads as a verification
// mark whatever the words say, so a claim label and its icon leave together.
//
// Why: /remote/jobs/devops shipped "✓ VERIFIED TELEMETRY" above "Links To The
// Employer's Own Posting", and the same badge sat on every category guide,
// because it was a fixed element of the proof strip rather than page copy. The
// claim is unbacked - nothing in the product verifies a listing for the reader -
// and it survived the copy sweep that removed 33 other "verified" strings
// because it lived in a template, not in the guide data.
//
// One documented exception: the article copy says legacy paid boards provide
// "vetted company entries". That describes a competitor's curation, not our
// data, so it stays.

const ROOT = join(__dirname, "..", "..", "..", "..");

// The guide templates and the guide data that render on them.
const SURFACES = [
  "src/app/remote/page.tsx",
  "src/app/remote/[slug]/page.tsx",
  "src/app/remote/jobs/[category]/page.tsx",
  "src/app/remote/[slug]/titles/page.tsx",
  "src/data/guides/articles.ts",
  "src/data/guides/categories.ts",
  "src/data/guides/roles.ts",
];

// A claim about our own data. Two allowed uses, both named below.
const CLAIM = /\b(verif(?:y|ied|ication|ies)|vetted|checked|audited)\b/i;
const ALLOWED = [
  /vetted company entries/i, // describes a competitor's curation, not our data
  /Always verify:/i, // an instruction to the reader, not a claim about our data
];

function claimLines(text: string): string[] {
  const hits: string[] = [];
  text.split("\n").forEach((line, i) => {
    if (!CLAIM.test(line)) return;
    if (ALLOWED.some((allowed) => allowed.test(line))) return;
    hits.push(`line ${i + 1}: ${line.trim()}`);
  });
  return hits;
}

// The tick that turned the label into a verification mark. It is a claim icon
// on this surface whatever text sits next to it.
const CLAIM_ICONS = /\b(ShieldCheck|BadgeCheck|CheckCircle2?)\b/;

describe("a guide claims nothing is verified", () => {
  it.each(SURFACES)("%s carries no verification claim", (surface) => {
    const hits = claimLines(readFileSync(join(ROOT, surface), "utf8"));

    expect(
      hits,
      `${surface} claims something is verified: ${hits.join("; ")} - ` +
        `state what is true, or delete the label and its icon`,
    ).toEqual([]);
  });

  it.each(SURFACES.filter((s) => s.endsWith(".tsx")))("%s renders no claim icon", (surface) => {
    const page = readFileSync(join(ROOT, surface), "utf8");

    expect(
      CLAIM_ICONS.test(page),
      `${surface} renders a claim icon (ShieldCheck/BadgeCheck/CheckCircle) - ` +
        `a tick in front of a label reads as a verification mark; remove it with the label`,
    ).toBe(false);
  });

  // The detector has to flag the badge that shipped, or the guard above passes
  // because nothing is checked.
  it("the detector catches the badge that shipped", () => {
    const shipped = `                  <ShieldCheck className="w-4 h-4" />
                  <span>Verified Telemetry</span>`;

    expect(claimLines(shipped).length).toBeGreaterThanOrEqual(1);
    expect(CLAIM_ICONS.test(shipped)).toBe(true);
  });
});
