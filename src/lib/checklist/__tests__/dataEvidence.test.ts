// Checklist data evidence bundle, synthetic fixtures only. Results do NOT show live production coverage.
import { describe, expect, it } from "vitest";
import registry from "../../../../data/ats-company-registry.json";
import {
  applicantCount, canonicalVacancies, companyFact, companyProfileFields, CONTRACT_VERSION, dailyMetrics, deletionAndRepost, educationLanguage,
  hiddenJobSemantics, identityDecision, leadershipOrNews, logoDecision, occupationVsIndustry, providerSourceDestination, remoteConstraints,
  resolveClaims, seniorityAndYears, type Claim, type SourceRef,
} from "@/lib/checklist/dataEvidence";

const SUPA = "https://proj.supabase.co";
const ref = (o: Partial<SourceRef> = {}): SourceRef => ({ source: "greenhouse", sourceRowId: "row-1", observedAt: "2026-11-30T00:00:00Z", mappingVersion: "m1", ...o });
const c = <T,>(field: string, value: T, o: Partial<SourceRef> = {}, span?: string): Claim<T> => ({ ref: ref(o), field, value, ...(span ? { span } : {}) });
const FRESH = { now: "2026-11-30T00:00:00Z", maxAgeMs: 30 * 86_400_000 };

