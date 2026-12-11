/**
 * Row 29: what a job posting STATES about visa sponsorship, citizenship, security clearance and work authorisation.
 * Deterministic, explicit statements only. Never reads the candidate's preference (src/lib/onboarding/workAuth.ts),
 * the employer, host, title or country, and is never used by any filter or ranking (policy: it cannot remove a job).
 *
 * Per field the result is one of:
 *   stated_yes          e.g. "visa sponsorship available"
 *   stated_no           e.g. "we are unable to sponsor visas", "no security clearance required"
 *   requirement_stated  e.g. "must be a US citizen", "active TS/SCI clearance required" (with the exact quote)
 *   null + reason       "not stated", or ambiguous: hedged/preferred/conditional wording or statements that disagree
 *                       (ambiguous: true). Ambiguity is never resolved into a guess.
 * The quote is the whole sentence as written (whitespace collapsed). Open PR #921 is a richer offline contract for the
 * same row; this module does not depend on it.
 * shortcut: sentence-level regexes; widen only with a fixture showing the new wording.
 */
import { isFlagEnabled } from "@/lib/flags/flags";
import { jobDescriptionText } from "@/lib/jobs/descriptionText";

export const WORK_AUTH_REQUIREMENTS_VERSION = "work-authorization-requirements-v1";
export const WORK_AUTH_REQUIREMENTS_FLAG = "WORK_AUTH_REQUIREMENTS_ENABLED";

export type WorkAuthStatus = "stated_yes" | "stated_no" | "requirement_stated";
export type WorkAuthField = "sponsorship" | "citizenship" | "clearance" | "workAuthorization";

export interface WorkAuthFinding {
  status: WorkAuthStatus | null;
  /** Exact sentence(s) that decided or competed. Empty only when nothing was stated. */
  quotes: string[];
  reason: string | null;
  ambiguous: boolean;
}

export type WorkAuthRequirements = { version: string } & Record<WorkAuthField, WorkAuthFinding>;

// Hedges turn any match in the same sentence into "ambiguous" (never a yes or a no).
const HEDGE = /\b(may|might|could|possibly|potentially|case[- ]by[- ]case|in (?:the )?future|preferred|a plus|nice to have|ideally|depending|subject to|considered)\b/i;

/**
 * A citizenship sentence that offers an alternative route is not a citizenship-only requirement:
 * "must be a US citizen or green card holder" admits non-citizens, so excluding on it would hide jobs the
 * candidate could take. Treated as ambiguous rather than as a requirement (never a guess in either direction).
 */
const CITIZENSHIP_ALTERNATIVE = /\b(?:green\s*card|permanent\s+resident|work\s+permit|\bEAD\b|or\s+(?:be\s+)?(?:legally\s+)?authori[sz]ed)\b/i;

