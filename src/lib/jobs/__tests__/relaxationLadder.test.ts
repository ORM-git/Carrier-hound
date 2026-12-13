// The relaxation ladder's vocabulary and order (owner, 13 Dec). Pure functions, no route, no database.
import { describe, expect, it } from "vitest";
import { LADDER_RUNGS, RELAXED_PILL, RUNG_LABEL, RUNG_RELAXATION, planRungs, relaxedReason, rungLabels } from "@/lib/jobs/relaxationLadder";
import { ladderEnabled } from "@/lib/jobs/relaxationLadderFlag";

describe("rung order", () => {
  it("is salary, date, work model, job type, level, location, country", () => {
    expect([...LADDER_RUNGS]).toEqual(["date", "work_model", "job_type", "seniority", "place", "other_countries"]);
  });

  it("never relaxes the category the reader picked (owner, 13 Dec)", () => {
    // The screenshot: Design & UX selected, two engineering jobs at 79 and 78 percent, both marked "Broader match".
    // A reader who picked Design gets fewer rows, not engineering rows wearing a Design label.
    expect([...LADDER_RUNGS]).not.toContain("category");
    expect([...LADDER_RUNGS]).not.toContain("role");
    expect(planRungs({ category: true } as any)).toEqual([]);
    expect(planRungs({ category: true, date: true } as any)).toEqual(["date"]);
  });

  it("keeps country last: the one thing that must not open before the category", () => {
    expect(LADDER_RUNGS[LADDER_RUNGS.length - 1]).toBe("other_countries");
  });

  it("plans only the filters this request actually set, in ladder order", () => {
    expect(planRungs({ job_type: true, date: true } as any)).toEqual(["date", "job_type"]);
    expect(planRungs({ category: true } as any)).toEqual([]);
    expect(planRungs({})).toEqual([]);
    // A false or missing flag is not a rung: nothing is relaxed that was not asked for.
    expect(planRungs({ salary: true, category: true } as any)).toEqual([]);
  });

  it("no longer maps a category rung to the tier contract's key", () => {
    expect((RUNG_RELAXATION as Record<string, string>).category).toBeUndefined();
    expect((RUNG_RELAXATION as Record<string, string>).salary).toBeUndefined();
    expect(RUNG_RELAXATION.other_countries).toBe("other_countries");
    for (const rung of LADDER_RUNGS) expect(RUNG_RELAXATION[rung]).toBeTruthy();
  });
});

describe("what the reader is told", () => {
  it("names the relaxed filter in the reader's words", () => {
    expect(rungLabels(["place"])).toEqual(["Location"]);
    expect(rungLabels(["date", "place"])).toEqual(["Date posted", "Location"]);
    // "role" is the tier contract's key for the category, which is no longer a rung: it passes through unnamed rather
    // than being labelled as something the reader can act on.
    expect(rungLabels(["role"])).toEqual(["role"]);
    expect(rungLabels([])).toEqual([]);
    expect(rungLabels(null)).toEqual([]);
  });

  it("says why the row is there, in one sentence", () => {
    expect(relaxedReason(["place"])).toBe("Shown because your Location filter was relaxed");
    // Read it out loud: a list that ends, and a plural noun that agrees with it.
    expect(relaxedReason(["date", "job_type"])).toBe("Shown because your Date posted and Job type filters were relaxed");
    expect(relaxedReason(["date", "job_type", "place"])).toBe("Shown because your Date posted, Job type and Location filters were relaxed");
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

describe("a relaxed tier never admits a row outside the reader's category", () => {
  it("drops the engineering row from a design search instead of scoring it", async () => {
    const { rankContinuation } = await import("../recommendations");
    const now = Date.parse("2026-12-13T00:00:00Z");
    const answers: any = { roles: ["Product Designer"], categories: ["design"], experienceLevel: "mid", locations: ["India"], country: "India", countryCode: "IN" };
    const rows = [
      { id: "d", title: "Product Designer", category: "design", location: "Bengaluru, India", job_type: "full-time", posted_at: new Date(now - 3600e3).toISOString() },
      { id: "e", title: "Engineering Productivity Engineer", category: "engineering", location: "Bengaluru, India", job_type: "full-time", posted_at: new Date(now - 3600e3).toISOString() },
    ];
    const without = rankContinuation(rows as any, answers, now);
    expect(without.map((j: any) => j.id).sort()).toEqual(["d", "e"]); // the mechanism: both survive today
    const withKeep = rankContinuation(rows as any, answers, now, { keepCategories: ["design"] });
    expect(withKeep.map((j: any) => j.id)).toEqual(["d"]);
  });
});

describe("a relaxed tier never admits a row that fails a requirement the reader set", () => {
  const now = Date.parse("2026-12-13T00:00:00Z");
  const answers: any = { roles: ["Product Designer"], categories: ["design"], experienceLevel: "mid", locations: ["India"], country: "India", countryCode: "IN" };
  const base = { location: "Bengaluru, India", job_type: "full-time", posted_at: new Date(now - 3600e3).toISOString() };
  const rows = [
    { id: "rich", category: "design", salary_max: 300000, salary_currency: "USD", ...base },
    { id: "poor", category: "design", salary_max: 120000, salary_currency: "USD", ...base },
    { id: "undisclosed", category: "design", ...base },
  ];

  it("keeps only rows that clear a disclosed salary floor - 'not disclosed' is not a pass", async () => {
    const { rankContinuation } = await import("../recommendations");
    const kept = rankContinuation(rows as any, answers, now, { keepSalaryFloor: { annual: 250000, currency: "USD" } });
    expect(kept.map((j: any) => j.id)).toEqual(["rich"]);
  });

  it("holds the category and the floor together", async () => {
    const { rankContinuation } = await import("../recommendations");
    const mixed = [...rows, { id: "eng", category: "engineering", salary_max: 400000, salary_currency: "USD", ...base }];
    const kept = rankContinuation(mixed as any, answers, now, { keepCategories: ["design"], keepSalaryFloor: { annual: 250000, currency: "USD" } });
    expect(kept.map((j: any) => j.id)).toEqual(["rich"]);
  });
});