describe("checklist data evidence bundle", () => {
  it("1. missing evidence is unknown with a reason, for every field family", () => {
    const results = [
      occupationVsIndustry([]).occupation, seniorityAndYears(ref(), {}).seniority, seniorityAndYears(ref(), {}).years,
      educationLanguage([]).educationRequired, educationLanguage([]).languagePreferred, companyFact("headquarters", [], FRESH),
      applicantCount({ source: "x", schemaVersion: "1", definesApplicantCount: true, definesHiddenJobs: false }, []),
      leadershipOrNews("leadership", [], FRESH),
    ];
    for (const r of results) expect(r).toMatchObject({ contractVersion: CONTRACT_VERSION, state: "unknown", reason: expect.any(String) });
    // A claim with an incomplete source reference is not evidence.
    expect(resolveClaims("15", "occupation", [c("occupation", "Software Developers", { sourceRowId: "" })]).state).toBe("unknown");
  });

  it("2. conflicting source values are conflicting and keep every claim", () => {
    const claims = [c("employee_range", "51-200"), c("employee_range", "201-500", { source: "lever", sourceRowId: "row-9" })];
    const r = companyProfileFields(claims).employeeRange;
    expect(r).toMatchObject({ state: "conflicting", evidence: claims });
    expect(r.value).toBeUndefined();
    expect(resolveClaims("19", "allowed_countries", [c("allowed_countries", ["US", "CA"]), c("allowed_countries", ["CA", "US"], { source: "lever" })]).state).toBe("present");
  });

  it("3. employer industry never becomes occupation", () => {
    const r = occupationVsIndustry([c("employer_industry", "Fintech")]);
    expect(r.occupation.state).toBe("unknown");
    expect(r.employerIndustry).toMatchObject({ state: "present", value: "Fintech" });
  });

  it("4. title words alone do not create years bounds", () => {
    expect(seniorityAndYears(ref(), { title: "Senior Engineer, 10+ years of experience required", description: "Join our team." }).years.state).toBe("unknown");
    const r = seniorityAndYears(ref(), { title: "Engineer", description: "Requirements:\n- 3+ years of experience with Go" });
    expect(r.years).toMatchObject({ state: "present", value: { min_experience_years: 3 }, evidence: [{ field: "description", span: expect.stringContaining("3+ years") }] });
    expect(seniorityAndYears(ref(), { title: "Senior Engineer" }).seniority.state).toBe("unknown");
  });

  it("5. allowed countries and timezones stay structured and separate from location text", () => {
    const r = remoteConstraints([c("allowed_countries", ["US"]), c("timezone_constraints", ["UTC-5..UTC-8"])], "Remote - Anywhere in the Americas");
    expect(r.allowedCountries.value).toEqual(["US"]);
    expect(r.timezones.value).toEqual(["UTC-5..UTC-8"]);
    expect(r.locationText).toBe("Remote - Anywhere in the Americas");
    expect(remoteConstraints([], "Remote - United States").allowedCountries.state).toBe("unknown");
  });

  it("6. multi-location vacancies dedupe deterministically without merging source identities", () => {
    const L = (rowId: string, o: Partial<Parameters<typeof canonicalVacancies>[0][number]> = {}) => ({
      rowId, source: "greenhouse", sourceJobId: rowId, employerKey: "company:acme", normalizedTitle: "Backend Engineer", locationText: "London",
      locationKey: "london", workModel: "onsite", isActive: true, status: "active", postedAt: null, firstSeenAt: `2026-11-25T00:00:0${rowId.length}Z`,
      lastSeenAt: null, applyUrl: null, ...o });
    const policy = { policyVersion: "p", ambiguousLocationKeys: [], ambiguousTitles: [] };
    const rows = [L("a"), L("bb", { locationKey: "berlin" }), L("ccc", { source: "lever" })];
    const r = canonicalVacancies(rows, policy);
    expect(r.vacancies[0].locations.map((e) => [e.locationKey, e.row.rowId])).toEqual([["london", "a"], ["berlin", "bb"]]);
    expect(r.crossBoardDuplicates.map((d) => d.row.rowId)).toEqual(["ccc"]);
    expect(canonicalVacancies([...rows].reverse(), policy).vacancies).toEqual(r.vacancies);
    expect(canonicalVacancies(rows, undefined).state).toBe("blocked");
  });

  it("7. required and preferred education/language stay separate", () => {
    const r = educationLanguage([
      c("requirements", { kind: "education" as const, bucket: "required" as const, level: "bachelor" }, {}, "Bachelor's degree in CS"),
      c("preferred", { kind: "education" as const, bucket: "preferred" as const, level: "master" }, {}, "Master's preferred"),
      c("languages", { kind: "language" as const, bucket: "required" as const, level: "German C1" }),
    ]);
    expect(r.educationRequired.value).toMatchObject({ level: "bachelor" });
    expect(r.educationPreferred.value).toMatchObject({ level: "master" });
    expect(r.languageRequired.state).toBe("unknown"); // no source span
  });

  it("8. stale company facts are stale and not refreshed", () => {
    const old = [c("headquarters", "Berlin", { observedAt: "2026-01-01T00:00:00Z" })];
    expect(companyFact("headquarters", old, FRESH)).toMatchObject({ state: "stale", value: "Berlin", evidence: old });
    expect(companyFact("headquarters", old, { now: "", maxAgeMs: 1 }).state).toBe("blocked");
    const news = [c("company_news", "Opened Pune office", { observedAt: "2026-11-29T00:00:00Z" }, "https://example.invalid/press/1")];
    expect(leadershipOrNews("company_news", news, FRESH).state).toBe("present");
    expect(leadershipOrNews("company_news", [{ ...news[0], span: undefined }], FRESH).state).toBe("unknown");
  });

  it("9. aggregator destinations stay aggregator / URL-only, never direct-employer verified", () => {
    const agg = providerSourceDestination({ providerClaims: [], sourceClaims: [c("source", "adzuna")], applyUrl: "https://www.adzuna.com/details/1" });
    expect(agg.destination).toMatchObject({ kind: "aggregator_platform", verification: "url_only", directEmployerVerified: false });
    // Even a registry-backed employer board URL is URL-only evidence, not direct-employer verification.
    const token = (registry as Array<{ ats: string; token: string }>).find((e) => e.ats === "greenhouse")!.token;
    const ats = providerSourceDestination({ providerClaims: [], sourceClaims: [], applyUrl: `https://boards.greenhouse.io/${token}/jobs/1` });
    expect(ats.destination).toMatchObject({ kind: "employer_board", verification: "url_only", directEmployerVerified: false });
    expect(ats.provider.state).toBe("unknown");
  });

  it("10. fetch, arrival, update, repost and canonical-new are separate daily metrics", () => {
    const W = { startInclusive: "2026-11-30T00:00:00Z", endExclusive: "2026-12-01T00:00:00Z" };
    const row = (id: string, createdAt: string, canonicalKey: string, o = {}) => ({ id, sourceId: "gh", sourceJobId: id, createdAt, isActive: true, status: "active", canonicalKey, ...o });
    const rows = [row("old", "2026-11-29T00:00:00Z", "k-old"), row("new", "2026-11-30T01:00:00Z", "k-new"),
      row("exp", "2026-11-01T00:00:00Z", "k-re", { isActive: false, status: "expired" }), row("re", "2026-11-30T02:00:00Z", "k-re")];
    const obs = ["old", "old", "new", "re"].map((id) => ({ sourceId: "gh", sourceJobId: id, seenAt: "2026-11-30T03:00:00Z" }));
    expect(dailyMetrics(rows, obs, W)).toEqual({ fetchObservations: 4, sourceRowArrivals: 2, updates: 2, canonicalNew: 1, crossBoardDuplicates: 0, reposts: 1, retainedTodayDisplay: 2 });
  });

  it("11. advisory similarity never merges without authoritative identity", () => {
    expect(identityDecision({ id: "a", authoritativeKey: null }, { id: "b", authoritativeKey: "c:1" }, 0.99).decision).toBe("review_candidate");
    expect(identityDecision({ id: "a", authoritativeKey: "c:1" }, { id: "b", authoritativeKey: "c:2" }, 0.99).decision).toBe("different_identity");
    expect(identityDecision({ id: "a", authoritativeKey: "c:1" }, { id: "b", authoritativeKey: "c:1" }, 0.1).decision).toBe("same_identity");
  });

  it("row 35: deletion and repost need event history", () => {
    const e = (kind: "seen" | "removed" | "reposted", at: string) => ({ kind, at, ref: ref() });
    expect(deletionAndRepost([e("removed", "2026-11-01T00:00:00Z")]).deletion.state).toBe("unknown");
    const r = deletionAndRepost([e("seen", "2026-11-01T00:00:00Z"), e("removed", "2026-11-05T00:00:00Z"), e("reposted", "2026-11-09T00:00:00Z")]);
    expect([r.deletion.state, r.repost.state, r.repost.value]).toEqual(["present", "present", "2026-11-09T00:00:00Z"]);
  });

  it("row 44: ATS/aggregator hosts never become logo evidence", () => {
    expect(logoDecision({ storedLogoUrl: `${SUPA}/storage/v1/object/public/company-logos/0e8f6c1a-1111-4222-8333-444455556666.png` }, SUPA).decision).toBe("hosted_logo");
    expect(logoDecision({ companyDomain: "acme.com" }, SUPA).decision).toBe("employer_domain");
    for (const companyDomain of ["boards.greenhouse.io", "jobs.lever.co", "www.adzuna.com"]) expect(logoDecision({ companyDomain }, SUPA).decision).toBe("hide");
    expect(logoDecision({ storedLogoUrl: "https://boards.greenhouse.io/logo.png" }, SUPA).decision).toBe("hide");
  });

  it("row 85: allowlisted fields resolve; Crunchbase and proprietary verification stay blocked unless sourced", () => {
    const r = companyProfileFields([c("company_url", "https://acme.com"), c("founded_year", 2015), c("founded_year_text", "est. 2015")]);
    expect([r.companyUrl.state, r.foundedYear.value, r.crunchbaseUrl.state, r.proprietaryVerification.state]).toEqual(["present", 2015, "blocked", "blocked"]);
    expect(companyProfileFields([c("founded_year", "2015")]).foundedYear.state).toBe("unknown");
  });
});

