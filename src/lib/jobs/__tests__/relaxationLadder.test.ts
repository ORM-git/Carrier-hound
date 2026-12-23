// The relaxation ladder's vocabulary and order (owner, 13 Dec). Pure functions, no route, no database.
import { describe, expect, it } from "vitest";
import { FILTER_PRESERVING_RELAXATIONS, FILTER_PRESERVING_RUNGS, LADDER_RUNGS, planWalkRungs, NON_RUNG_RELAXATION, RELAXED_PILL, RUNG_LABEL, RUNG_RELAXATION, orderRelaxations, planRungs, rungLabels } from "@/lib/jobs/relaxationLadder";
import { ladderEnabled } from "@/lib/jobs/relaxationLadderFlag";

describe("rung order", () => {
  it("is job type, level, location, category, country - the category second to last, the work model never", () => {
    // Inverted 20 Dec: `date` left the ladder. The tail now keeps the reader's date window instead of clearing it, so a
    // 24h search no longer serves a four-day-old row through a date rung - the defect this replaces. The order of the
    // rest is unchanged: the category gives way only after every softer filter has, and the country is last.
    expect([...LADDER_RUNGS]).toEqual(["job_type", "seniority", "place", "category", "other_countries"]);
    // A date flag is no longer plannable at all: the cast is what lets the old key be named, and the empty result is
    // the point.
    expect(planRungs({ date: true } as never)).toEqual([]);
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
  });

  it("plans the category last but one, and never the work model, whatever is asked for", () => {
    // The category is planned only in its own place: after every softer filter and before country. The work model
    // cannot be planned at all, so a reader who ticked Remote never sees an on-site row from a rung.
    expect(planRungs({ category: true })).toEqual(["category"]);
    expect(planRungs({ category: true, work_model: true } as never)).toEqual(["category"]);
    // `date` is not a rung any more, so asking for it changes nothing (20 Dec).
    expect(planRungs({ category: true, date: true } as never)).toEqual(["category"]);
    expect(planRungs({ category: true, other_countries: true, place: true })).toEqual(["place", "category", "other_countries"]);
  });

  it("keeps country last, with the category immediately before it", () => {
    // The owner treats country as the hard edge: the feed may leave the country only after the category the reader
    // picked has already given way, and even then only to worldwide/open-remote rows.
    expect(LADDER_RUNGS[LADDER_RUNGS.length - 1]).toBe("other_countries");
    expect(LADDER_RUNGS[LADDER_RUNGS.length - 2]).toBe("category");
  });

  it("plans only the filters this request actually set, in ladder order", () => {
    expect(planRungs({ job_type: true, date: true } as never)).toEqual(["job_type"]);
    expect(planRungs({ place: true })).toEqual(["place"]);
    expect(planRungs({})).toEqual([]);
    // A false or missing flag is not a rung: nothing is relaxed that was not asked for.
    expect(planRungs({ date: false, place: true } as never)).toEqual(["place"]);
  });

  it("maps the category rung to the tier contract's key", () => {
    // The rung is the filter the reader picked; the tier contract calls that relaxation `role`. The mapping lives in
    // the rung map, so a rung can never be planned under one name and stepped under another.
    expect(RUNG_RELAXATION.category).toBe("category");
    expect(NON_RUNG_RELAXATION.category).toBeUndefined();
    expect(RUNG_RELAXATION.other_countries).toBe("other_countries");
    for (const rung of LADDER_RUNGS) expect(RUNG_RELAXATION[rung]).toBeTruthy();
  });
});

describe("what the reader is told", () => {
  it("names the relaxed filter in the reader's words", () => {
    expect(rungLabels(["category"])).toEqual(["Category"]);
    // The legacy rung list: `date` left the ladder on 20 Dec, and the label stays so a cached page that still carries
    // the relaxation renders "Date posted" instead of the raw token "date".
    expect(rungLabels(["date", "category"])).toEqual(["Date posted", "Category"]);
    expect([...LADDER_RUNGS]).not.toContain("date");
    expect(RUNG_LABEL.date).toBe("Date posted");
    expect(rungLabels([])).toEqual([]);
    expect(rungLabels(null)).toEqual([]);
  });

  it("uses the card's own pill wording", () => {
    expect(RELAXED_PILL).toBe("Broader match");
    // Every rung has a label, and the two filters that stopped being rungs keep theirs: a page cached before the
    // change, or a tail row whose own category differs from the chip, can still carry `role` or `work_model`, and the
    // reader should read "Category", not the contract's internal key.
    for (const rung of LADDER_RUNGS) expect(RUNG_LABEL[rung]).toBeTruthy();
    expect(rungLabels(["category"])).toEqual(["Category"]);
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

describe("a summary is put back into ladder order", () => {
  it("never lets the order rows arrive in claim the country opened before the category", () => {
    // The page is served in score order, so a summary built from the rows has to be sorted by the ladder first. The
    // live shape of this: "other_countries" arriving before "category" because the country row happened to score higher.
    expect(orderRelaxations(["other_countries", "category"])).toEqual(["category", "other_countries"]);
    expect(orderRelaxations(["category", "job_type", "place"])).toEqual(["job_type", "place", "category"]);
    // Reasons that are not rungs keep a fixed place after the rungs.
    expect(orderRelaxations(["work_model", "other_countries", "salary"])).toEqual(["other_countries", "salary", "work_model"]);
    expect(orderRelaxations([])).toEqual([]);
  });
});

describe("what may give way when the strict pool was cut short", () => {
  it("names exactly one filter-preserving rung, and it is the date floor", () => {
    expect([...FILTER_PRESERVING_RUNGS]).toEqual(["date"]);
    expect([...FILTER_PRESERVING_RELAXATIONS]).toEqual(FILTER_PRESERVING_RUNGS.map((r) => RUNG_RELAXATION[r]));
    for (const rung of ["job_type", "seniority", "place", "category", "other_countries"] as const) {
      expect(FILTER_PRESERVING_RELAXATIONS.has(RUNG_RELAXATION[rung])).toBe(false);
    }
  });

  it("walks the whole plan on an answered pool and only the date floor on a cut one", () => {
    // Both halves matter. The first is the owner's feature (the feed never ends, it loosens one filter at a time) and
    // must survive this rule; the second is the rule - live, 18-19 Dec, a reader who asked for full-time US jobs in
    // San Francisco was answered with other job types and other countries because a deadline expired.
    const plan = ["date", "job_type", "seniority", "place", "category", "other_countries"];
    expect(planWalkRungs(plan, true)).toEqual(plan);
    expect(planWalkRungs(plan, false)).toEqual(["date"]);
    // A request that set no date filter has nothing left to walk, which is the honest answer: the page is short and
    // says so rather than widening.
    expect(planWalkRungs(["job_type", "other_countries"], false)).toEqual([]);
  });
});
