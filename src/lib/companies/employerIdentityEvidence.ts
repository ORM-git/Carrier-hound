/**
 * Offline employer identity and agency evidence contract (checklist #34, next slice). Pure and unwired: ingestion,
 * company profiles, filters, scoring, the API and the UI do not read it. No curated agency list, no alias table:
 * reviewed exact aliases are supplied by the caller with their evidence.
 *
 * Contract:
 * - Precedence (`PRECEDENCE`): provider_field > source_metadata > reviewed_exact_alias > source_display_name.
 *   The highest level with evidence is `precedenceUsed`. A lower level that disagrees makes the result
 *   `conflicting`, with every candidate kept; it is never skipped and no winner is picked. Agreement corroborates.
 * - Employer: `source_name` (a provider/metadata employer name, or the display name), `exact_alias` (the display
 *   name equals a reviewed alias after case/whitespace folding only, so "Microsoft Inc." or "Microsoft India" never
 *   match "Microsoft"), `unknown` (no name evidence) or `conflicting`. Legal suffixes are never stripped.
 * - Agency: `source_declared_agency` / `source_declared_employer` only from boolean `agency` or `direct_employer`
 *   declarations in provider fields or source metadata; any disagreement is `conflicting`; otherwise `unknown`.
 *   Name words, category, industry, board token, ATS provider and apply URL host are never read for it.
 * - Domain: kept apart from names. Candidates come from the supplied canonical domain and a matched alias's domain;
 *   different domains are `conflicting`.
 * - Raw inputs, source identity and row id are kept; inputs outside the contract are listed in `unusedInputs`.
 *   Evidence is whole-field (each input is one value), so no sub-spans are needed.
 */

export const contractVersion = "employer-identity-evidence-v1";
export const PRECEDENCE = ["provider_field", "source_metadata", "reviewed_exact_alias", "source_display_name"] as const;
export type Level = (typeof PRECEDENCE)[number];

export interface Declaration {
  /** The source's own field name, kept as provenance. */
  field: string;
  kind: "agency" | "direct_employer" | "employer_name";
  value: unknown;
}

export interface ReviewedAlias {
  alias: string;
  employer: string;
  canonicalDomain?: string | null;
  /** Where the review is recorded. */
  evidence: string;
}

export type EmployerIdentityInput = {
  sourceDisplayName?: string | null;
  canonicalDomain?: string | null;
  source?: string | null;
  sourceType?: string | null;
  sourceRowId?: string | number | null;
  boardToken?: string | null;
  atsProvider?: string | null;
  applyUrlHost?: string | null;
  providerFields?: Declaration[] | null;
  sourceMetadata?: Declaration[] | null;
  reviewedAliases?: ReviewedAlias[] | null;
} & Record<string, unknown>;

export interface NameEvidence {
  field: string;
  raw: string;
  alias?: string;
  review?: string;
}

export interface EmployerIdentityEvidence {
  contractVersion: string;
  source: { source: string | null; sourceType: string | null; sourceRowId: string | number | null } | null;
  raw: { sourceDisplayName: string | null; canonicalDomain: string | null; boardToken: string | null; atsProvider: string | null; applyUrlHost: string | null };
  precedenceOrder: Level[];
  employer: { decision: "exact_alias" | "source_name" | "unknown" | "conflicting"; employer: string | null; precedenceUsed: Level | null; candidates: { employer: string; level: Level; evidence: NameEvidence[] }[] };
  agency: { classification: "source_declared_agency" | "source_declared_employer" | "unknown" | "conflicting"; precedenceUsed: Level | null; declarations: { value: "agency" | "employer"; level: Level; field: string; raw: boolean }[] };
  domain: { status: "stated" | "unknown" | "conflicting"; candidates: { domain: string; origin: "canonical_domain" | "reviewed_alias"; raw: string; review?: string }[] };
  unknown: { field: "employer" | "agency" | "canonical_domain"; reason: string; evidence?: { level: Level; field: string; raw: unknown } }[];
  conflicts: { domain: "employer" | "agency" | "canonical_domain"; values: string[] }[];
  unusedInputs: string[];
}

const USED = new Set(["sourceDisplayName", "canonicalDomain", "source", "sourceType", "sourceRowId", "providerFields", "sourceMetadata", "reviewedAliases"]);
const fold = (s: string) => s.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
const str = (v: unknown) => (typeof v === "string" ? v : null);
const domainOf = (s: string) => s.trim().toLowerCase().replace(/^www\./, "").replace(/\.$/, "");

