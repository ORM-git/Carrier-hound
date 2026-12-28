// Owner, 17 Dec: a posting whose body arrives after its row was written kept a body and no derived value, so the
// scorer fell back to the text for it forever. Measured on two paylocity rows in one ingest window: bodies of 1,634
// and 3,722 characters, scoring_inputs null. The fix derives at the description write, but only for those rows.
import { describe, expect, it } from "vitest";
import { scoringInputsForLateBody, SCORING_INPUTS_MIN_BODY, SCORING_INPUTS_VERSION } from "../scoringInputs";

const BODY =
  "We are seeking a Bilingual Family Support Worker to join our team. The role requires a bachelor's degree and " +
  "at least 3 years of experience supporting families in a community setting. Responsibilities include intake, " +
  "home visits, and coordination with partner agencies. Fluency in Spanish and English is required.";

describe("a body that arrives after the row was written", () => {
  it("derives a value when the row has none and the body can state a requirement", () => {
    const out = scoringInputsForLateBody(null, { title: "Bilingual Family Support Worker", description: BODY, category: "other" });
    expect(out.scoring_inputs).toBeDefined();
    expect(out.scoring_inputs?.v).toBe(SCORING_INPUTS_VERSION);
    expect(Array.isArray(out.scoring_inputs?.skills)).toBe(true);
  });

  it("does no work for a row whose stored value carries no provenance, whatever its body says", () => {
    // The common path: a known row whose description is rewritten. It must cost nothing and must not be re-derived.
    // A value with no `from` cannot be judged, so it stands - see scoringInputsFreezeRule.test.ts for the case where
    // a value does record its body and a much longer one replaces it.
    const stored = { v: 1, skills: ["spanish"], requiredYearsMin: 3 };
    const out = scoringInputsForLateBody(stored, { title: "Bilingual Family Support Worker", description: BODY, category: "other" });
    expect(out).toEqual({});
  });

  it("does not derive from a body under the floor, which cannot state a requirement", () => {
    const stub = "Short summary.";
    expect(stub.length).toBeLessThan(SCORING_INPUTS_MIN_BODY);
    expect(scoringInputsForLateBody(null, { title: "Internships", description: stub, category: "other" })).toEqual({});
    expect(scoringInputsForLateBody(null, { title: "Internships", description: undefined, category: "other" })).toEqual({});
  });

  it("ignores a stored value it cannot trust, and derives from the body instead", () => {
    // readScoringInputs treats an unsupported version as absent, so a row carrying v:0 is still a row with no usable value.
    const out = scoringInputsForLateBody({ v: 0, skills: [], requiredYearsMin: null }, { title: "Support Worker", description: BODY, category: "other" });
    expect(out.scoring_inputs?.v).toBe(SCORING_INPUTS_VERSION);
    // The version alone says the value was rewritten, not that the body was read: the stored value was empty, so a
    // stamp with nothing behind it passed the line above and left the row with no usable value (28 Dec).
    const derived = out.scoring_inputs!;
    expect(
      derived.skills.length > 0 || derived.requiredYearsMin !== null,
      "the body's own evidence reached the value, not only its version"
    ).toBe(true);
  });
});
