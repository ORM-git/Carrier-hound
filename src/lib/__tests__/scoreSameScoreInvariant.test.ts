import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { scoreInputRevision } from "@/lib/matcher/scoring";
import { reconcileFeedWithDetail } from "@/lib/matcher/scoreCache";
import { scoreJobRecommendation, withFeedScore, type OnboardingAnswers } from "@/lib/jobs/recommendations";
import { sharedDisplayScore } from "@/lib/jobs/displayScore";

/**
 * Row 43 same-score invariant harness (fixtures only; the scorer is read, never changed).
 * Fills what #756/#759/#812/#869/#753 leave open:
 *  - card path vs detail path over a job x profile x tier x instant grid, with explanation inputs (breakdown + reasons);
 *  - soundness of the revision: equal revision => equal score and explanation, swept hourly across every recency tier;
 *  - changed-revision path with a salary-period revision and a recency-tier crossing at once;
 *  - negative controls: every changed scoring input must change the score for some fixture profile.
 */

const H = 3600e3;
const T0 = Date.parse("2026-11-20T00:00:00Z");

// Wall clock far from every instant under test: a path that reads Date.now() instead of the passed instant diverges.
beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.parse("2031-06-01T00:00:00Z"));
});
afterAll(() => vi.useRealTimers());
const mem = new Map<string, string>();
beforeEach(() => {
  mem.clear();
  (globalThis as any).localStorage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v),
    removeItem: (k: string) => void mem.delete(k),
  };
});

type Row = Record<string, unknown>;
const JOBS: Record<string, Row> = {
  frontendRemoteUS: {
    id: "j-fe", title: "Frontend Engineer", location: "Remote", remote: true, remote_scope: "worldwide", remote_eligibility: null,
    job_type: "full-time", category: "software", country: "United States", country_code: "US", posted_at: "2026-11-20T00:00:00Z",
    created_at: "2026-11-01T00:00:00Z", first_seen_at: "2026-11-01T00:00:00Z",
    description: "React TypeScript design systems", skills: ["React", "TypeScript"], salary_text: null,
    salary_min: 4000, salary_max: 5000, currency: "USD", salary_period: "monthly",
  },
  backendBangalore: {
    id: "j-be", title: "Senior Backend Engineer", location: "Bengaluru, Karnataka", remote: false, remote_scope: "onsite", remote_eligibility: null,
    job_type: "full-time", category: "software", country: "India", country_code: "IN", posted_at: "2026-11-19T12:00:00Z",
    description: "Go Kubernetes Postgres", skills: ["Go", "Kubernetes"], salary_text: "₹30L - ₹45L",
    salary_min: 3000000, salary_max: 4500000, currency: "INR", salary_period: "yearly",
  },
  analystLondonContract: {
    id: "j-da", title: "Data Analyst", location: "London, UK", remote: false, remote_scope: "hybrid", remote_eligibility: null,
    job_type: "contract", category: "data", country: "United Kingdom", country_code: "GB", posted_at: "2026-11-01T00:00:00Z",
    description: "SQL Python Tableau", skills: ["SQL", "Python"], salary_text: null,
    salary_min: null, salary_max: null, currency: null, salary_period: null,
  },
};
const PROFILES: Record<string, OnboardingAnswers> = {
  remoteFrontendUSD: { roles: ["Frontend Engineer"], experienceLevel: "mid", remotePreference: "remote", locations: ["United States"], employmentTypes: ["full-time"], minSalary: 50000, salaryCurrency: "USD", country: "United States", countryCode: "US" },
  indiaBackend: { roles: ["Backend Engineer"], experienceLevel: "senior", remotePreference: "onsite", locations: ["India"], employmentTypes: ["full-time"], country: "India", countryCode: "IN" },
  entryData: { roles: ["Data Analyst"], experienceLevel: "entry", locations: ["United Kingdom"], employmentTypes: ["contract"], categories: ["data"] },
};

