/**
 * Job/company data evidence bundle (checklist rows 15, 16, 19, 20, 28, 30, 31, 35, 37, 39, 44, 79, 85, 86). Pure and
 * UNWIRED: nothing imports it; it writes, fetches, enriches and renders nothing.
 *
 * One shared model: callers pass evidence CLAIMS (a sourced value with source identity, source row id, observedAt and
 * mapping version). resolveClaims turns them into present | unknown | conflicting | stale | blocked, keeping every
 * claim. Row functions only decide WHICH claims may count for a field; they never invent values. Staleness needs a
 * caller-supplied now and maxAgeMs; there are no defaults. Fixture results do not show live coverage.
 */
import { computeDailyNewJobsMetrics, type FetchObservation, type JobRow, type MetricWindow } from "@/lib/jobs/dailyNewJobsMetricContract";
import { groupMultiLocationVacancies, type SourceListing } from "@/lib/jobs/multiLocationVacancy";
import { extractYearsEvidence } from "@/lib/jobs/requiredYears";
import { AGGREGATOR_DOMAINS, classifyApplyDestination } from "@/lib/jobs/applyDestination";
import { isAtsHost } from "@/lib/companies/logoResolver";
import { eligibleLogoUrl } from "@/lib/companies/logoEligibility";

export const CONTRACT_VERSION = "checklist-data-evidence-v1";

export type EvidenceState = "present" | "unknown" | "conflicting" | "stale" | "blocked";

export interface SourceRef {
  source: string;
  sourceRowId: string;
  /** Caller-supplied; never "now" from this module. */
  observedAt: string;
  mappingVersion: string;
}

export interface Claim<T = unknown> {
  ref: SourceRef;
  /** Source field name, unchanged. */
  field: string;
  value: T;
  /** Exact source text the value came from, when the field is text-derived. */
  span?: string;
}

export interface RowEvidence<T = unknown> {
  contractVersion: string;
  row: string;
  field: string;
  state: EvidenceState;
  reason: string;
  value?: T;
  evidence: Claim[];
}

export interface Freshness { now: string; maxAgeMs: number }

const str = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const time = (v: unknown) => (str(v) ? Date.parse(v) : NaN);
const empty = (v: unknown) => v === null || v === undefined || (typeof v === "string" && !v.trim()) || (Array.isArray(v) && v.length === 0);
const norm = (v: unknown) => JSON.stringify(Array.isArray(v) ? [...v].map(String).sort() : v);
const refOk = (r: SourceRef | undefined) => !!r && str(r.source) && str(r.sourceRowId) && Number.isFinite(time(r.observedAt)) && str(r.mappingVersion);

const out = <T>(row: string, field: string, state: EvidenceState, reason: string, evidence: Claim[], value?: T): RowEvidence<T> =>
  ({ contractVersion: CONTRACT_VERSION, row, field, state, reason, ...(value === undefined ? {} : { value }), evidence });

/** The one resolution rule every row uses. Claims without a complete source reference or value are not evidence. */
export function resolveClaims<T>(row: string, field: string, claims: Claim<T>[] | null | undefined, opts: { freshness?: Freshness; needsSpan?: boolean } = {}): RowEvidence<T> {
  const all = Array.isArray(claims) ? claims : [];
  const valid = all.filter((c) => refOk(c?.ref) && !empty(c.value) && (!opts.needsSpan || str(c.span)));
  if (valid.length === 0)
    return out(row, field, "unknown", all.length ? `no claim has a complete source reference, value${opts.needsSpan ? " and source span" : ""}` : `no sourced ${field} evidence`, all);
  if (valid.some((c) => norm(c.value) !== norm(valid[0].value))) return out(row, field, "conflicting", "sources disagree; every claim kept, none chosen", valid);
  if (opts.freshness) {
    const now = time(opts.freshness.now);
    if (!Number.isFinite(now) || !(opts.freshness.maxAgeMs > 0)) return out(row, field, "blocked", "freshness policy needs now and maxAgeMs > 0", valid);
    const newest = Math.max(...valid.map((c) => time(c.ref.observedAt)));
    if (now - newest > opts.freshness.maxAgeMs) return out(row, field, "stale", "newest evidence is older than maxAgeMs; not refreshed", valid, valid[0].value);
  }
  return out(row, field, "present", `${valid.length} agreeing source claim(s)`, valid, valid[0].value);
}

const only = (claims: Claim[] | null | undefined, fields: string[]) => (claims ?? []).filter((c) => fields.includes(c?.field));

// Row 15: occupation and employer industry are separate taxonomies; industry claims never reach occupation.
export function occupationVsIndustry(claims: Claim[]) {
  return {
    occupation: resolveClaims("15", "occupation", only(claims, ["occupation", "occupation_code"])),
    employerIndustry: resolveClaims("15", "employer_industry", only(claims, ["employer_industry"])),
  };
}