export function employerIdentityEvidence(input: EmployerIdentityInput): EmployerIdentityEvidence {
  const displayRaw = str(input.sourceDisplayName);
  const domainRaw = str(input.canonicalDomain);
  const leveled: [Level, Declaration[]][] = [["provider_field", input.providerFields ?? []], ["source_metadata", input.sourceMetadata ?? []]];
  const unknown: EmployerIdentityEvidence["unknown"] = [];
  const conflicts: EmployerIdentityEvidence["conflicts"] = [];

  // Employer name claims in precedence order; a reviewed alias consumes the display name.
  const claims: { employer: string; level: Level; evidence: NameEvidence }[] = [];
  for (const [level, decls] of leveled)
    for (const d of decls) if (d.kind === "employer_name" && typeof d.value === "string" && d.value.trim()) claims.push({ employer: d.value.trim(), level, evidence: { field: d.field, raw: d.value } });
  const aliases = displayRaw && displayRaw.trim() ? (input.reviewedAliases ?? []).filter((a) => fold(a.alias) === fold(displayRaw)) : [];
  for (const a of aliases) claims.push({ employer: a.employer, level: "reviewed_exact_alias", evidence: { field: "sourceDisplayName", raw: displayRaw!, alias: a.alias, review: a.evidence } });
  if (!aliases.length && displayRaw && displayRaw.trim()) claims.push({ employer: displayRaw.trim(), level: "source_display_name", evidence: { field: "sourceDisplayName", raw: displayRaw } });

  const candidates: EmployerIdentityEvidence["employer"]["candidates"] = [];
  for (const c of claims) {
    const same = candidates.find((x) => fold(x.employer) === fold(c.employer));
    if (same) same.evidence.push(c.evidence);
    else candidates.push({ employer: c.employer, level: c.level, evidence: [c.evidence] });
  }
  let employer: EmployerIdentityEvidence["employer"];
  if (!candidates.length) {
    employer = { decision: "unknown", employer: null, precedenceUsed: null, candidates };
    unknown.push({ field: "employer", reason: "no_name_evidence" });
  } else if (candidates.length > 1) {
    employer = { decision: "conflicting", employer: null, precedenceUsed: candidates[0].level, candidates };
    conflicts.push({ domain: "employer", values: candidates.map((c) => c.employer) });
  } else {
    const top = candidates[0];
    employer = { decision: top.level === "reviewed_exact_alias" ? "exact_alias" : "source_name", employer: top.employer, precedenceUsed: top.level, candidates };
  }

  const declarations: EmployerIdentityEvidence["agency"]["declarations"] = [];
  for (const [level, decls] of leveled) {
    for (const d of decls) {
      if (d.kind === "employer_name") continue;
      if (typeof d.value !== "boolean") {
        unknown.push({ field: "agency", reason: "non_boolean_declaration", evidence: { level, field: d.field, raw: d.value } });
        continue;
      }
      const isAgency = d.kind === "agency" ? d.value : !d.value;
      declarations.push({ value: isAgency ? "agency" : "employer", level, field: d.field, raw: d.value });
    }
  }
  const values = Array.from(new Set(declarations.map((d) => d.value)));
  const classification = !values.length ? "unknown" : values.length > 1 ? "conflicting" : values[0] === "agency" ? "source_declared_agency" : "source_declared_employer";
  if (classification === "unknown") unknown.push({ field: "agency", reason: "no_declaration" });
  if (classification === "conflicting") conflicts.push({ domain: "agency", values });

  const domainCandidates: EmployerIdentityEvidence["domain"]["candidates"] = [];
  if (domainRaw && domainRaw.trim()) domainCandidates.push({ domain: domainOf(domainRaw), origin: "canonical_domain", raw: domainRaw });
  for (const a of aliases) if (a.canonicalDomain && a.canonicalDomain.trim()) domainCandidates.push({ domain: domainOf(a.canonicalDomain), origin: "reviewed_alias", raw: a.canonicalDomain, review: a.evidence });
  const domains = Array.from(new Set(domainCandidates.map((d) => d.domain)));
  const domainStatus = !domains.length ? "unknown" : domains.length > 1 ? "conflicting" : "stated";
  if (domainStatus === "unknown") unknown.push({ field: "canonical_domain", reason: "not_supplied" });
  if (domainStatus === "conflicting") conflicts.push({ domain: "canonical_domain", values: domains });
  const order = ["employer", "agency", "canonical_domain"];
  unknown.sort((a, b) => order.indexOf(a.field) - order.indexOf(b.field)); // stable

  const identity = input.source != null || input.sourceType != null || input.sourceRowId != null;
  return {
    contractVersion,
    source: identity ? { source: input.source ?? null, sourceType: input.sourceType ?? null, sourceRowId: input.sourceRowId ?? null } : null,
    raw: { sourceDisplayName: displayRaw, canonicalDomain: domainRaw, boardToken: str(input.boardToken), atsProvider: str(input.atsProvider), applyUrlHost: str(input.applyUrlHost) },
    precedenceOrder: [...PRECEDENCE],
    employer,
    agency: { classification, precedenceUsed: declarations[0]?.level ?? null, declarations },
    domain: { status: domainStatus, candidates: domainCandidates },
    unknown,
    conflicts,
    unusedInputs: Object.keys(input).filter((k) => !USED.has(k) && input[k] != null),
  };
}
