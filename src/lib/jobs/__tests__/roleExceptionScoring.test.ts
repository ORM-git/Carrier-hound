import { describe, expect, it } from "vitest";
import { rankContinuation, rankJobsByRecommendation, type JobScoringCandidate } from "@/lib/jobs/recommendations";

/**
 * A saved role the Level filter excludes ("Senior Frontend Developer" saved with Level = Entry) is admitted by the
 * SQL pool as an exception inside the level clause. These are the ranker-side halves of that same exception: the
 * row must survive scoring and earn a real score, in BOTH rankers the recommended route uses.
 *
 * Owner, 14 Dec: the entry-level seniority rule stopped zeroing a stretch title, so the row now survives scoring with
 * or without the exception. What the exception still means is measured here instead of admission: the saved role keeps
 * a real score, and it outranks a senior title the reader never saved.
 *
 * The route has two of them - rankJobsByRecommendation for the plain feed and rankContinuation for the category
 * branch, the continuation rows and the tail page - and the first version of this fix threaded the exception into
 * only one of them, so the saved row came back from the database and vanished from the response.
 */
const NOW = Date.parse("2026-12-13T00:00:00Z");

const job = (id: string, title: string, over: Partial<JobScoringCandidate> = {}): JobScoringCandidate =>
  ({
    id,
    title,
    company: "Acme",
    category: "engineering",
    location: "Bengaluru, India",
    country_code: "IN",
    remote: false,
    job_type: "full-time",
    salary_min: 120000,
    salary_max: 150000,
    currency: "USD",
    salary_period: "year",
    posted_at: "2026-12-01T00:00:00.000Z",
    created_at: "2026-12-01T00:00:00.000Z",
    ...over,
  }) as JobScoringCandidate;

const answers = {
  roles: ["Senior Frontend Developer"],
  locations: ["Bengaluru, India"],
  countryCode: "IN",
  experienceLevel: "entry",
} as any;

describe("a saved role the Level filter excludes survives scoring", () => {
  it("rankJobsByRecommendation keeps it scored, with or without the exception, below the on-level row", () => {
    const rows = [job("saved", "Senior Frontend Developer"), job("other", "Junior Frontend Developer")];

    // Without the exception the stretch title is damped, not dropped (owner, 14 Dec), and it sorts below the
    // on-level row: a row that cannot be hidden still has to read as "not your level".
    const without = rankJobsByRecommendation(rows, answers, NOW);
    const savedWithout = without.find((j) => j.id === "saved");
    expect(savedWithout).toBeTruthy();
    expect(typeof savedWithout!.matchScore).toBe("number");
    expect(savedWithout!.matchScore!).toBeGreaterThan(0);
    expect(without[0].id).toBe("other");

    const withException = rankJobsByRecommendation(rows, answers, NOW, {
      roleExceptions: ["senior frontend developer"],
    });
    const saved = withException.find((j) => j.id === "saved");
    expect(saved).toBeTruthy();
    // Scored, not exempted: a card must not describe a match that was never computed.
    expect(typeof saved!.matchScore).toBe("number");
    expect(saved!.matchScore!).toBeGreaterThan(0);
  });

  it("rankContinuation forwards the exception (category branch, continuation rows, tail page)", () => {
    const rows = [job("saved", "Senior Frontend Developer"), job("other", "Junior Frontend Developer")];

    const without = rankContinuation(rows, answers, NOW);
    const savedWithout = without.find((j) => j.id === "saved");
    expect(savedWithout).toBeTruthy();
    expect(savedWithout!.matchScore!).toBeGreaterThan(0);

    const withException = rankContinuation(rows, answers, NOW, { roleExceptions: ["senior frontend developer"] });
    const saved = withException.find((j) => j.id === "saved");
    expect(saved).toBeTruthy();
    expect(saved!.matchScore!).toBeGreaterThan(0);
  });

  it("the exception only claims rows whose title matches the saved role", () => {
    // An unrelated senior title is still just a damped stretch row: the exception is the saved role, not "any senior
    // row", so the row the reader never saved must score below the one they did.
    const rows = [job("saved", "Senior Frontend Developer"), job("unrelated", "Senior Backend Engineer")];
    const ranked = rankJobsByRecommendation(rows, answers, NOW, { roleExceptions: ["senior frontend developer"] });
    const saved = ranked.find((j) => j.id === "saved")!;
    const unrelated = ranked.find((j) => j.id === "unrelated")!;
    expect(unrelated).toBeTruthy();
    expect(saved.matchScore!).toBeGreaterThan(unrelated.matchScore!);
  });

  it("no exception terms leaves both rankers exactly as they were", () => {
    const rows = [job("saved", "Senior Frontend Developer"), job("other", "Junior Frontend Developer")];
    expect(rankJobsByRecommendation(rows, answers, NOW, { roleExceptions: [] }).map((j) => j.id)).toEqual(
      rankJobsByRecommendation(rows, answers, NOW).map((j) => j.id)
    );
    expect(rankContinuation(rows, answers, NOW, { roleExceptions: [] }).map((j) => j.id)).toEqual(
      rankContinuation(rows, answers, NOW).map((j) => j.id)
    );
  });
});
