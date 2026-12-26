// Owner, 17 Dec: a posting whose body arrives after its row was written kept a body and no derived value, so the
// scorer fell back to the text for it forever. Measured on two paylocity rows in one ingest window: bodies of 1,634
// and 3,722 characters, scoring_inputs null. The fix derives at the description write, but only for those rows.
import { describe, expect, it } from "vitest";
import { scoringInputsForLateBody, SCORING_INPUTS_MIN_BODY } from "../scoringInputs";

const BODY =
  "We are seeking a Bilingual Family Support Worker to join our team. The role requires a bachelor's degree and " +
  "at least 3 years of experience supporting families in a community setting. Responsibilities include intake, " +
  "home visits, and coordination with partner agencies. Fluency in Spanish and English is required.";

describe("a body that arrives after the row was written", () => {
  it("derives a value when the row has none and the body can state a requirement", () => {
    const out = scoringInputsForLateBody(null, { title: "Bilingual Family Support Worker", description: BODY, category: "other" });
    expect(out.scoring_inputs).toBeDefined();
    expect(out.scoring_inputs?.v).toBe(1);
    expect(Array.isArray(out.scoring_inputs?.skills)).toBe(true);
  });

  it("derives once over a row whose stored value carries no provenance, and then leaves it alone", () => {
    // 25 Dec 2026, and this cell used to assert the opposite. Every value written before 18 Dec carries no `from`,
    // so refusing to judge one made those rows permanent: the description could grow and the stored value could never
    // be replaced. There are 157,823 active rows in that shape. Deriving once is bounded because the value comes back
    // with its `from`, so the second visit is judged and refused - which is the common path this cell used to describe.
    const stored = { v: 1, skills: ["spanish"], requiredYearsMin: 3 };
    const out = scoringInputsForLateBody(stored, { title: "Bilingual Family Support Worker", description: BODY, category: "other" });
    expect(out.scoring_inputs).toBeDefined();
    expect(out.scoring_inputs!.from).toBe(BODY.length);
    // The write is a one-time cost per row, not a re-derivation on every visit.
    const again = scoringInputsForLateBody(out.scoring_inputs, { title: "Bilingual Family Support Worker", description: BODY, category: "other" });
    expect(again).toEqual({});
  });

  it("does not derive from a body under the floor, which cannot state a requirement", () => {
    const stub = "Short summary.";
    expect(stub.length).toBeLessThan(SCORING_INPUTS_MIN_BODY);
    expect(scoringInputsForLateBody(null, { title: "Internships", description: stub, category: "other" })).toEqual({});
    expect(scoringInputsForLateBody(null, { title: "Internships", description: undefined, category: "other" })).toEqual({});
  });

  it("ignores a stored value it cannot trust, and derives from the body instead", () => {
    // readScoringInputs treats an older version as absent, so a row carrying v:0 is still a row with no usable value.
    const out = scoringInputsForLateBody({ v: 0, skills: [], requiredYearsMin: null }, { title: "Support Worker", description: BODY, category: "other" });
    expect(out.scoring_inputs?.v).toBe(1);
  });
});
