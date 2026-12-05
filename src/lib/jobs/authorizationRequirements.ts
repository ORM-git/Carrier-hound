/**
 * Offline job-side sponsorship / citizenship / security clearance evidence contract (checklist #29, first slice).
 * Pure and unwired: nothing in ingestion, filters, scoring, ranking, matching, the API or the UI reads it. It says
 * what the posting states, never whether a candidate is eligible, and it is separate from the candidate's own
 * work-authorization preference (src/lib/onboarding/workAuth.ts), which it never reads.
 *
 * Contract:
 * - Reads only the description text (split into sentences and ";" / ", but" clauses, offsets kept) and three
 *   explicit ATS fields: `visa_sponsorship` (true/false/"required"), `citizenship_required` (true/false) and
 *   `security_clearance` (true/false/level text/"none"). Employer, ATS host, title, industry, country, location,
 *   work model and the candidate's preference are never read, so nothing is inferred from them or from silence.
 * - Sponsorship: "not offered" wording (unable/cannot/will not sponsor, no sponsorship, must not require
 *   sponsorship, without sponsorship) wins over everything else in its clause. "Offered" needs an offer verb plus
 *   visa context (visa, immigration, H-1B, work permit, green card). "required" comes only from the ATS field.
 *   "Authorized to work" alone is kept in `workAuthorizationStatements` and leaves sponsorship unknown.
 *   Marketing uses ("sponsored listing", "corporate sponsor", "sponsors hackathons") are ignored.
 * - Citizenship: "required" needs a citizen word plus must/required/only/restricted; "citizen or permanent
 *   resident" is not citizen-only and stays unknown (`citizenship_or_residency`).
 * - Clearance: needs "security clearance", a government clearance or a stated level; customs/medical/sales/tax
 *   clearance is ignored. `levels` are only the levels written (TS/SCI, Top Secret, Secret, Public Trust,
 *   SC, DV, BPSS, Q/L, polygraph). "not_required" only from explicit "no/not required/does not require" wording.
 * - Country scope is only a country the clause names (COUNTRY_CODE_TO_NAME names, USA/US/U.S./UK/U.K.). Clauses
 *   with different scopes are never merged into a global rule: different statuses by scope -> `varies_by_scope`;
 *   different statuses in one scope -> `conflicting`, all evidence kept.
 * - Every statement carries its evidence: description clause, exact `span` of the matched words, or the ATS field.
 *   Unknown carries a reason (`not_stated`, `vague`, `work_authorization_only`, `citizenship_or_residency`).
 *   shortcut: keyword rules per clause; fixture tests do not prove coverage of real postings.
 */
import { COUNTRY_CODE_TO_NAME } from "../countries";

export const contractVersion = "authorization-requirements-v1";

export interface Evidence {
  /** "description" or "ats.<field>". */
  sourceField: string;
  /** The clause or the ATS value, unchanged. */
  text: string;
  matched: string;
  /** Offsets of `matched` in the description; null for ATS fields. */
  span: { start: number; end: number } | null;
}

export interface Statement<S> {
  status: S;
  /** ISO codes the statement names; [] when it names none. */
  countryScope: string[];
  evidence: Evidence;
}

type UnknownReason = "not_stated" | "vague" | "work_authorization_only" | "citizenship_or_residency";

export interface Finding<S> {
  status: S | "unknown" | "conflicting" | "varies_by_scope";
  countryScope: string[];
  statements: Statement<S>[];
  /** Relevant but unclassifiable wording, kept as evidence. */
  vague: Evidence[];
  reason?: UnknownReason;
}

export interface AuthorizationRequirements {
  contractVersion: string;
  source: { source: string | null; sourceRowId: string | number | null } | null;
  sponsorship: Finding<"offered" | "not_offered" | "required">;
  citizenship: Finding<"required" | "not_required">;
  clearance: Finding<"required" | "not_required"> & { levels: string[] };
  /** Generic "authorized to work" wording: a job fact, but says nothing about sponsorship. */
  workAuthorizationStatements: Evidence[];
}