// Card = the lean list row (the Free list select has no paid columns); detail = the full single-job row with extra
// columns the scorer never reads. Same instant for score and revision, as every route stamps them (#759).
const LIST_COLUMNS = ["id", "title", "location", "remote", "remote_scope", "remote_eligibility", "job_type", "first_seen_at", "posted_at", "created_at", "category", "country", "country_code"];
const PAID_COLUMNS = ["description", "skills", "salary_text", "salary_min", "salary_max", "currency", "salary_period"];
const cardRow = (r: Row, isPro: boolean) => Object.fromEntries(Object.entries(r).filter(([k]) => LIST_COLUMNS.includes(k) || (isPro && PAID_COLUMNS.includes(k))));
const detailRow = (r: Row) => ({ ...r, company: "Fixture Co", apply_url: "https://example.test/apply", status: "active", is_active: true, logo_url: null });

const stamp = (r: Row, a: OnboardingAnswers, isPro: boolean, now: number) => ({
  matchScore: sharedDisplayScore(r, a, isPro, now),
  scoreRevision: scoreInputRevision(r, isPro, now),
});
// Explanation inputs: the same scorer call sharedDisplayScore makes, including the Free paid-field strip.
const explain = (r: Row, a: OnboardingAnswers, isPro: boolean, now: number) => {
  const input = isPro ? r : { ...r, description: undefined, skills: undefined, salary_text: undefined, salary_min: undefined, salary_max: undefined, currency: undefined };
  const { breakdown, reasons } = scoreJobRecommendation(input as any, a, now);
  return { breakdown, reasons };
};

const INSTANTS = [0, 23, 25, 100, 169, 400, 721, 2000].map((h) => T0 + h * H);
const GRID = Object.entries(JOBS).flatMap(([jn, j]) => Object.entries(PROFILES).flatMap(([pn, p]) =>
  [true, false].flatMap((isPro) => INSTANTS.map((now) => ({ name: `${jn} x ${pn} ${isPro ? "Pro" : "Free"} @${(now - T0) / H}h`, j, p, isPro, now })))));

describe("row 43: card path and detail path give one score and one explanation", () => {
  it("fixture grid really varies (guards against a degenerate all-equal grid)", () => {
    const scores = new Set(GRID.map((g) => stamp(cardRow(g.j, g.isPro), g.p, g.isPro, g.now).matchScore));
    expect(scores.size).toBeGreaterThanOrEqual(6);
  });

  it.each(GRID.map((g) => [g.name, g] as const))("%s", (_n, g) => {
    const card = cardRow(g.j, g.isPro), detail = detailRow(g.j);
    expect(stamp(card, g.p, g.isPro, g.now)).toEqual(stamp(detail, g.p, g.isPro, g.now));
    expect(explain(card, g.p, g.isPro, g.now)).toEqual(explain(detail, g.p, g.isPro, g.now));
    // The detail then adopts the feed score only through the shared revision, and it is the same number.
    const fed = { id: g.j.id as string, ...stamp(card, g.p, g.isPro, g.now) };
    expect(withFeedScore({ id: fed.id, ...stamp(detail, g.p, g.isPro, g.now), matchScore: undefined }, [fed]).matchScore).toBe(fed.matchScore);
  });
});

describe("row 43: equal revision implies equal score and explanation (hourly sweep across every recency tier)", () => {
  it.each(Object.entries(JOBS).flatMap(([jn, j]) => Object.entries(PROFILES).flatMap(([pn, p]) => [true, false].map((isPro) => [`${jn} x ${pn} ${isPro ? "Pro" : "Free"}`, j, p, isPro] as const))))(
    "%s", (_n, j, p, isPro) => {
      const seen = new Map<string, string>();
      let revisions = 0;
      for (let h = -48; h <= 24 * 45; h++) {
        const now = Date.parse(j.posted_at as string) + h * H;
        const rev = scoreInputRevision(j, isPro, now);
        const out = JSON.stringify([sharedDisplayScore(j, p, isPro, now), explain(j, p, isPro, now)]);
        if (!seen.has(rev)) { seen.set(rev, out); revisions++; }
        else expect(out, `${rev} at ${h}h`).toBe(seen.get(rev));
      }
      // 5/3/1/0 recency points: at least the four tiers were visited.
      expect(revisions).toBeGreaterThanOrEqual(4);
    });
});

