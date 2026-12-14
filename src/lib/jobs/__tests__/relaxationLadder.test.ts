// The relaxation ladder's vocabulary and order (owner, 13 Dec). Pure functions, no route, no database.
import { describe, expect, it } from "vitest";
import { LADDER_RUNGS, RELAXED_PILL, RUNG_LABEL, RUNG_RELAXATION, planRungs, relaxedReason, rungLabels } from "@/lib/jobs/relaxationLadder";
import { ladderEnabled } from "@/lib/jobs/relaxationLadderFlag";

describe("rung order", () => {
  it("is date, work model, job type, level, location, CATEGORY, country", () => {
    expect([...LADDER_RUNGS]).toEqual(["date", "work_model", "job_type", "seniority", "place", "category", "other_countries"]);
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

  it("puts the reader's category second to last, never first", () => {
    const order = [...LADDER_RUNGS];
    expect(order.indexOf("category")).toBe(order.length - 2);
    expect(order[0]).not.toBe("category");
    // Every softer rung opens before the category does.
    for (const softer of ["date", "work_model", "job_type", "seniority", "place"] as const) {
      expect(order.indexOf(softer)).toBeLessThan(order.indexOf("category"));
    }
  });

  it("keeps country last: the one thing that must not open before the category", () => {
    expect(LADDER_RUNGS[LADDER_RUNGS.length - 1]).toBe("other_countries");
  });

  it("plans only the filters this request actually set, in ladder order", () => {
    expect(planRungs({ category: true, job_type: true, date: true })).toEqual(["date", "job_type", "category"]);
    expect(planRungs({ category: true })).toEqual(["category"]);
    expect(planRungs({})).toEqual([]);
    // A false or missing flag is not a rung: nothing is relaxed that was not asked for.
    expect(planRungs({ date: false, category: true })).toEqual(["category"]);
  });

  it("maps the category rung to the tier contract's key", () => {
    expect(RUNG_RELAXATION.category).toBe("role");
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
    expect(Object.keys(RUNG_LABEL).sort()).toEqual([...LADDER_RUNGS].sort());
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