type Rule = { status: WorkAuthStatus; re: RegExp };
const RULES: Record<WorkAuthField, { topic: RegExp; rules: Rule[] }> = {
  sponsorship: {
    topic: /\bsponsor(?:ship|s|ed|ing)?\b/i,
    rules: [
      { status: "stated_no", re: /\b(?:unable to|cannot|can ?not|can't|will not|won't|do(?:es)? not|don't|are not able to|not able to)\s+(?:currently\s+|provide\s+|offer\s+)?(?:\w+\s+)?sponsor|\bno\s+(?:visa\s+)?sponsorship\b|\bsponsorship\s+(?:is\s+)?not\s+(?:available|offered|provided)|\bwithout\s+(?:the\s+need\s+for\s+)?(?:visa\s+)?sponsorship\b|\bnot\s+(?:offer|provide)\w*\s+(?:visa\s+)?sponsorship/i },
      { status: "stated_yes", re: /\b(?:visa\s+)?sponsorship\s+(?:is\s+)?(?:available|offered|provided)\b|\b(?:we|will|can|do)\s+(?:\w+\s+)?sponsor\s+(?:\w+\s+)?(?:visas?|h-?1b|work permits?|candidates?)\b|\bvisa\s+sponsorship\s+(?:offered|available|provided)\b|\boffer(?:s|ing)?\s+visa\s+sponsorship\b/i },
    ],
  },
  citizenship: {
    topic: /\bcitizen(?:s|ship)?\b/i,
    rules: [
      { status: "requirement_stated", re: /\b(?:must|need to|required to|have to|shall)\s+(?:be|hold|have)\s+(?:a\s+|an\s+)?(?:[\w.]+\s+){0,3}citizen(?:ship)?\b|\bcitizenship\s+(?:is\s+)?(?:required|mandatory)\b|\bonly\s+(?:\w+\s+){0,2}citizens\b|\bcitizens\s+only\b|\brestricted\s+to\s+(?:\w+\s+){0,2}citizens\b|\brequires?\s+(?:a\s+|an\s+)?(?:[\w.]+\s+){0,2}citizenship\b|\b(?:[\w.]+\s+){0,2}citizenship\s+(?:is\s+)?(?:required|mandatory)\b/i },
    ],
  },
  clearance: {
    topic: /\b(?:security\s+clearance|clearance\s+(?:level|required)|ts\/sci|top\s+secret|secret\s+clearance|public\s+trust|\bdv\b|\bsc\s+clearance|polygraph)\b/i,
    rules: [
      { status: "stated_no", re: /\bno\s+(?:security\s+)?clearance\s+(?:is\s+)?(?:required|needed)\b|\b(?:does|do)\s+not\s+require\s+(?:a\s+|any\s+)?(?:security\s+)?clearance\b/i },
      { status: "requirement_stated", re: /\b(?:clearance|ts\/sci|top\s+secret|public\s+trust|polygraph)\b[^.]*\b(?:required|requirement|mandatory)\b|\b(?:must|required to|need to)\s+(?:hold|have|possess|obtain|maintain|be able to obtain)\b[^.]*\b(?:clearance|ts\/sci|top\s+secret|public\s+trust)\b|\b(?:active|current)\s+(?:ts\/sci|top\s+secret|secret|security)\b[^.]*\bclearance\b|\brequires?\s+(?:an?\s+)?(?:active\s+)?(?:ts\/sci|top\s+secret|secret|security)\b[^.]*clearance/i },
    ],
  },
  workAuthorization: {
    topic: /\b(?:authori[sz](?:ed|ation)|eligib(?:le|ility)|right)\s+to\s+work\b|\bwork\s+authori[sz]ation\b/i,
    rules: [
      { status: "requirement_stated", re: /\b(?:must|need to|required to|have to)\s+(?:be|have|hold)\s+(?:legally\s+)?(?:authori[sz]ed|eligible|the right|valid work authori[sz]ation|work authori[sz]ation)\b|\bwork\s+authori[sz]ation\s+(?:is\s+)?required\b|\b(?:authori[sz]ation|eligibility|right)\s+to\s+work\b[^.]*\brequired\b/i },
    ],
  },
};

const sentences = (text: string) =>
  // Split before a capital only, and never right after a one-letter abbreviation, so "U.S. citizen" stays whole.
  text.split(/(?<=[.!?])(?<!\b[A-Z]\.)\s+(?=[A-Z])|\r?\n+/).map((s) => s.replace(/\s+/g, " ").trim()).filter(Boolean);

function findField(field: WorkAuthField, lines: string[]): WorkAuthFinding {
  const { topic, rules } = RULES[field];
  const hits: { status: WorkAuthStatus | "ambiguous"; quote: string }[] = [];
  for (const line of lines) {
    if (!topic.test(line)) continue;
    const rule = rules.find((r) => r.re.test(line));
    if (!rule) { hits.push({ status: "ambiguous", quote: line }); continue; } // on topic, no explicit statement
    const alternative = field === "citizenship" && CITIZENSHIP_ALTERNATIVE.test(line);
    hits.push({ status: HEDGE.test(line) || alternative ? "ambiguous" : rule.status, quote: line });
  }
  if (!hits.length) return { status: null, quotes: [], reason: "not stated", ambiguous: false };
  const quotes = hits.map((h) => h.quote);
  const firm = Array.from(new Set(hits.filter((h) => h.status !== "ambiguous").map((h) => h.status)));
  if (firm.length > 1) return { status: null, quotes, reason: "statements disagree", ambiguous: true };
  if (firm.length === 0) return { status: null, quotes, reason: "ambiguous wording (hedged, preferred or not an explicit statement)", ambiguous: true };
  // One firm status; an extra hedged sentence on the same topic still makes it ambiguous rather than picked.
  if (hits.some((h) => h.status === "ambiguous")) return { status: null, quotes, reason: "a firm statement and a hedged one", ambiguous: true };
  return { status: firm[0] as WorkAuthStatus, quotes, reason: null, ambiguous: false };
}

export function extractWorkAuthorizationRequirements(row: { description?: unknown }): WorkAuthRequirements {
  const lines = sentences(jobDescriptionText(typeof row?.description === "string" ? row.description : null, true));
  return {
    version: WORK_AUTH_REQUIREMENTS_VERSION,
    sponsorship: findField("sponsorship", lines),
    citizenship: findField("citizenship", lines),
    clearance: findField("clearance", lines),
    workAuthorization: findField("workAuthorization", lines),
  };
}

/** Job detail response. OFF (or extractor error): the same object. ON: a copy with `workAuthorizationRequirements`. */
export function withWorkAuthorizationRequirements<J extends object>(job: J, env: Record<string, string | undefined> = process.env): J | (J & { workAuthorizationRequirements: WorkAuthRequirements }) {
  if (!isFlagEnabled(WORK_AUTH_REQUIREMENTS_FLAG, env)) return job;
  try {
    return { ...job, workAuthorizationRequirements: extractWorkAuthorizationRequirements(job as { description?: unknown }) };
  } catch {
    return job;
  }
}

/** Ingestion output. OFF: {} (row unchanged). ON: one jsonb column, written only when 20261204e is applied (probed). */
export function workAuthorizationIngestColumns(
  job: { description?: unknown; workAuthorizationRequirements?: WorkAuthRequirements | null },
  flagValue: string | undefined | null
): Record<string, unknown> {
  if (flagValue !== "true") return {};
  // The adapters classify from the FULL description before it is truncated for storage (the cap is 4,000
  // characters for most sources, 1,500 for a few, and requirement lines usually sit at the bottom of a long
  // posting). Prefer that classification; fall back to the stored text for callers that have only that.
  if (job.workAuthorizationRequirements) return { work_authorization_requirements: job.workAuthorizationRequirements };
  return { work_authorization_requirements: extractWorkAuthorizationRequirements(job) };
}
