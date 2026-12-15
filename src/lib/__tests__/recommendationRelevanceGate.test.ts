import { describe, it, expect } from "vitest";
import {
  answersFromCandidate,
  buildRelevancePrefilter,
  fieldsForTitle,
  isRelevantToProfile,
  OnboardingAnswers,
  rankJobsByRecommendation,
  scoreJobRecommendation,
} from "@/lib/jobs/recommendations";
import { compareByRecommendedRanking, computeRecommendedRankingScore, withSharedScore, computeFitDiagnostics, remapMatchScore } from "@/lib/matcher/scoring";
import { matchesPostgrestOr } from "@/lib/jobs/__tests__/postgrestLogicTree";

const recent = new Date(Date.now() - 2 * 864e5).toISOString();
const remoteJob = (id: string, title: string, category: string) => ({
  id,
  title,
  category,
  location: "Remote (Worldwide)",
  remote: true,
  remote_scope: "worldwide",
  job_type: "full-time",
  posted_at: recent,
});

// Real titles from the live jobs table with their stored categories ("engineering" is the ingest default
// for many non-tech roles, e.g. legal).
const REAL_TITLES: [string, string][] = [
  ["Backend Engineer, GitLab Orbit", "engineering"],
  ["Senior Backend Engineer, Identity and Access Management", "engineering"],
  ["Staff Backend Engineer, Database Automation (Go)", "data"],
  ["Fullstack Software Engineer (x/f/m) - Product Platform", "devops"],
  ["DevOps Engineer (Observability)", "devops"],
  ["Founding Engineer", "engineering"],
  ["Commercial Counsel", "engineering"],
  ["Lead Counsel, Litigation", "engineering"],
  ["Account Executive, Strategic", "sales"],
  ["Enterprise Account Executive - Financial Services", "sales"],
  ["Sales Development Representative", "sales"],
  ["Presales Solutions Engineer, Defense", "sales"],
  ["Technical Recruiter, OpenRouter (Fixed Term)", "hr"],
  ["Tokenization Analyst", "engineering"],
  ["Principal Product Marketing Manager, Competitive", "marketing"],
  ["Senior Content Marketing Manager", "marketing"],
  ["Lifecycle Marketing Manager, Capital", "marketing"],
  ["Executive Assistant, Marketing", "marketing"],
  ["Senior Software Engineer, Marketing Technology", "marketing"],
  ["Financial Analyst, G&A", "engineering"],
  ["Senior Financial Analyst (FP&A) - Entertainment", "engineering"],
  ["International Payroll Analyst", "finance"],
  ["Strategic Finance Analyst", "finance"],
  ["Software Engineer, Financial Data & Payments", "data"],
  ["AI Strategist, Financial Services", "ai"],
  ["Product Manager, Payments", "product"],
  ["Senior Product Designer", "design"],
  ["Data Analyst", "data"],
];
const corpus = REAL_TITLES.map(([t, c], i) => remoteJob(`j${i}`, t, c));

const PROFILES: Record<string, { answers: OnboardingAnswers; onRole: RegExp }> = {
  backend: {
    answers: { roles: ["Backend Developer"], experienceLevel: "mid", remotePreference: "remote", employmentTypes: ["full-time"] },
    onRole: /backend|software engineer|fullstack|devops|founding engineer/i,
  },
  marketing: {
    answers: { roles: ["Marketing Manager"], experienceLevel: "mid", remotePreference: "remote", employmentTypes: ["full-time"] },
    onRole: /marketing manager/i,
  },
  finance: {
    answers: { roles: ["Financial Analyst"], experienceLevel: "mid", remotePreference: "remote", employmentTypes: ["full-time"] },
    onRole: /financial analyst|payroll|finance analyst/i,
  },
};