/** A job-like record; only description, atsFields, source and sourceRowId are read. */
export type AuthorizationInput = {
  description?: string | null;
  atsFields?: Record<string, unknown> | null;
  source?: string | null;
  sourceRowId?: string | number | null;
} & Record<string, unknown>;

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const ALIASES: Record<string, string> = { "U.S.A.": "US", "U.S.": "US", USA: "US", US: "US", "U.K.": "GB", UK: "GB" };
let countryRes: { names: RegExp; aliases: RegExp; nameToCode: Record<string, string> } | undefined;
const countries = () =>
  (countryRes ??= {
    names: new RegExp(`(?<!\\b(?:New|Northern)\\s)\\b(?:${Object.values(COUNTRY_CODE_TO_NAME).map(escape).join("|")})\\b`, "gi"),
    aliases: new RegExp(`(?<![A-Za-z.])(?:${Object.keys(ALIASES).map(escape).join("|")})(?![A-Za-z])`, "g"),
    nameToCode: Object.fromEntries(Object.entries(COUNTRY_CODE_TO_NAME).map(([code, name]) => [name.toLowerCase(), code])),
  });
function scopeOf(text: string): string[] {
  const { names, aliases, nameToCode } = countries();
  const found = [
    ...Array.from(text.matchAll(new RegExp(names.source, names.flags)), (m) => ({ at: m.index!, code: nameToCode[m[0].toLowerCase()] })),
    ...Array.from(text.matchAll(new RegExp(aliases.source, aliases.flags)), (m) => ({ at: m.index!, code: ALIASES[m[0]] })),
  ].sort((a, b) => a.at - b.at);
  return Array.from(new Set(found.map((f) => f.code)));
}