// Row 16: seniority from explicit source fields only; years from stated description spans only, never the title.
export function seniorityAndYears(ref: SourceRef, input: { description?: string | null; title?: string | null; seniorityClaims?: Claim[] }) {
  const { bounds, evidence } = extractYearsEvidence(input.description ?? null);
  const spans = evidence.filter((e) => e.status === "requirement").map((e) => e.text);
  const yearsClaims: Claim[] = bounds ? [{ ref, field: "description", value: bounds, span: spans.join(" | ") || undefined }] : [];
  return {
    seniority: resolveClaims("16", "seniority_level", only(input.seniorityClaims, ["seniority", "seniority_level", "experience_level"])),
    years: resolveClaims("16", "years_bounds", yearsClaims, { needsSpan: true }),
  };
}

// Row 19: structured remote countries / timezones; free-text location is carried, never parsed here.
export function remoteConstraints(claims: Claim[], locationText: string | null) {
  return {
    allowedCountries: resolveClaims("19", "allowed_countries", only(claims, ["allowed_countries"])),
    timezones: resolveClaims("19", "timezone_constraints", only(claims, ["timezone_constraints"])),
    locationText,
  };
}

// Row 20: canonical vacancy with child locations, via the merged row 20 contract.
export function canonicalVacancies(rows: SourceListing[], policy: unknown) {
  const r = groupMultiLocationVacancies(rows, policy);
  if (r.status === "invalid") return { ...r, state: "blocked" as EvidenceState };
  return { ...r, state: (r.unknown.length ? "conflicting" : "present") as EvidenceState };
}

// Row 28: education/language, kept per required vs preferred bucket, each needing a source span.
export function educationLanguage(claims: Claim<{ kind: "education" | "language"; bucket: "required" | "preferred"; level: string }>[]) {
  const pick = (kind: string, bucket: string) => (claims ?? []).filter((c) => c?.value?.kind === kind && c.value.bucket === bucket);
  return {
    educationRequired: resolveClaims("28", "education_required", pick("education", "required"), { needsSpan: true }),
    educationPreferred: resolveClaims("28", "education_preferred", pick("education", "preferred"), { needsSpan: true }),
    languageRequired: resolveClaims("28", "language_required", pick("language", "required"), { needsSpan: true }),
    languagePreferred: resolveClaims("28", "language_preferred", pick("language", "preferred"), { needsSpan: true }),
  };
}

// Row 30 / 31: employer facts and leadership/news. Stale is reported, never refreshed. News needs a source URL span.
export function companyFact(factType: string, claims: Claim[], freshness: Freshness) {
  return resolveClaims("30", factType, only(claims, [factType]), { freshness });
}
export function leadershipOrNews(kind: "leadership" | "company_news", claims: Claim[], freshness: Freshness) {
  return resolveClaims("31", kind, only(claims, [kind]), { freshness, needsSpan: true });
}

// Row 35 / 86: applicant counts and hidden-job semantics only from a source schema that defines them.
export interface SourceSchema { source: string; schemaVersion: string; definesApplicantCount: boolean; definesHiddenJobs: boolean }
export function applicantCount(schema: SourceSchema | null | undefined, claims: Claim[]) {
  if (!schema?.definesApplicantCount) return out("35/86", "applicant_count", "unknown", "source schema does not define an applicant count", claims ?? []);
  return resolveClaims("35/86", "applicant_count", only(claims, ["applicant_count"]).filter((c) => Number.isSafeInteger(c.value) && (c.value as number) >= 0));
}
export function hiddenJobSemantics(schema: SourceSchema | null | undefined) {
  return schema?.definesHiddenJobs
    ? out("86", "hidden_job", "present", `defined by ${schema.source} schema ${schema.schemaVersion}`, [])
    : out("86", "hidden_job", "unknown", "no source schema defines hidden jobs", []);
}

export interface LifecycleEvent { kind: "seen" | "removed" | "reposted"; at: string; ref: SourceRef }
/** Deletion/repost need event history: a removal after a sighting, a repost after a removal. */
export function deletionAndRepost(events: LifecycleEvent[]) {
  const ev = (events ?? []).filter((e) => refOk(e?.ref) && Number.isFinite(time(e.at))).sort((a, b) => time(a.at) - time(b.at));
  const asClaims = (es: LifecycleEvent[]): Claim[] => es.map((e) => ({ ref: e.ref, field: e.kind, value: e.at }));
  const firstSeen = ev.find((e) => e.kind === "seen");
  const removed = ev.filter((e) => e.kind === "removed" && firstSeen && time(e.at) > time(firstSeen.at));
  const reposted = ev.filter((e) => e.kind === "reposted" && removed.some((r) => time(e.at) > time(r.at)));
  return {
    deletion: removed.length ? out("35", "deletion", "present", "removal observed after a sighting", asClaims([firstSeen!, ...removed]), removed[0].at)
      : out("35", "deletion", "unknown", "no removal event after a sighting", asClaims(ev)),
    repost: reposted.length ? out("35", "repost", "present", "repost observed after a removal", asClaims([...removed, ...reposted]), reposted[0].at)
      : out("35", "repost", "unknown", "no repost event after a removal", asClaims(ev)),
  };
}

