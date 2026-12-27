/**
 * Deterministic industry classification for a company, from its name, its domain and (when we hold one) a job
 * description. No model, no randomness, no clock: the same inputs always produce the same answer, so a backfill can
 * be re-run and a wrong label can be reproduced and argued with.
 *
 * How an answer is reached, in order:
 *   1. Curated override. A brand name carries no sector ("Stripe", "Zoho"), so a hand-written table answers those
 *      first. Confidence high, and the matched term names the entry.
 *   2. Term dictionary. Every sector's terms are scored over three fields with the parent's weights (domain 3,
 *      name 2, description 1), each term counted once per field. The strongest sector wins; ties go to the earlier
 *      sector in INDUSTRY_PRECEDENCE, so the more specific sector wins a tie against a broader one.
 *   3. Thresholds. A winner that is not clearly ahead returns no industry at all. A wrong industry is worse than
 *      none: it is shown to the reader, it filters their feed, and it scores their match.
 *
 * What this deliberately does not do: guess from a TLD, read a company's customers as its own sector ("we help
 * banks" is why the description field is weighted lowest), or split a company across two sectors.
 */

import {
  INDUSTRY_PRECEDENCE,
  type IndustryId,
} from "./industryTaxonomy";
import { FIELD_WEIGHTS, INDUSTRY_TERMS, type TermWeight } from "./industryTerms";
import { INDUSTRY_OVERRIDES } from "./industryOverrides";

export type IndustryConfidence = "high" | "medium";
export type IndustryField = "name" | "domain" | "description";
export type IndustryReason = "override" | "terms" | "no-evidence" | "ambiguous" | "weak";

export interface IndustryClassification {
  /** The sector, or null when the evidence did not clear the bar. */
  industry: IndustryId | null;
  /** Null exactly when industry is null. Only confident answers are written to the database. */
  confidence: IndustryConfidence | null;
  /** Winner's weighted score (0 when nothing matched). Kept for the audit CSV and for tuning. */
  score: number;
  /** Next best sector's score: the margin between the two is what separates a confident answer from a guess. */
  runnerUp: number;
  /** The word that decided it, for the audit trail. */
  matchedTerm: string | null;
  /** Where that word was found. */
  matchedField: IndustryField | null;
  reason: IndustryReason;
}

export interface ClassifiableCompany {
  name?: string | null;
  /** Any of canonical_domain / domain; the registrable label is what gets read. */
  domain?: string | null;
  /** Optional job-description text. Weighted lowest because it describes customers as often as the company. */
  description?: string | null;
}

/** Below this the answer is not written at all. */
export const MIN_SCORE = 4;
/**
 * The strongest single term behind an answer must weigh at least this much. Without it a weight-1 word that happens
 * to sit in both the name and the domain ("systems", "stack", "technologies") reaches MIN_SCORE on its own and
 * produces a confident-looking answer built on nothing: "Allen Control Systems" is a defence robotics company, not
 * an IT services firm.
 */
export const MIN_WINNING_TERM_WEIGHT = 2;
/** A winner must be at least this far ahead of the runner-up. */
export const MIN_MARGIN = 2;
/** High confidence needs both a strong score and a wide margin. */
export const HIGH_SCORE = 6;
export const HIGH_MARGIN = 4;

const OVERRIDE_LOOKUP: ReadonlyMap<string, IndustryId> = new Map(
  Object.entries(INDUSTRY_OVERRIDES).map(([key, industry]) => [normalizeKey(key), industry])
);

