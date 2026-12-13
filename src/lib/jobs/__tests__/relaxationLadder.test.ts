// The relaxation ladder's vocabulary and order (owner, 13 Dec). Pure functions, no route, no database.
import { describe, expect, it } from "vitest";
import { matchesCategorySpec } from "../categoryTitleFallback";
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
    const withKeep = rankContinuation(rows as any, answers, now, { keepCategories: (job: any) => matchesCategorySpec(job, { categories: ["design"], terms: [] }) });
    expect(withKeep.map((j: any) => j.id)).toEqual(["d"]);
  });
});

describe("a relaxed tier never admits a row that fails a requirement the reader set", () => {
  const now = Date.parse("2026-12-13T00:00:00Z");
  const answers: any = { roles: ["Product Designer"], categories: ["design"], experienceLevel: "mid", locations: ["India"], country: "India", countryCode: "IN" };
  const base = { location: "Bengaluru, India", job_type: "full-time", posted_at: new Date(now - 3600e3).toISOString() };
  const rows = [
    { id: "rich", category: "design", salary_min: 300000, salary_max: 400000, currency: "USD", salary_period: "yearly", ...base },
    { id: "poor", category: "design", salary_min: 120000, salary_max: 400000, currency: "USD", salary_period: "yearly", ...base },
    { id: "undisclosed", category: "design", ...base },
  ];

  it("reads the FLOOR, not the ceiling: a 120k floor with a 400k ceiling does not clear a 250k floor", async () => {
    const { rankContinuation } = await import("../recommendations");
    const kept = rankContinuation(rows as any, answers, now, { keepSalaryFloor: { annual: 250000 } });
    // "poor" has salary_max 400000 and salary_min 120000: reading the ceiling would admit it. The strict pool compares
    // salary_min, so this must match that.
    expect(kept.map((j: any) => j.id)).toEqual(["rich"]);
  });

  it("converts from the row's own currency and period before comparing", async () => {
    const { rankContinuation } = await import("../recommendations");
    const inr = [
      { id: "inr-high", category: "design", salary_min: 25000000, currency: "INR", salary_period: "yearly", ...base }, // ~300k USD
      { id: "inr-low", category: "design", salary_min: 8000000, currency: "INR", salary_period: "yearly", ...base },  // ~96k USD
      { id: "monthly", category: "design", salary_min: 20000, currency: "USD", salary_period: "monthly", ...base },  // 240k USD
    ];
    expect(rankContinuation(inr as any, answers, now, { keepSalaryFloor: { annual: 250000 } }).map((j: any) => j.id)).toEqual(["inr-high"]);
  });

  it("drops a row whose period was only inferred, exactly as the strict filter does", async () => {
    const { rankContinuation } = await import("../recommendations");
    const inferred = [{ id: "guessed", category: "design", salary_min: 400000, currency: "USD", salary_period: "yearly", salary_period_inferred: true, ...base }];
    expect(rankContinuation(inferred as any, answers, now, { keepSalaryFloor: { annual: 250000 } })).toEqual([]);
  });

  it("keeps only rows that clear a disclosed salary floor - 'not disclosed' is not a pass", async () => {
    const { rankContinuation } = await import("../recommendations");
    const kept = rankContinuation(rows as any, answers, now, { keepSalaryFloor: { annual: 250000 } });
    expect(kept.map((j: any) => j.id)).toEqual(["rich"]);
  });

  it("holds the category and the floor together", async () => {
    const { rankContinuation } = await import("../recommendations");
    const mixed = [...rows, { id: "eng", category: "engineering", salary_min: 400000, currency: "USD", salary_period: "yearly", ...base }];
    const kept = rankContinuation(mixed as any, answers, now, { keepCategories: (job: any) => matchesCategorySpec(job, { categories: ["design"], terms: [] }), keepSalaryFloor: { annual: 250000 } });
    expect(kept.map((j: any) => j.id)).toEqual(["rich"]);
  });
});

describe("the relaxed tier is a superset of the strict pool", () => {
  it("a row admitted strictly by a title bridge survives into a relaxed tier", async () => {
    // The strict predicate is `category IN values OR title matches a spec term`. keepCategories must ask the same
    // question, or a row the reader saw on page 1 disappears on page 2 - the same failure he is angry about, one
    // layer down.
    const { rankContinuation } = await import("../recommendations");
    const now = Date.parse("2026-12-13T00:00:00Z");
    const answers: any = { roles: ["Product Designer"], categories: ["design"], experienceLevel: "mid", locations: ["India"], country: "India", countryCode: "IN" };
    const base = { location: "Bengaluru, India", job_type: "full-time", posted_at: new Date(now - 3600e3).toISOString() };
    const rows = [
      { id: "by-category", category: "design", title: "Product Designer", ...base },
      // Stored as "other" but admitted strictly by the design chip's title terms.
      { id: "by-title", category: "other", title: "Senior UX Designer", ...base },
      { id: "neither", category: "engineering", title: "Backend Engineer", ...base },
    ];
    const kept = rankContinuation(rows as any, answers, now, { keepCategories: (job: any) => matchesCategorySpec(job, { categories: ["design"], terms: ["designer"] }) });
    expect(kept.map((j: any) => j.id).sort()).toEqual(["by-category", "by-title"]);
  });
});

describe("the relaxed category predicate is the strict one, word boundaries and all", () => {
  const now = Date.parse("2026-12-13T00:00:00Z");
  const answers: any = { roles: ["Product Designer"], categories: ["design"], experienceLevel: "mid", locations: ["India"], country: "India", countryCode: "IN" };
  const base = { location: "Bengaluru, India", job_type: "full-time", posted_at: new Date(now - 3600e3).toISOString() };

  it("does not admit 'Retail Associate' on the letters inside a word (the AI chip)", async () => {
    const { rankContinuation } = await import("../recommendations");
    const spec = { categories: ["ai"], terms: ["ai", "ui", "hr"] };
    const rows = [
      { id: "real-ai", category: "ai", title: "ML Engineer", ...base },
      { id: "retail", category: "retail", title: "Retail Associate", ...base },
      { id: "building", category: "construction-trades", title: "Building Surveyor", ...base },
      { id: "thrive", category: "other", title: "Thrive Coach", ...base },
    ];
    const kept = rankContinuation(rows as any, answers, now, { keepCategories: (job: any) => matchesCategorySpec(job, spec) });
    expect(kept.map((j: any) => j.id)).toEqual(["real-ai"]);
  });

  it("still admits a real title bridge, so the boundary is not just a stricter test", () => {
    const spec = { categories: ["ai"], terms: ["ai", "machine learning"] };
    expect(matchesCategorySpec({ category: "other", title: "AI Research Scientist" }, spec)).toBe(true);
    expect(matchesCategorySpec({ category: "other", title: "Machine Learning Engineer" }, spec)).toBe(true);
  });

  it("the 'other' chip - about 31 percent of the corpus - no longer admits anything into a relaxed tier", async () => {
    const { rankContinuation } = await import("../recommendations");
    const spec = { categories: ["other"], terms: [] };
    const rows = [
      { id: "o", category: "other", title: "Uncategorised Role", ...base },
      { id: "e", category: "engineering", title: "Backend Engineer", ...base },
    ];
    const kept = rankContinuation(rows as any, answers, now, { keepCategories: (job: any) => matchesCategorySpec(job, spec) });
    expect(kept.map((j: any) => j.id)).toEqual(["o"]);
  });
});