describe("12. negative controls", () => {
  it("company size, logo host, competitor wording, hidden-job labels or marketing copy never create counts, recruiters or direct proof", () => {
    const noise = [c("employee_range", "10,000+"), c("marketing", "Over 200 applicants! Hidden job - insider referral"), c("competitor_label", "Be an early applicant")];
    expect(applicantCount(null, noise).state).toBe("unknown");
    // Even an applicant_count claim is unknown when the source schema does not define the field.
    expect(applicantCount(null, [c("applicant_count", 120)]).state).toBe("unknown");
    expect(applicantCount({ source: "x", schemaVersion: "1", definesApplicantCount: true, definesHiddenJobs: false }, noise).state).toBe("unknown");
    expect(hiddenJobSemantics({ source: "x", schemaVersion: "1", definesApplicantCount: false, definesHiddenJobs: false }).state).toBe("unknown");
    expect(occupationVsIndustry(noise).occupation.state).toBe("unknown");
    expect(providerSourceDestination({ providerClaims: noise, sourceClaims: noise, applyUrl: "https://www.linkedin.com/jobs/view/1" }).destination.directEmployerVerified).toBe(false);
    expect(logoDecision({ companyDomain: "www.indeed.com", candidateLogoUrl: "https://www.indeed.com/logo.png" }, SUPA).decision).toBe("hide");
  });
});