/** Lower case, letters and digits only: "Pine Labs" and "pine-labs" and "pinelabs" are one key. */
export function normalizeKey(value: string | null | undefined): string {
  return String(value ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");
}

/**
 * The registrable label of a domain: "www.acme.co.uk" -> "acme", "careers.acme.io" -> "acme". Two-label public
 * suffixes (co.uk, co.in, com.au, ...) are handled so "acme.co.in" does not read as "co".
 */
const TWO_LABEL_SUFFIXES = new Set([
  "co.uk", "co.in", "co.jp", "co.nz", "co.za", "co.il", "co.kr", "co.id", "co.th", "co.ae", "co.ke",
  "com.au", "com.br", "com.cn", "com.hk", "com.mx", "com.sg", "com.tr", "com.tw", "com.my", "com.pk",
  "com.ph", "com.vn", "com.ng", "com.eg", "com.sa", "com.ar", "com.co", "com.pe", "com.ua",
  "net.in", "org.in", "ac.in", "gov.in", "edu.in", "firm.in", "gen.in", "ind.in",
]);

export function domainLabel(domain: string | null | undefined): string | null {
  const raw = String(domain ?? "").trim().toLowerCase();
  if (!raw) return null;
  const withoutScheme = raw.replace(/^[a-z]+:\/\//, "").replace(/^www\./, "");
  const host = withoutScheme.split("/")[0].split("?")[0].split(":")[0];
  const parts = host.split(".").filter(Boolean);
  if (parts.length < 2) return null;
  const lastTwo = parts.slice(-2).join(".");
  const label = TWO_LABEL_SUFFIXES.has(lastTwo) && parts.length >= 3 ? parts[parts.length - 3] : parts[parts.length - 2];
  return label || null;
}

function tokensOf(text: string): Set<string> {
  const set = new Set<string>();
  for (const word of text.toLowerCase().split(/[^a-z0-9]+/)) {
    if (!word) continue;
    set.add(word);
    // Plural tolerance only: "hospitals" finds "hospital", but no stemming beyond that (stemming is where a
    // dictionary starts matching things it was never asked to match).
    if (word.length > 3 && word.endsWith("s")) set.add(word.slice(0, -1));
  }
  return set;
}

/** Padded so a phrase match cannot hit the middle of a word. */
function phraseText(text: string): string {
  return ` ${text.toLowerCase().replace(/[^a-z0-9]+/g, " ").replace(/\s+/g, " ").trim()} `;
}

interface FieldText {
  field: IndustryField;
  tokens: Set<string>;
  phrases: string;
}

function fieldsFor(company: ClassifiableCompany, includeDescription: boolean): FieldText[] {
  const out: FieldText[] = [];
  const name = String(company.name ?? "");
  if (name.trim()) out.push({ field: "name", tokens: tokensOf(name), phrases: phraseText(name) });
  const label = domainLabel(company.domain);
  if (label) out.push({ field: "domain", tokens: tokensOf(label), phrases: phraseText(label) });
  if (includeDescription) {
    const description = String(company.description ?? "");
    if (description.trim()) out.push({ field: "description", tokens: tokensOf(description), phrases: phraseText(description) });
  }
  return out;
}

/**
 * How much one term contributes in one field, 0 when it does not appear.
 *
 * Three ways a term can appear, and only these:
 *  - as a whole word ("HDFC Bank" -> bank), at its own weight;
 *  - as a phrase ("supply chain"), at its own weight;
 *  - inside a compound name, for terms of five characters or more, at weight 1. Company names are written as one
 *    word far more often than not ("HealthPlix", "Paytm", "AgriTech"), and a whole-word rule alone reads those as
 *    no evidence at all. The length floor is what keeps "ai" and "hr" out of this rule: they are too short to
 *    appear inside another word on purpose, and matching them as substrings is how a dictionary starts finding
 *    "Airbnb" in "AI". Compounds never clear the confidence bar on their own; they tip a close call.
 */
const COMPOUND_MIN_TERM_LENGTH = 5;
const COMPOUND_WEIGHT = 2;

function matchContribution(term: string, weight: TermWeight, field: FieldText, allowCompound = true): number {
  const fieldWeight = FIELD_WEIGHTS[field.field];
  if (term.includes(" ")) return field.phrases.includes(` ${term} `) ? weight * fieldWeight : 0;
  if (field.tokens.has(term)) return weight * fieldWeight;
  if (allowCompound && field.field !== "description" && term.length >= COMPOUND_MIN_TERM_LENGTH) {
    for (const token of field.tokens) {
      if (token.length > term.length && (token.startsWith(term) || token.endsWith(term))) {
        return COMPOUND_WEIGHT * fieldWeight;
      }
    }
  }
  return 0;
}

/**
 * Scores every sector over every field. Returns the winner and runner-up with the term that produced the winner.
 * Ties are resolved by INDUSTRY_PRECEDENCE, and the winner's matched term is the highest-weighted term it matched
 * (ties in weight broken by the order the term appears in its sector's list), so the audit CSV names the same word
 * every run.
 */
export function scoreIndustries(
  company: ClassifiableCompany,
  options: { includeDescription?: boolean } = {}
): {
  scores: Array<{ industry: IndustryId; score: number; bestTerm: string | null; bestField: IndustryField | null; bestWeight: number; bestTermWeight: number }>;
} {
  const fields = fieldsFor(company, options.includeDescription !== false);
  const scores: Array<{ industry: IndustryId; score: number; bestTerm: string | null; bestField: IndustryField | null; bestWeight: number; bestTermWeight: number }> = [];

  for (const industry of INDUSTRY_PRECEDENCE) {
    let score = 0;
    let bestTerm: string | null = null;
    let bestField: IndustryField | null = null;
    let bestWeight = 0;
    let bestTermWeight = 0;
    for (const term of INDUSTRY_TERMS[industry] ?? []) {
      for (const field of fields) {
        const contribution = matchContribution(term.term, term.weight, field, term.compound !== false);
        if (!contribution) continue;
        score += contribution;
        if (contribution > bestWeight) {
          bestWeight = contribution;
          bestTerm = term.term;
          bestField = field.field;
          bestTermWeight = term.weight;
        }
      }
    }
    scores.push({ industry, score, bestTerm, bestField, bestWeight, bestTermWeight });
  }
  return { scores };
}

export function classifyCompanyIndustry(company: ClassifiableCompany): IndustryClassification {
  // 1. Curated override, on the name, then the slug-like domain label.
  const nameKey = normalizeKey(company.name);
  const labelKey = normalizeKey(domainLabel(company.domain));
  for (const [key, field] of [[nameKey, "name"], [labelKey, "domain"]] as Array<[string, IndustryField]>) {
    if (!key) continue;
    const hit = OVERRIDE_LOOKUP.get(key);
    if (hit) {
      return { industry: hit, confidence: "high", score: 100, runnerUp: 0, matchedTerm: key, matchedField: field, reason: "override" };
    }
  }

  // 2. Term dictionary, structured fields first. The name and the domain are chosen by the company for itself; a
  // job description talks about customers ("we help hospitals move faster"), so it is only read when the structured
  // fields settle nothing, and an answer that needed it is never more than medium confidence. Scoring all three at
  // once let five description words outvote the domain, which is exactly the failure the field weights alone could
  // not prevent.
  const structured = decide(scoreIndustries(company, { includeDescription: false }).scores, "high");
  if (structured.industry) return structured;
  const full = decide(scoreIndustries(company, { includeDescription: true }).scores, "medium");
  if (full.industry) return full;
  // Nothing cleared the bar: report the diagnostic from the fuller read, so the CSV says why.
  return full.reason === "no-evidence" ? structured : full;
}

/** Turns a score table into a verdict. `maxConfidence` caps what this evidence is allowed to claim. */
function decide(
  scores: Array<{ industry: IndustryId; score: number; bestTerm: string | null; bestField: IndustryField | null; bestWeight: number; bestTermWeight: number }>,
  maxConfidence: IndustryConfidence
): IndustryClassification {
  const ranked = [...scores].sort((a, b) => b.score - a.score || INDUSTRY_PRECEDENCE.indexOf(a.industry) - INDUSTRY_PRECEDENCE.indexOf(b.industry));
  const winner = ranked[0];
  const runner = ranked[1];
  const runnerUp = runner?.score ?? 0;
  const margin = (winner?.score ?? 0) - runnerUp;

  if (!winner || winner.score === 0) {
    return { industry: null, confidence: null, score: 0, runnerUp, matchedTerm: null, matchedField: null, reason: "no-evidence" };
  }
  if (winner.score < MIN_SCORE || winner.bestTermWeight < MIN_WINNING_TERM_WEIGHT) {
    return { industry: null, confidence: null, score: winner.score, runnerUp, matchedTerm: winner.bestTerm, matchedField: winner.bestField, reason: "weak" };
  }
  if (margin < MIN_MARGIN) {
    return { industry: null, confidence: null, score: winner.score, runnerUp, matchedTerm: winner.bestTerm, matchedField: winner.bestField, reason: "ambiguous" };
  }
  const earned: IndustryConfidence = winner.score >= HIGH_SCORE && margin >= HIGH_MARGIN ? "high" : "medium";
  const confidence: IndustryConfidence = maxConfidence === "medium" ? "medium" : earned;
  return {
    industry: winner.industry,
    confidence,
    score: winner.score,
    runnerUp,
    matchedTerm: winner.bestTerm,
    matchedField: winner.bestField,
    reason: "terms",
  };
}

/** Exported for tests and for the script's summary line. */
export const TERM_WEIGHT_VALUES: readonly TermWeight[] = [1, 2, 3];