// Row 37: provider, source and destination are three separate facts. A URL labels its host only.
export function providerSourceDestination(input: { providerClaims: Claim[]; sourceClaims: Claim[]; applyUrl: string | null }) {
  const d = classifyApplyDestination(input.applyUrl);
  return {
    provider: resolveClaims("37", "provider", input.providerClaims),
    source: resolveClaims("37", "source", input.sourceClaims),
    destination: { kind: d.kind, domain: d.domain, verification: "url_only" as const, directEmployerVerified: false as const },
  };
}

// Row 39: the merged row 39 metric, plus canonical-new as its own count.
export function dailyMetrics(rows: JobRow[], observations: FetchObservation[], window: MetricWindow) {
  const m = computeDailyNewJobsMetrics(rows, observations, window);
  const inWindow = (iso: string) => Date.parse(iso) >= Date.parse(window.startInclusive) && Date.parse(iso) < Date.parse(window.endExclusive);
  return {
    fetchObservations: m.fetchObservations,
    /** Every new source row (active or not) created in the window. */
    sourceRowArrivals: rows.filter((r) => inWindow(r.createdAt)).length,
    updates: m.updates,
    /** First row ever for its canonical role (row 39 retained arrival). */
    canonicalNew: m.retainedArrivals,
    crossBoardDuplicates: m.crossBoardDuplicates,
    reposts: m.reposts,
    /** What the current retained-today display counts (active rows created in the window). */
    retainedTodayDisplay: m.visibleListingsCreated,
  };
}

// Row 44: settled policy. A hosted logo or a real employer domain is a logo source; ATS/aggregator hosts never are.
const hostOf = (v: string) => { try { return new URL(/^https?:\/\//.test(v) ? v : `https://${v}`).hostname.toLowerCase(); } catch { return ""; } };
const isAggregator = (h: string) => AGGREGATOR_DOMAINS.some((d) => h === d || h.endsWith(`.${d}`));
export function logoDecision(input: { storedLogoUrl?: string | null; companyDomain?: string | null; candidateLogoUrl?: string | null }, supabaseUrl: string) {
  if (eligibleLogoUrl(input.storedLogoUrl, supabaseUrl)) return { decision: "hosted_logo" as const, reason: "stored logo is a hosted company-logos object" };
  const h = str(input.companyDomain) ? hostOf(input.companyDomain) : "";
  if (h && !isAtsHost(h) && !isAggregator(h)) return { decision: "employer_domain" as const, reason: `employer domain ${h}` };
  return { decision: "hide" as const, reason: h ? `${h} is an ATS/aggregator host, not employer logo evidence` : "no logo source" };
}

// Row 79: only authoritative identity merges; similarity only proposes review.
export function identityDecision(a: { id: string; authoritativeKey: string | null }, b: { id: string; authoritativeKey: string | null }, similarity: number | null) {
  if (str(a.authoritativeKey) && a.authoritativeKey === b.authoritativeKey) return { decision: "same_identity" as const, reason: "authoritative keys match" };
  if (str(a.authoritativeKey) && str(b.authoritativeKey)) return { decision: "different_identity" as const, reason: "authoritative keys differ", advisorySimilarity: similarity };
  return { decision: "review_candidate" as const, reason: "no authoritative identity on both sides; similarity is advisory only", advisorySimilarity: similarity };
}

// Row 85: allowlisted company fields; Crunchbase URL and proprietary verification stay separate and blocked unless sourced.
export function companyProfileFields(claims: Claim[]) {
  const year = only(claims, ["founded_year"]).filter((c) => Number.isSafeInteger(c.value) && (c.value as number) >= 1000 && (c.value as number) <= 9999);
  const restricted = (field: string) => {
    const r = resolveClaims("85", field, only(claims, [field]));
    return r.state === "unknown" ? { ...r, state: "blocked" as EvidenceState, reason: `${field} unavailable unless a licensed source supplies it` } : r;
  };
  return {
    companyUrl: resolveClaims("85", "company_url", only(claims, ["company_url"])),
    foundedYear: resolveClaims("85", "founded_year", year),
    employeeRange: resolveClaims("85", "employee_range", only(claims, ["employee_range"])),
    crunchbaseUrl: restricted("crunchbase_url"),
    proprietaryVerification: restricted("proprietary_verification"),
  };
}