describe("row 43: changed-revision path (salary-period revision and recency-tier crossing at once)", () => {
  // Roles + salary floor only: stays below the 99 display clamp, so the recency points are visible in the score.
  const p: OnboardingAnswers = { roles: ["Frontend Engineer"], minSalary: 50000, salaryCurrency: "USD" };
  const feedAt = T0 + 20 * H; // tier 5
  const detailAt = T0 + 30 * H; // tier 3
  const before = JOBS.frontendRemoteUS; // 5000 monthly = 60000/yr: passes the 50000 floor
  const after: Row = { ...before, salary_period: "yearly" }; // 5000/yr: fails the floor

  it("both revisions really change the score (no silent no-op fixture)", () => {
    expect(sharedDisplayScore(before, p, true, feedAt)).not.toBe(sharedDisplayScore(after, p, true, feedAt));
    expect(sharedDisplayScore(before, p, true, feedAt)).not.toBe(sharedDisplayScore(before, p, true, detailAt));
  });

  it("the stale feed score is never adopted, the reconciled card equals the fresh detail, and a refetched card agrees", () => {
    const feed = [{ id: before.id as string, ...stamp(cardRow(before, true), p, true, feedAt) }];
    const fresh = { id: after.id as string, ...stamp(detailRow(after), p, true, detailAt) };
    expect(fresh.scoreRevision).not.toBe(feed[0].scoreRevision);
    expect(withFeedScore({ ...fresh, matchScore: undefined }, feed).matchScore).toBeUndefined();
    const [reconciled] = reconcileFeedWithDetail(feed, fresh);
    expect(reconciled).toMatchObject({ matchScore: fresh.matchScore, scoreRevision: fresh.scoreRevision });
    expect(stamp(cardRow(after, true), p, true, detailAt)).toEqual({ matchScore: fresh.matchScore, scoreRevision: fresh.scoreRevision });
    expect(explain(cardRow(after, true), p, true, detailAt)).toEqual(explain(detailRow(after), p, true, detailAt));
  });

  it("a revision that changes without a score change still converges (over-invalidation is allowed, never a stale number)", () => {
    const q = PROFILES.entryData; // the US remote job scores the same for this profile across the period change
    const feed = [{ id: before.id as string, ...stamp(before, q, true, feedAt) }];
    const fresh = { id: after.id as string, ...stamp(after, q, true, feedAt) };
    expect(fresh.scoreRevision).not.toBe(feed[0].scoreRevision);
    expect(reconcileFeedWithDetail(feed, fresh)[0].matchScore).toBe(fresh.matchScore);
  });

  it("reference-time consistency: score at one instant with a revision from another is detectable drift", () => {
    // Negative control for #759: mixing instants across a tier boundary yields a pair the revision cannot vouch for.
    const mixed = { matchScore: sharedDisplayScore(before, p, true, detailAt), scoreRevision: scoreInputRevision(before, true, feedAt) };
    const honest = stamp(before, p, true, feedAt);
    expect(mixed.scoreRevision).toBe(honest.scoreRevision);
    expect(mixed.matchScore).not.toBe(honest.matchScore);
  });
});