// Clause boundaries: sentence ends (not after U.S. / e.g. / Inc.), newlines, ";", ", but", ", however".
const BOUNDARY = /(?<!\b(?:U\.S|U\.K|e\.g|i\.e|Inc|Sr|Jr|vs))(?<=[.!?])\s+(?=[A-Z0-9"(])|\n+|;\s*|,?\s+[Bb]ut\s+|,\s+[Hh]owever,?\s+/g;

const SPONSOR_WORD = /\bsponsor(?:s|ed|ing|ship)?\b/i;
const MARKETING = /\bsponsored (?:listing|post|job|ad|content|by)\b|\b(?:corporate|event|title|gold|official) sponsor\b|\bsponsor(?:ship)? (?:deck|package|opportunit)/i;
const VISA_CONTEXT = /\b(?:visas?|immigration|H-?1B|work permits?|green cards?|employment-based)\b/i;
const NOT_OFFERED = /\b(?:unable|not able|cannot|can['’]t|won['’]t|will not|do not|does not|don['’]t|doesn['’]t|are not able|is not able|not in a position) (?:to )?(?:currently )?(?:provide |offer |support )?(?:(?:visa|immigration|H-?1B|work) )*sponsor(?:ship)?\b|\bno (?:(?:visa|immigration|H-?1B) )*sponsorship\b|\bsponsorship (?:is )?(?:not |un)available\b|\bnot (?:eligible|available) for (?:(?:visa|immigration) )*sponsorship\b|\bwithout (?:the need for |requiring )?(?:(?:visa|immigration|employer) )*sponsorship\b|\b(?:must not|does not|do not|will not|cannot) (?:now or in the future )?require (?:(?:visa|immigration|employer) )*sponsorship\b/i;
const NOT_OFFERED_CONTEXT = /\b(?:visas?|immigration|H-?1B|work permits?|candidates?|applicants?|role|position|job|employment|now or in the future)\b/i;
const OFFERED = /\b(?:offer|offers|offering|provide|provides|providing|support|supports)\s+(?:\S+\s+){0,3}sponsorship\b|\b(?:can|will|do|does|are able to|is able to|willing to|happy to|open to) sponsor(?:ing)?\b|\bsponsorship (?:is )?(?:available|offered|provided)\b/i;
const WORK_AUTH = /\b(?:authori[sz]ed|eligible|legally (?:able|permitted)|right) to work\b/i;

const CITIZEN = /\bcitizens?(?:hip)?\b/i;
const NOT_CITIZEN_CONTEXT = /\b(?:corporate|global|good|digital|senior) citizen|\bcitizen (?:developer|science|journalis)/i;
const CITIZEN_NOT_REQUIRED = /\bcitizenship (?:is )?not (?:required|necessary)\b|\bnot required to be (?:a |an )?(?:\S+ )?citizen\b|\bregardless of (?:citizenship|nationality)\b|\bno citizenship requirement\b/i;
const OR_RESIDENT = /\bor (?:a |an )?(?:lawful |legal )?(?:permanent residents?|green card holders?)\b/i;
const CITIZEN_REQUIRED = /\b(?:must|required|requires|requirement|only|restricted to|limited to|need to be)\b/i;

const CLEARANCE = /\bclearances?\b/i;
const NON_SECURITY = /\b(?:customs|medical|sales?|tax|credit|price|inventory|shipping|import|export|ground|stock|financial)\s+clearance\b|\bclearance (?:sale|price|rack|item)/i;
const SECURITY_CONTEXT = /\bsecurity clearance\b|\b(?:government|federal|DoD|DOE|national security|defen[cs]e) clearance\b/i;
const LEVELS = /\bTS\/SCI\b|\bTop Secret(?:\/SCI)?\b|\bSecret\b|\bPublic Trust\b|\b(?:SC|DV|BPSS|NV1|NV2)\b(?= (?:security )?clearance)|\b[QL] clearance\b|\b(?:full[- ]scope |CI )?polygraph\b/g;
const CLEARANCE_NOT_REQUIRED = /\bno (?:security )?clearance (?:is )?(?:required|needed|necessary)\b|\b(?:security )?clearance (?:is )?not (?:required|needed|necessary)\b|\b(?:does not|doesn['’]t|will not|won['’]t) require (?:a |an |any )?(?:security )?clearance\b|\bwithout (?:a |the need for (?:a )?)?security clearance\b/i;
const CLEARANCE_REQUIRED = /\b(?:must|required|requires?|active|current|hold|possess|obtain|maintain|eligib\w*|need(?:ed)?)\b/i;

function finding<S extends string>(statements: Statement<S>[], vague: Evidence[], unknownReason: UnknownReason): Finding<S> {
  const groups = new Map<string, Statement<S>[]>();
  for (const s of statements) groups.set(s.countryScope.join(","), [...(groups.get(s.countryScope.join(",")) ?? []), s]);
  const groupStatus = Array.from(groups.values(), (g) => (new Set(g.map((s) => s.status)).size === 1 ? g[0].status : "conflicting"));
  const distinct = new Set(groupStatus);
  const status: Finding<S>["status"] = !statements.length ? "unknown" : distinct.has("conflicting") ? "conflicting" : distinct.size === 1 ? groupStatus[0] : "varies_by_scope";
  const unscoped = statements.some((s) => !s.countryScope.length);
  const countryScope = unscoped ? [] : Array.from(new Set(statements.flatMap((s) => s.countryScope)));
  return { status, countryScope, statements, vague, ...(status === "unknown" && { reason: vague.length ? (unknownReason === "not_stated" ? "vague" : unknownReason) : unknownReason }) };
}

export function extractAuthorizationRequirements(input: AuthorizationInput): AuthorizationRequirements {
  const description = typeof input.description === "string" ? input.description : "";
  const sponsorship: Statement<"offered" | "not_offered" | "required">[] = [];
  const citizenship: Statement<"required" | "not_required">[] = [];
  const clearance: Statement<"required" | "not_required">[] = [];
  const vague = { sponsorship: [] as Evidence[], citizenship: [] as Evidence[], clearance: [] as Evidence[] };
  const levels: string[] = [];
  const workAuthorizationStatements: Evidence[] = [];
  let residency = false;

  // ATS fields: source-field provenance, no span.
  const ats = input.atsFields ?? {};
  const atsEvidence = (key: string, value: unknown): Evidence => ({ sourceField: `ats.${key}`, text: String(value), matched: String(value), span: null });
  if (typeof ats.visa_sponsorship === "boolean" || ats.visa_sponsorship === "required")
    sponsorship.push({ status: ats.visa_sponsorship === "required" ? "required" : ats.visa_sponsorship ? "offered" : "not_offered", countryScope: [], evidence: atsEvidence("visa_sponsorship", ats.visa_sponsorship) });
  if (typeof ats.citizenship_required === "boolean")
    citizenship.push({ status: ats.citizenship_required ? "required" : "not_required", countryScope: [], evidence: atsEvidence("citizenship_required", ats.citizenship_required) });
  const sc = ats.security_clearance;
  if (typeof sc === "boolean" || (typeof sc === "string" && sc.trim())) {
    const none = sc === false || (typeof sc === "string" && /^(?:none|no|not required|n\/a)$/i.test(sc.trim()));
    clearance.push({ status: none ? "not_required" : "required", countryScope: [], evidence: atsEvidence("security_clearance", sc) });
    if (!none && typeof sc === "string") levels.push(...Array.from(sc.matchAll(LEVELS), (m) => m[0]));
  }

  // Description clauses with their offsets.
  const cuts = [0, ...Array.from(description.matchAll(BOUNDARY), (m) => [m.index!, m.index! + m[0].length]).flat(), description.length];
  for (let i = 0; i < cuts.length; i += 2) {
    const raw = description.slice(cuts[i], cuts[i + 1]);
    const text = raw.trim();
    if (!text) continue;
    const start = cuts[i] + raw.indexOf(text);
    const ev = (m: RegExpMatchArray | null): Evidence => ({ sourceField: "description", text, matched: m ? m[0] : text, span: m ? { start: start + m.index!, end: start + m.index! + m[0].length } : { start, end: start + text.length } });
    const scope = scopeOf(text);

    if (SPONSOR_WORD.test(text) && !MARKETING.test(text)) {
      const no = text.match(NOT_OFFERED);
      const yes = text.match(OFFERED);
      if (no && NOT_OFFERED_CONTEXT.test(text)) sponsorship.push({ status: "not_offered", countryScope: scope, evidence: ev(no) });
      else if (yes && VISA_CONTEXT.test(text)) sponsorship.push({ status: "offered", countryScope: scope, evidence: ev(yes) });
      else if (VISA_CONTEXT.test(text)) vague.sponsorship.push(ev(null));
    } else if (WORK_AUTH.test(text)) workAuthorizationStatements.push(ev(text.match(WORK_AUTH)));

    if (CITIZEN.test(text) && !NOT_CITIZEN_CONTEXT.test(text)) {
      const not = text.match(CITIZEN_NOT_REQUIRED);
      if (not) citizenship.push({ status: "not_required", countryScope: scope, evidence: ev(not) });
      else if (OR_RESIDENT.test(text)) {
        residency = true;
        vague.citizenship.push(ev(null));
      }
      else if (CITIZEN_REQUIRED.test(text)) citizenship.push({ status: "required", countryScope: scope, evidence: ev(text.match(CITIZEN)) });
      else vague.citizenship.push(ev(null));
    }

    const stated = Array.from(text.matchAll(LEVELS), (m) => m[0]);
    if (CLEARANCE.test(text) && !NON_SECURITY.test(text) && (SECURITY_CONTEXT.test(text) || stated.length)) {
      const not = text.match(CLEARANCE_NOT_REQUIRED);
      if (not) clearance.push({ status: "not_required", countryScope: [], evidence: ev(not) });
      else if (CLEARANCE_REQUIRED.test(text)) {
        clearance.push({ status: "required", countryScope: [], evidence: ev(text.match(CLEARANCE)) });
        levels.push(...stated);
      }
      else vague.clearance.push(ev(null));
    }
  }

  const source = input.source != null || input.sourceRowId != null ? { source: input.source ?? null, sourceRowId: input.sourceRowId ?? null } : null;
  return {
    contractVersion,
    source,
    sponsorship: finding(sponsorship, vague.sponsorship, workAuthorizationStatements.length ? "work_authorization_only" : "not_stated"),
    citizenship: finding(citizenship, vague.citizenship, residency ? "citizenship_or_residency" : "not_stated"),
    clearance: { ...finding(clearance, vague.clearance, "not_stated"), levels: Array.from(new Set(levels)) },
    workAuthorizationStatements,
  };
}