describe("relevance gate", () => {
  it("the audit case: Commercial Counsel stays off-role for a backend developer, and scores low rather than at a base", () => {
    // Owner, 14 Dec (second shape): the number is the resume against the job, so an off-role row scores what its parts
    // actually earn - there is no base any more, and a base was what let an off-role row sit in the 30s-40s while
    // looking like a measured match. Relevance still decides whether the feed admits it (the ranked-feed cases below);
    // this is only about the number.
    const res = scoreJobRecommendation(remoteJob("c", "Commercial Counsel", "engineering"), PROFILES.backend.answers);
    expect(res.score).toBeLessThan(30);
    expect(res.reasons.join(" ")).toMatch(/No overlap with your target role/);
  });

  for (const [name, { answers, onRole }] of Object.entries(PROFILES)) {
    it(`${name}: every recommendation is on-role, and every on-role job is recommended`, () => {
      const ranked = rankJobsByRecommendation(corpus, answers);
      expect(ranked.length).toBeGreaterThan(0);
      for (const job of ranked.slice(0, 20)) expect(job.title).toMatch(onRole);
      const expected = corpus.filter((j) => onRole.test(j.title)).map((j) => j.id).sort();
      expect(ranked.map((j) => j.id).sort()).toEqual(expected);
    });
  }

  it("a domain word in another field's title never qualifies it", () => {
    const finance = PROFILES.finance.answers;
    expect(isRelevantToProfile(remoteJob("1", "Enterprise Account Executive - Financial Services", "sales"), finance)).toBe(false);
    expect(isRelevantToProfile(remoteJob("2", "Software Engineer, Financial Data & Payments", "data"), finance)).toBe(false);
    expect(isRelevantToProfile(remoteJob("3", "AI Strategist, Financial Services", "ai"), finance)).toBe(false);
    expect(isRelevantToProfile(remoteJob("4", "Executive Assistant, Marketing", "marketing"), PROFILES.marketing.answers)).toBe(false);
  });

  it("the 'engineering' category alone is not trusted, but generic engineering titles in it are", () => {
    const backend = PROFILES.backend.answers;
    expect(isRelevantToProfile(remoteJob("1", "Founding Engineer", "engineering"), backend)).toBe(true);
    expect(isRelevantToProfile(remoteJob("2", "Billing Operations Analyst", "engineering"), backend)).toBe(false);
    expect(isRelevantToProfile(remoteJob("3", "Tokenization Analyst", "engineering"), backend)).toBe(false);
  });

  it("a trusted category decides when the title names no field", () => {
    expect(isRelevantToProfile(remoteJob("1", "Associate, Growth Programs", "marketing"), PROFILES.marketing.answers)).toBe(true);
    expect(isRelevantToProfile(remoteJob("2", "Associate", "sales"), PROFILES.marketing.answers)).toBe(false);
  });

  it("seniority and generic words never count as overlap", () => {
    const answers = { roles: ["Senior Data Analyst"] };
    expect(isRelevantToProfile(remoteJob("1", "Senior Account Executive", "sales"), answers)).toBe(false);
    expect(isRelevantToProfile(remoteJob("2", "Analyst, Partnerships", "sales"), answers)).toBe(false);
    expect(isRelevantToProfile(remoteJob("3", "Senior Data Analyst", "data"), answers)).toBe(true);
  });

  it("with no field, a distinctive shared role word or resume skill decides", () => {
    expect(isRelevantToProfile(remoteJob("1", "Kubernetes Specialist", "engineering"), { resumeProfile: { skills: ["Kubernetes"] } })).toBe(true);
    expect(isRelevantToProfile(remoteJob("2", "Office Assistant", "engineering"), { resumeProfile: { skills: ["Kubernetes"] } })).toBe(false);
  });

  it("is open for users with no role, field or skill signals (nothing to compare)", () => {
    const answers: OnboardingAnswers = { locations: ["India"], remotePreference: "remote" };
    expect(isRelevantToProfile(remoteJob("1", "Commercial Counsel", "engineering"), answers)).toBe(true);
    expect(buildRelevancePrefilter(answers)).toBeNull();
  });

  it("classifies titles by role noun", () => {
    expect(Array.from(fieldsForTitle("Commercial Counsel"))).toEqual(["legal"]);
    expect(Array.from(fieldsForTitle("Enterprise Account Executive - Financial Services"))).toEqual(["sales"]);
    expect(Array.from(fieldsForTitle("Senior Software Engineer, Marketing Technology"))).toEqual(["engineering"]);
    expect(Array.from(fieldsForTitle("Senior Content Marketing Manager"))).toEqual(["marketing"]);
  });
});

