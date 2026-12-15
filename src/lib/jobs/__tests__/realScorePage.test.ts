// @vitest-environment node
// A page of scores must not be one shelf.
//
// Owner report, 13 Dec: fifty of seventy-five Pro cards read exactly 67%. The defect is invisible to the metrics a
// reasonable person reaches for. On a real top-75 page the graded-parts stack raised the distinct count (36 -> 39)
// and cut the modal share (25.3% -> 10.7%) while making the page WORSE to look at: 97.3% of it sat inside a
// five-point band at 92-94, because the display remap squeezed every raw score above 66 into 92-99. Two of the three
// obvious instruments called that a fix.
//
// So this pins the property that catches a shelf, not any curve: no five-point window of a real page may hold more
// than CEILING of it. The ceiling is a guard, deliberately generous, and it is not the acceptance bar - when a scorer
// or display change lands, the question is whether the printed number is BELOW the baseline recorded here, because a
// change can clear 0.85 and still be a regression against main.
//
// BASELINES measured on this fixture (3,000 real rows, top-75 page, worst five-point window):
//   main (2026-12-13):                    0.533
//   #2071+#2072+#2090 graded-parts stack: 0.973   <- the shelf, caught here
// A smaller 600-row slice read main at 0.733, so the fixture size changes the answer: the page has to be the top of a
// real pool, and a trimmed fixture silently disarms this guard. Do not shrink it, do not regenerate it.
//
// What this is waiting for: the shelf is a property of the raw scorer, not the display - on this corpus the top-75
// page already has ~41% of itself inside a five-point RAW window, and no monotone remap can separate values the
// scorer never separated. Skills coverage is NOT the lever: measured as a counterfactual on a real page, complete
// skills coverage took the worst five-point window from 41.3% to 92.0%, worse, because when every row matches the
// same stack they all match equally. The levers that could work are a part that distinguishes rows which look alike
// (description-to-role similarity, industry match), and neither exists yet. So this guard should get easier only
// when such a part lands; it should never get harder.
//
// Fixtures are not comparable to each other. On this 3,000-row slice main reads 0.533; a different 3,000-row pool
// read main at 1.000. That is fine for a guard, which only has to be consistent with its own recorded baseline - but
// never compare a number from here with a number measured on another fixture.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import { rankJobsByRecommendation } from "@/lib/jobs/recommendations";
import { remapMatchScore } from "@/lib/matcher/scoring";

const CEILING = 0.85;
const PAGE = 75;
const WINDOW_POINTS = 2.5;

const answers: any = {
  roles: ["Backend Engineer"],
  categories: ["engineering"],
  employmentTypes: ["full-time"],
  locations: ["India"],
  country: "India",
  countryCode: "IN",
  remotePreference: "any",
  experienceLevel: "senior",
  skills: ["Python", "PostgreSQL", "Docker", "AWS", "Kubernetes"],
  onboardingCompleted: true,
};

function rows(): any[] {
  const gz = readFileSync(resolve(__dirname, "fixtures", "realScorePage.rows.json.gz"));
  return JSON.parse(gunzipSync(gz).toString("utf8"));
}

/** Share of the page sitting within WINDOW_POINTS of its densest value. */
function worstWindowShare(values: number[]): number {
  let worst = 0;
  for (const v of values) {
    const share = values.filter((x) => Math.abs(x - v) <= WINDOW_POINTS).length / values.length;
    if (share > worst) worst = share;
  }
  return worst;
}

describe("a real page of match scores", () => {
  it("is not one shelf: no five-point window holds more than the ceiling of the page", () => {
    const scored = (rankJobsByRecommendation(rows() as any, answers, Date.now()) as any[]).filter(
      (j) => (j.matchScore ?? j._matchScore ?? 0) > 0
    );
    const page = scored.slice(0, PAGE).map((j) => remapMatchScore(j.matchScore ?? j._matchScore ?? 0));
    expect(page.length).toBeGreaterThanOrEqual(PAGE);

    const worst = Number(worstWindowShare(page).toFixed(3));
    // Reported in the failure so a regression reads as a number: main is 0.533 here, the shelf measured 0.973.
    expect({ worstWindowShare: worst, ceiling: CEILING, distinct: new Set(page).size }).toEqual({
      worstWindowShare: worst,
      ceiling: CEILING,
      distinct: expect.any(Number),
    });
    expect(worst).toBeLessThanOrEqual(CEILING);
  });
});
