// The relaxation ladder's vocabulary and order (owner, 13 Dec). Pure functions, no route, no database.
import { describe, expect, it } from "vitest";
import { LADDER_RUNGS, NON_RUNG_RELAXATION, RELAXED_PILL, RUNG_LABEL, RUNG_RELAXATION, orderRelaxations, planRungs, rungLabels } from "@/lib/jobs/relaxationLadder";
import { ladderEnabled } from "@/lib/jobs/relaxationLadderFlag";
import { workModelExclusionClause } from "@/lib/jobs/jobFilters";

describe("rung order", () => {
  it("is job type, level, location, work model, category, the pick's own rung, country", () => {
    // 20 Dec: `date` left the ladder - the tail keeps the reader's date window instead of clearing it, so a 24h search
    // no longer serves a four-day-old row through a date rung.
    // 24 Dec: the WORK MODEL came back (owner, via Claude and main), after place and before category. It was taken off
    // on 13 Dec because a relaxed work model answered a "Remote" chip with on-site rows and nothing said why; it
    // returns with the rule that made it safe - a rung's rows are the ones the strict filter did not admit, so the
    // reader's own list never carries an on-site row, and the widened row carries its own pill.
    // 25 Dec 2026: `job_function` is a rung of its own, immediately after `category`. A pick from the sheet and the
    // legacy `?category=` filter are the same claim - the reader saying what he wants - so they relax in the same place,
    // after every softer filter and before the feed leaves the country. Only one of the two is ever planned: a pick
    // never plans `category`, and `?category=` never plans this one, so the order between them is the contract's, not a
    // behaviour a reader can reach with both set.
    //
    // 25 Dec: the EXPERIENCE band joined the ladder, immediately after the job type - it is a preference the reader
    // ticked, so it opens as early as one, but only for an empty page (see the rung's own note in relaxationLadder.ts).
    // The list stays an exact array: a rung added without appearing here is a rung nobody is watching.
    expect([...LADDER_RUNGS]).toEqual(["job_type", "experience", "seniority", "place", "work_model", "category", "job_function", "other_countries"]);
    // A date flag is no longer plannable at all: the cast is what lets the old key be named, and the empty result is
    // the point.
    expect(planRungs({ date: true } as never)).toEqual([]);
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

  it("plans the category last but one, and the work model before it", () => {
    // The category is planned only in its own place: after every softer filter and before country. The work model sits
    // immediately before it (24 Dec), so a reader who ticked Remote keeps their remote list and sees on-site rows only
    // after the category itself is about to give way.
    expect(planRungs({ category: true })).toEqual(["category"]);
    expect(planRungs({ category: true, work_model: true })).toEqual(["work_model", "category"]);
    // `date` is not a rung any more, so asking for it changes nothing (20 Dec).
    expect(planRungs({ category: true, date: true } as never)).toEqual(["category"]);
    expect(planRungs({ category: true, other_countries: true, place: true })).toEqual(["place", "category", "other_countries"]);
    expect(planRungs({ place: true, work_model: true, category: true })).toEqual(["place", "work_model", "category"]);
  });

  it("keeps country last, with the reader's own statement immediately before it", () => {
    // The owner treats country as the hard edge: the feed may leave the country only after the statement the reader
    // made has already given way, and even then only to worldwide/open-remote rows.
    // That statement has two spellings since 25 Dec 2026 - the legacy `?category=` filter and a pick from the
    // job-function sheet - and they are separate rungs. Only one of the two is ever planned, so what has to hold is
    // that the last rung before country is one of them, not that it is the legacy one by name.
    expect(LADDER_RUNGS[LADDER_RUNGS.length - 1]).toBe("other_countries");
    expect(["category", "job_function"]).toContain(LADDER_RUNGS[LADDER_RUNGS.length - 2]);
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
    // The work model is a rung again (24 Dec), so it sorts BEFORE the category rather than after every rung, and the
    // reasons that are not rungs keep a fixed place after them.
    expect(orderRelaxations(["work_model", "other_countries", "salary"])).toEqual(["work_model", "other_countries", "salary"]);
    expect(orderRelaxations(["category", "work_model", "place"])).toEqual(["place", "work_model", "category"]);
    expect(orderRelaxations([])).toEqual([]);
  });
});

describe("the work-model rung's exclusion", () => {
  it("admits unknown work models and keeps the reader's remote list intact", () => {
    const remote = workModelExclusionClause(true, "");
    // The NULL arm is the whole point: `remote.not.eq.true` alone leaves a NULL-remote row in neither set.
    expect(remote).toContain("remote.is.null");
    expect(remote).toContain("remote.not.eq.true");
    // A named model adds the negation of the strict or-list rather than replacing the remote arm.
    const named = workModelExclusionClause(true, "hybrid");
    expect(named).toContain("remote.is.null");
    expect(named).not.toBe(remote);
    // With no work-model filter set at all there is nothing to complement.
    expect(workModelExclusionClause(false, "")).toBeNull();
    expect(workModelExclusionClause(false, "all")).toBeNull();
  });
});