describe("relevance pre-filter (candidate pool query)", () => {
  for (const [name, { answers }] of Object.entries(PROFILES)) {
    it(`${name}: is a superset of the gate and uses only PostgREST-safe terms`, () => {
      const pf = buildRelevancePrefilter(answers)!;
      for (const t of pf.terms) expect(t).not.toMatch(/[%_(),"'`;\\$*]/);
      for (const c of pf.categories) expect(c).toMatch(/^[a-z-]+$/);
      for (const job of corpus) {
        if (isRelevantToProfile(job, answers)) expect(matchesPostgrestOr(pf.orClause, job)).toBe(true);
      }
    });
  }

  it("excludes clearly off-field jobs from the pool", () => {
    const pf = buildRelevancePrefilter(PROFILES.finance.answers)!;
    expect(matchesPostgrestOr(pf.orClause, remoteJob("x", "DevOps Engineer (Observability)", "devops"))).toBe(false);
  });
});

describe("one scoring path across surfaces", () => {
  it("the Recommended re-sort keeps the shared server order when jobs carry the shared score", () => {
    const a = { id: "a", title: "Backend Engineer", matchScore: 60, salary: "", postedAt: recent };
    const b = { id: "b", title: "Backend Engineer II", matchScore: 80, salary: "$200k", postedAt: recent };
    expect([a, b].sort((x, y) => compareByRecommendedRanking(x, y, null, null)).map((j) => j.id)).toEqual(["b", "a"]);
    const a2 = { ...a, matchScore: 90 };
    expect([b, a2].sort((x, y) => compareByRecommendedRanking(x, y, null, null)).map((j) => j.id)).toEqual(["a", "b"]);
  });

  it("sorts any mixture of scored and unscored rows into one total order", () => {
    // Property, not an example: the comparator used to compare the server's display score against the browser-side
    // estimate whenever a pair held one of each, which is not a comparable scale and made it non-transitive. So the
    // test sorts the same set in three different input orders and requires the same output every time, then checks
    // the sortedness properties directly.
    const rows: any[] = [
      { id: "s99", title: "Backend Engineer", matchScore: 99, salary: "", postedAt: recent },
      { id: "s78", title: "Backend Engineer II", matchScore: 78, salary: "", postedAt: recent },
      { id: "s62", title: "Commercial Counsel", matchScore: 62, salary: "", postedAt: recent },
      { id: "u1", title: "Backend Engineer", salary: "$200k", postedAt: recent },
      { id: "u2", title: "Data Analyst", salary: "", postedAt: recent },
      { id: "u3", title: "Telephony Engineer", salary: "", postedAt: new Date(Date.now() - 9 * 864e5).toISOString() },
      { id: "u4", title: "Reliability Engineer", salary: "", postedAt: recent },
    ];
    const cmp = (x: any, y: any) => compareByRecommendedRanking(x, y, null, null);
    const inputs = [rows, [...rows].reverse(), [rows[3], rows[0], rows[6], rows[2], rows[5], rows[1], rows[4]]];
    const outputs = inputs.map((input) => [...input].sort(cmp));

    // Same set, same answer, whatever order it arrives in.
    const idOrder = outputs.map((out) => out.map((r) => r.id));
    expect(idOrder[1]).toEqual(idOrder[0]);
    expect(idOrder[2]).toEqual(idOrder[0]);

    const out = outputs[0];
    const scored = out.filter((r) => typeof r.matchScore === "number");
    // Every scored row is above every unscored one.
    expect(out.map((r) => (typeof r.matchScore === "number" ? "scored" : "unscored")))
      .toEqual([...scored.map(() => "scored"), ...out.filter((r) => typeof r.matchScore !== "number").map(() => "unscored")]);
    // Scored rows descend.
    for (let i = 1; i < scored.length; i++) expect(scored[i].matchScore).toBeLessThanOrEqual(scored[i - 1].matchScore);
    // The order is total: every earlier row compares as not-greater against every later one.
    for (let i = 0; i < out.length; i++) for (let j = i + 1; j < out.length; j++) expect(cmp(out[i], out[j])).toBeLessThanOrEqual(0);
  });

  it("gives one answer for a row whose browser estimate straddles two server scores", () => {
    // The case above cannot produce a cycle: its estimates do not sit between the server scores, so the old comparator
    // still agreed with itself. This one does. A scored pair is compared on server scores and a mixed pair on browser
    // estimates, so with an estimate between the two server scores the relation closes a loop - x beats y (server),
    // y beats u (estimate), u beats x (estimate). Before the fix the answer depended on the input order, which is how a
    // card ends up printed below a lower-scored one.
    const now = Date.now();
    const x: any = { id: "x", title: "Commercial Counsel", matchScore: 90, salary: "", location: "Delhi", remote: false, postedAt: recent };
    const y: any = { id: "y", title: "Backend Engineer", matchScore: 80, salary: "$200k", location: "Remote", remote: true, postedAt: recent };
    const u: any = { id: "u", title: "Data Analyst", salary: "$90k", location: "Remote", remote: true, postedAt: new Date(now - 40 * 864e5).toISOString() };
    const local = (r: any) => computeRecommendedRankingScore(r, null, null, now);
    // The premise, asserted so the construction cannot quietly stop being a cycle.
    expect(local(x)).toBeLessThan(local(u));
    expect(local(u)).toBeLessThan(local(y));
    expect(x.matchScore).toBeGreaterThan(y.matchScore);

    const cmp = (a: any, b: any) => compareByRecommendedRanking(a, b, null, null, now);
    const orders = [[x, y, u], [y, u, x], [u, x, y], [y, x, u], [u, y, x]];
    for (const order of orders) {
      expect([...order].sort(cmp).map((r) => r.id)).toEqual(["x", "y", "u"]);
    }
    // And the sorted output is a total order, pair by pair.
    const out = [...orders[0]].sort(cmp);
    for (let i = 0; i < out.length; i++) for (let j = i + 1; j < out.length; j++) expect(cmp(out[i], out[j])).toBeLessThanOrEqual(0);
  });

  it("resume users are scored by the shared scorer with their resume as the profile", () => {
    const candidate: any = {
      headline: "Backend developer",
      skills: ["Go", "PostgreSQL"],
      experience: [{ id: "1", company: "X", role: "Backend Engineer", startDate: "", endDate: "", bullets: [] }],
      education: [],
      certifications: [],
      name: "",
      email: "",
      phone: "",
      summary: "",
      updatedAt: "",
    };
    const answers = answersFromCandidate(candidate, null);
    expect(answers.roles).toEqual(["Backend Engineer"]);
    // The invariant is what the card prints, not the raw number (owner, 15 Dec): a row that shares nothing with the resume
    // still lands on the display floor rather than reading as a real match. The raw score moved below 30 when unmeasured
    // parts stopped being renormalised away, so the anchor is the displayed value, which is the thing he ruled on.
    expect(remapMatchScore(scoreJobRecommendation(remoteJob("c", "Commercial Counsel", "engineering"), answers).score)).toBeGreaterThanOrEqual(50);
    expect(scoreJobRecommendation(remoteJob("b", "Senior Backend Engineer", "engineering"), answers).score).toBeGreaterThan(0);
    // Saved target roles win over the resume title
    expect(answersFromCandidate(candidate, { roles: ["Data Engineer"] }).roles).toEqual(["Data Engineer"]);
  });

  it("explanation views carry the shared score and its grade", () => {
    const fit = computeFitDiagnostics(
      { skills: ["Go"], experience: [], education: [], certifications: [], name: "", email: "", phone: "", headline: "", summary: "", updatedAt: "", confirmedAt: "x" } as any,
      { title: "Backend Engineer", skills: ["Go"] }
    );
    const shared = withSharedScore(fit, 78);
    expect(shared.score).toBe(78);
    expect(shared.scoreGrade).toBe("high");
    expect(shared.matchedSkills).toEqual(fit.matchedSkills);
    expect(withSharedScore(fit, 40).scoreGrade).toBe("moderate");
  });
});