describe("row 43 negative controls: a changed input MUST change the score", () => {
  const now = T0 + 2 * H;
  // Each mutation must move the shared score for at least one fixture (job, profile), and move the revision with it.
  const MUTATIONS: [string, string, Row][] = [
    ["title (seniority)", "frontendRemoteUS", { title: "Director of Frontend Engineering" }],
    ["title (role)", "frontendRemoteUS", { title: "Sales Manager" }],
    ["location / remote", "frontendRemoteUS", { remote: false, remote_scope: "onsite", location: "Berlin, Germany", country_code: "DE" }],
    ["country_code", "backendBangalore", { country_code: "DE" }],
    ["job_type", "analystLondonContract", { job_type: "full-time" }],
    ["category", "analystLondonContract", { category: "marketing", title: "Analyst" }],
    ["posted_at (recency tier)", "frontendRemoteUS", { posted_at: "2026-10-01T00:00:00Z" }],
    ["salary_period (paid)", "frontendRemoteUS", { salary_period: "yearly" }],
    ["salary_max (paid)", "frontendRemoteUS", { salary_min: 100, salary_max: 200, salary_period: "yearly" }],
    ["currency (paid)", "frontendRemoteUS", { currency: "INR" }],
  ];
  it.each(MUTATIONS)("%s", (_n, jobName, change) => {
    const j = JOBS[jobName], m = { ...j, ...change };
    const moved = Object.values(PROFILES).filter((p) => sharedDisplayScore(j, p, true, now) !== sharedDisplayScore(m, p, true, now));
    expect(moved.length).toBeGreaterThan(0);
    expect(scoreInputRevision(m, true, now)).not.toBe(scoreInputRevision(j, true, now));
  });

  // FINDING (reported, not fixed: needs a scorer/revision change, out of scope for this test-only pack). The scorer's
  // region match and eligibility read jobs.country, every jobs route selects it, but SCORE_INPUT_COLUMNS omits it.
  // A country-only update changes the score under the same revision, so a stale feed or cached score is reused.
  // it.fails keeps CI green today and flips red the day the revision covers `country`; then make it a plain it.
  it("FINDING precondition: a country-only change really moves the score (so the it.fails below fails for the right reason)", () => {
    const a: OnboardingAnswers = { roles: ["Backend Engineer"], locations: ["India"], country: "India", countryCode: "IN" };
    const j = { id: "j-c", title: "Backend Engineer", location: "Remote", remote: true, remote_scope: "worldwide", job_type: "full-time", category: "software", country: "India", country_code: null, posted_at: "2026-11-19T12:00:00Z" };
    expect(sharedDisplayScore({ ...j, country: null }, a, true, now)).not.toBe(sharedDisplayScore(j, a, true, now));
    expect(scoreInputRevision({ ...j, country: null }, true, now)).toBe(scoreInputRevision(j, true, now));
  });

  it.fails("FINDING: a country-only change moves the score but keeps the revision", () => {
    const a: OnboardingAnswers = { roles: ["Backend Engineer"], locations: ["India"], country: "India", countryCode: "IN" };
    for (const scope of ["worldwide", "country"]) {
      const j = { id: "j-c", title: "Backend Engineer", location: "Remote", remote: true, remote_scope: scope, job_type: "full-time", category: "software", country: "India", country_code: null, posted_at: "2026-11-19T12:00:00Z" };
      const m = { ...j, country: null };
      expect(sharedDisplayScore(m, a, true, now)).not.toBe(sharedDisplayScore(j, a, true, now)); // 55 -> 45, 0 -> 45 today
      expect(scoreInputRevision(m, true, now)).not.toBe(scoreInputRevision(j, true, now)); // fails today: same revision
    }
  });

  it("an unread column (company, apply_url, logo) changes neither score nor revision", () => {
    const j = JOBS.frontendRemoteUS, m = { ...j, company: "Other", apply_url: "https://other.test", logo_url: "x.png" };
    for (const p of Object.values(PROFILES)) expect(sharedDisplayScore(m, p, true, now)).toBe(sharedDisplayScore(j, p, true, now));
    expect(scoreInputRevision(m, true, now)).toBe(scoreInputRevision(j, true, now));
  });
});
