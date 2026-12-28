// SPEC 21 (29 Dec 2026). The predicate that decides whether the Step-2 upload may write parsed facts, in one place
// because three call sites have to agree: the route's gate, the sync's full-fact-set branch, and the sync's freshness
// guard.
//
// The trap it exists for: `saveOnboardingContact` upserts a CONTACT-ONLY row (`user_id, email, phone, updated_at`) a
// few lines before the sync runs, so "no row exists" is already false when the question is asked. A gate built on that
// would call nothing, and every cell would pass while the reader still saw 0%.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { hasNoCuratedFacts } from "../onboarding";

describe("SPEC 21: a reader with nothing curated to protect", () => {
  it("no row at all: nothing to protect", () => {
    expect(hasNoCuratedFacts(null)).toBe(true);
    expect(hasNoCuratedFacts(undefined)).toBe(true);
  });

  it("the contact-only row the upload door writes is nothing to protect", () => {
    // Exactly the shape saveOnboardingContact leaves: no facts, no confirmation.
    expect(hasNoCuratedFacts({ confirmed_at: null })).toBe(true);
    expect(hasNoCuratedFacts({ confirmed_at: null, skills: [], experience_json: [], education_json: [] })).toBe(true);
    expect(hasNoCuratedFacts({ confirmed_at: null, name: "   ", headline: "", summary: null })).toBe(true);
  });

  it("a confirmed row is protected, whatever it carries", () => {
    expect(hasNoCuratedFacts({ confirmed_at: "2026-12-20T10:00:00.000Z" })).toBe(false);
  });

  it("hand-typed facts with no confirmation are protected too", () => {
    // The half that keeps an unconfirmed parse from overwriting what a reader typed themselves.
    expect(hasNoCuratedFacts({ confirmed_at: null, skills: ["React"] })).toBe(false);
    expect(hasNoCuratedFacts({ confirmed_at: null, experience_json: [{ title: "Engineer" }] })).toBe(false);
    expect(hasNoCuratedFacts({ confirmed_at: null, education_json: [{ school: "X" }] })).toBe(false);
    expect(hasNoCuratedFacts({ confirmed_at: null, name: "Asha" })).toBe(false);
    expect(hasNoCuratedFacts({ confirmed_at: null, headline: "Backend engineer" })).toBe(false);
    expect(hasNoCuratedFacts({ confirmed_at: null, summary: "Ten years of payments." })).toBe(false);
  });

  it("both the route's gate and the sync's two branches use it, rather than deciding for themselves", () => {
    // One helper, three jobs - the only way the three are guaranteed to agree. A source assertion here is the same
    // shape probeChoice.test.ts uses for the probe, and it is what stops the drift that let this survive three fixes.
    const route = readFileSync("src/app/api/onboarding/resume/route.ts", "utf8");
    const lib = readFileSync("src/lib/auth/onboarding.ts", "utf8");
    expect(route).toContain("hasNoCuratedFacts(factsRow as CandidateProfileFactsRow | null)");
    expect(lib).toContain("const nothingCurated = hasNoCuratedFacts(confirmed as CandidateProfileFactsRow | null);");
    expect(lib).toContain("if (confirmed && !nothingCurated) {");
    expect(lib).toContain("if (nothingCurated) {");
  });
});
