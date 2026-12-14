// The relaxation ladder's vocabulary and order (owner, 13 Dec). Pure functions, no route, no database.
import { describe, expect, it } from "vitest";
import { LADDER_RUNGS, NON_RUNG_RELAXATION, RELAXED_PILL, RUNG_LABEL, RUNG_RELAXATION, planRungs, relaxedReason, rungLabels } from "@/lib/jobs/relaxationLadder";
import { ladderEnabled } from "@/lib/jobs/relaxationLadderFlag";

describe("rung order", () => {
  it("is date, job type, level, location, country - and nothing the reader can see on screen", () => {
    // Category and work model were rungs until 13 Dec and both were removed, not reordered: a relaxed category
    // answered a Design search with engineering jobs wearing a "Broader match" tag and a match score, and a relaxed
    // work model answered a "Remote" chip with on-site rows. Both are statements the reader made on the screen in
    // front of them. The list still does not end - it ends the widening at those two filters instead.
    expect([...LADDER_RUNGS]).toEqual(["date", "job_type", "seniority", "place", "other_countries"]);
    expect([...LADDER_RUNGS]).not.toContain("category");
    expect([...LADDER_RUNGS]).not.toContain("work_model");
  });

  it("never contains the salary floor (owner, 13 Dec)", () => {
    // A floor the reader set is a statement about their own life, not a preference to widen. Relaxing it served jobs
    // under it as if they matched, and broke the rule the privacy matrix encodes: unknown salary shown, stated-and-
    // below-floor hidden. The only way past a floor is the reader asking for it, `belowFloor=1`.
    expect([...LADDER_RUNGS]).not.toContain("salary");
    expect(planRungs({ salary: true } as never)).toEqual([]);
    // It is still a reason a row can carry, so the card can name it when the reader lifts the floor themselves.
    expect(rungLabels(["salary"])).toEqual(["Salary"]);
    expect(relaxedReason(["salary"])).toBe("Shown because you asked to see jobs below your salary floor");
  });

  it("never plans the reader's category or work model, whatever is asked for", () => {
    // The rungs are gone, so no flag can bring them back: the strongest form of "the category never relaxes" is that
    // the planner cannot emit it. A reader who picked Design & UX gets Design & UX rows, fewer of them if that is all
    // there are, and a reader who ticked Remote never sees an on-site row.
    expect(planRungs({ category: true } as never)).toEqual([]);
    expect(planRungs({ category: true, work_model: true } as never)).toEqual([]);
    expect(planRungs({ category: true, date: true } as never)).toEqual(["date"]);
  });

  it("keeps country last: the one thing that must not open before the category", () => {
    expect(LADDER_RUNGS[LADDER_RUNGS.length - 1]).toBe("other_countries");
  });

  it("plans only the filters this request actually set, in ladder order", () => {
    expect(planRungs({ job_type: true, date: true })).toEqual(["date", "job_type"]);
    expect(planRungs({ place: true })).toEqual(["place"]);
    expect(planRungs({})).toEqual([]);
    // A false or missing flag is not a rung: nothing is relaxed that was not asked for.
    expect(planRungs({ date: false, place: true })).toEqual(["place"]);
  });

  it("maps the category rung to the tier contract's key", () => {
    expect(NON_RUNG_RELAXATION.category).toBe("role");
    expect(RUNG_RELAXATION.other_countries).toBe("other_countries");
    for (const rung of LADDER_RUNGS) expect(RUNG_RELAXATION[rung]).toBeTruthy();
  });
});

describe("what the reader is told", () => {
  it("names the relaxed filter in the reader's words", () => {
    expect(rungLabels(["role"])).toEqual(["Category"]);
    expect(rungLabels(["date", "role"])).toEqual(["Date posted", "Category"]);
    expect(rungLabels([])).toEqual([]);
    expect(rungLabels(null)).toEqual([]);
  });

  it("says why the row is there, in one sentence", () => {
    expect(relaxedReason(["role"])).toBe("Shown because your Category filter was relaxed");
    // Read it out loud: a list that ends, and a plural noun that agrees with it.
    expect(relaxedReason(["date", "job_type"])).toBe("Shown because your Date posted and Job type filters were relaxed");
    expect(relaxedReason(["date", "job_type", "role"])).toBe("Shown because your Date posted, Job type and Category filters were relaxed");
    expect(relaxedReason([])).toBeNull();
  });

  it("uses the card's own pill wording", () => {
    expect(RELAXED_PILL).toBe("Broader match");
    // Every rung has a label, and the two filters that stopped being rungs keep theirs: a page cached before the
    // change, or a tail row whose own category differs from the chip, can still carry `role` or `work_model`, and the
    // reader should read "Category", not the contract's internal key.
    for (const rung of LADDER_RUNGS) expect(RUNG_LABEL[rung]).toBeTruthy();
    expect(rungLabels(["role"])).toEqual(["Category"]);
    expect(rungLabels(["work_model"])).toEqual(["Work model"]);
  });
});

describe("the switch ships on", () => {
  it("unset, empty or unrecognised is ON", () => {
    for (const value of [undefined, "", "1", "TRUE", "yes", "on"]) {
      expect(ladderEnabled({ TIER_CONTINUATION_ENABLED: value })).toBe(true);
    }
  });

  it("only an explicit false turns it off", () => {
    for (const value of ["false", "0", "off", "no", " FALSE "]) {
      expect(ladderEnabled({ TIER_CONTINUATION_ENABLED: value })).toBe(false);
    }
  });
});
