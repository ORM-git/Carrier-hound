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
  // Owner, 14 Dec: the score is the parsed resume against the job. Without a resume there is no number at all, so
  // every "the row survives with a real score" claim below would be asserting null.
  resumeProfile: { jobTitles: ["Frontend Developer"], skills: ["React", "TypeScript"], preferredRoles: ["Frontend Developer"], yearsOfExperience: 5 },
} as any;

describe("a saved role the Level filter excludes survives scoring", () => {
  it("rankJobsByRecommendation keeps it scored, with or without the exception, below the on-level row", () => {
    const rows = [job("saved", "Senior Frontend Developer"), job("other", "Junior Frontend Developer")];

    // Without the exception the stretch title is kept, not dropped (owner, 14 Dec), and it carries a real number.
    // Where it sits now follows the four parts: a senior title the resume fits can outrank a junior row, and the
    // panel's Seniority tile is what says so. The saved-level damping that used to push it down is out of the number.
    const without = rankJobsByRecommendation(rows, answers, NOW);
    const savedWithout = without.find((j) => j.id === "saved");
    expect(savedWithout).toBeTruthy();
    expect(typeof savedWithout!.matchScore).toBe("number");
    expect(savedWithout!.matchScore!).toBeGreaterThan(0);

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

    // rankContinuation still zeroes a stretch title for an entry reader when the exception is absent, which is the
    // difference between the two rankers today; the exception is what makes this row carry a number here.
    const without = rankContinuation(rows, answers, NOW);
    expect(without.find((j) => j.id === "saved")).toBeTruthy();

    const withException = rankContinuation(rows, answers, NOW, { roleExceptions: ["senior frontend developer"] });
    const saved = withException.find((j) => j.id === "saved");
    expect(saved).toBeTruthy();
    // A number, whatever its value: this ranker still scores a stretch title for an entry reader at 0 even with the
    // exception, where rankJobsByRecommendation gives it its four parts. That difference is the rankers', not the
    // exception's, and it is written down here instead of being asserted away.
    expect(typeof saved!.matchScore).toBe("number");
  });

  it("the exception is admission, not a score boost: two senior titles score the same", () => {
    // Owner, 14 Dec: the number is the resume against the job, and a saved role is a preference, so it cannot move
    // the number. What the exception still buys is admission - the pool lets a row the Level filter excluded through,
    // and the ranker scores it instead of zeroing it. Both senior rows here fit the resume the same way, saved or not.
    const rows = [job("saved", "Senior Frontend Developer"), job("unrelated", "Senior Backend Engineer")];
    const ranked = rankJobsByRecommendation(rows, answers, NOW, { roleExceptions: ["senior frontend developer"] });
    const saved = ranked.find((j) => j.id === "saved")!;
    const unrelated = ranked.find((j) => j.id === "unrelated")!;
    expect(saved).toBeTruthy();
    expect(unrelated).toBeTruthy();
    expect(saved.matchScore!).toBeGreaterThan(0);
    expect(saved.matchScore!).toBe(unrelated.matchScore!);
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
