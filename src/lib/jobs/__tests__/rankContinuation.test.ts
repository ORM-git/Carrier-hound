import { describe, expect, it } from "vitest";
import { rankContinuation, rankJobsByRecommendation, type OnboardingAnswers } from "@/lib/jobs/recommendations";

const NOW = Date.parse("2026-12-04T00:00:00Z");
const job = (id: string, title: string, extra: Record<string, unknown> = {}) => ({
  id, title, category: "engineering", remote: true, remote_scope: "worldwide",
  posted_at: "2026-12-03T00:00:00Z", ...extra,
});
const answers = { roles: ["Data Scientist"], experienceLevel: "senior", remotePreference: "remote" } as unknown as OnboardingAnswers;

describe("rankContinuation (option A)", () => {
  it("keeps off-role jobs the role gate drops, so the list does not end at the last match", () => {
    const pool = [job("a", "Senior Data Scientist"), job("b", "Senior Accountant"), job("c", "Senior Chef")];
    const matched = rankJobsByRecommendation(pool, answers, NOW).map((j) => j.id);
    const more = rankContinuation(pool, answers, NOW).map((j) => j.id);
    expect(matched).toEqual(["a"]);
    expect(more.sort()).toEqual(["a", "b", "c"]);
  });

  it("still applies the seniority hard filter", () => {
    // The tail is a continuation of the ranked list, not the whole corpus: a row the seniority filter
    // declines scores zero under the relaxed answers too, and the same function serves
    // /api/jobs/recommended's continuation pool, where that gate is the user's own filter. Round 1 of this
    // PR removed the gate; QA's route tests caught the country, level and seniority leaks it caused.
    const pool = [job("y", "Junior Accountant Intern"), job("x", "Senior Accountant")];
    const more = rankContinuation(pool, { ...answers, experienceLevel: "director" } as unknown as OnboardingAnswers, NOW).map((j) => j.id);
    expect(more).toEqual(["x"]);
  });

  it("returns the pool unchanged when there are no answers", () => {
    const pool = [job("a", "X"), job("b", "Y")];
    expect(rankContinuation(pool, null, NOW).map((j) => j.id)).toEqual(["a", "b"]);
  });
});
