/**
 * Owner 9 Dec (11:44-11:48): the locked Preference-sheet exclusions must really work or be removed. This module is
 * the "really work" half for four of them. One flag: PREFERENCE_EXCLUSIONS_ENABLED (server, strict "true", OFF).
 *
 * Honesty rules (owner's own words, via main):
 * - Clearance / citizen-only: a job drops out ONLY when its stored work_authorization_requirements classification
 *   says requirement_stated (the deterministic description classifier in workAuthorizationRequirements.ts - exact
 *   quoted statements, never a guess). Unknown, ambiguous, stated_no and unclassified rows stay visible.
 * - Individual contributor vs manager (title rule): manager/head/director/VP/lead-of-people titles = manager; clear
 *   IC titles = IC; anything unclear stays visible under BOTH choices. So "manager" excludes only clear-IC titles
 *   and "ic" excludes only clear-manager titles.
 * - Staffing agencies: a curated list of unambiguous staffing/recruiting agency names matched on the company name.
 *   Consultancies are NOT assumed to be agencies; any company not on the list stays visible.
 *
 * All four are expressed as SQL filters on the existing query (PostgREST), so pagination, cursors and counts stay
 * exact - no app-side window shrinking. The JS classifiers below exist for tests and for the live verification
 * checklist; the route asserts the generated filter text.
 */

// --- Title rule ---------------------------------------------------------------------------------------------

/** Manager/leadership signals. Word-ish fragments safe for ILIKE (%...%) matching. */
export const MANAGER_TITLE_ILIKE = [
  "%manager%",
  "%director%",
  "%head of%",
  "%vice president%",
  "vp %",
  "% vp %",
  "% vp",
  "%chief%",
  "%superintendent%",
  "%team lead%",
  "%people lead%",
  "%engineering lead%",
  "%general manager%",
];

/**
 * Clear individual-contributor signals.
 *
 * The first seventeen were engineering-shaped, and that was the whole list: measured on the active corpus 13 Dec 2026,
 * the titles that classified as `unclear` were dominated by go-to-market, retail, healthcare and service roles - account
 * executive 1,230, customer service representative 743, sales development representative 714, business development
 * representative 694, enterprise account executive 660, sales representative 457, executive assistant 392, plus the
 * frontline long tail (personal trainer 5,518, deli clerk 1,100, in-store shopper 766, barista, cook, caregiver,
 * physical therapist, medical assistant). Every one of those is an individual contributor, so leaving them `unclear` made
 * "Manager" and "Individual contributor" return the same rows on any pool with sales or service jobs in it.
 *
 * Families below come from that sample, not from a guess at what a job title might be. A title carrying both signals is
 * manager-led (see classifyTitleTrack), so "%executive%" does not pull "Chief Executive Officer" out of manager.
 */
export const IC_TITLE_ILIKE = [
  "%engineer%",
  "%developer%",
  "%programmer%",
  "%analyst%",
  "%designer%",
  "%intern%",
  "%scientist%",
  "%architect%",
  "%consultant%",
  "%specialist%",
  "%coordinator%",
  "%technician%",
  "%accountant%",
  "%writer%",
  "%tester%",
  "%qa %",
  "%associate%",
  // Go-to-market
  "%representative%",
  "%executive%",
  "%sales%",
  "%recruiter%",
  "%marketer%",
  "%marketing%",
  // Service, retail and healthcare
  "%assistant%",
  "%therapist%",
  "%practitioner%",
  "%nurse%",
  "%clerk%",
  "%stocker%",
  "%crew%",
  "%team member%",
  "%barista%",
  "%cook%",
  "%baker%",
  "%server%",
  "%shopper%",
  "%trainer%",
  "%caregiver%",
  "%driver%",
  "%dispatcher%",
  "%worker%",
  "%social worker%",
  // General
  "%operations%",
  "%support%",
  "%entry level%",
];

const ilikeAny = (value: string, patterns: string[]): boolean => {
  const v = value.toLowerCase();
  return patterns.some((p) => v.includes(p.replace(/%/g, "").toLowerCase()));
};

export type TitleTrack = "manager" | "ic" | "unclear";

/** JS mirror of the SQL rule, for tests and verification. */
export function classifyTitleTrack(title: string | null | undefined): TitleTrack {
  if (!title) return "unclear";
  const manager = ilikeAny(title, MANAGER_TITLE_ILIKE);
  const ic = ilikeAny(title, IC_TITLE_ILIKE);
  if (manager) return "manager"; // a title with both signals (e.g. "Engineering Manager") is manager-led
  if (ic) return "ic";
  return "unclear";
}

// --- Staffing agencies --------------------------------------------------------------------------------------

/** Curated, unambiguous staffing/recruiting agencies. Lowercase; matched case-insensitively on WORD BOUNDARIES
 * (QA2 r397): "hays" must not hide "Haystack". PostgreSQL ARE \y = JS \b for these word-char names. */
export const STAFFING_AGENCY_NAMES = [
  "robert half",
  "randstad",
  "adecco",
  "kelly services",
  "manpowergroup",
  "manpower",
  "hays",
  "michael page",
  "page personnel",
  "kforce",
  "teksystems",
  "insight global",
  "aerotek",
  "apex systems",
  "cybercoders",
  "allegis",
  "robert walters",
  "huxley",
  "computer futures",
];

const escapeRegex = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Words that may follow an agency name in a company's own legal or trading name ("Randstad India",
 * "TEKsystems Global Services", "Hays plc"). A listed name followed by anything else is treated as a
 * different company: "Huxley Bertram Engineering" is an engineering firm, not the agency Huxley.
 */
const AGENCY_CONTINUATIONS = new Set([
  "inc", "incorporated", "ltd", "limited", "llc", "plc", "corp", "corporation", "co", "company",
  "group", "global", "services", "service", "solutions", "international", "staffing", "recruitment",
  "recruiting", "consulting", "consultants", "personnel", "resourcing", "resources", "talent",
  "technologies", "technology", "systems", "partners", "search", "executive",
  "india", "usa", "us", "uk", "canada", "australia", "ireland", "singapore", "emea", "americas", "apac",
]);

/** Normalised comparison form: lowercase, punctuation to spaces, collapsed, trimmed. */
const normaliseCompany = (s: string): string =>
  s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/**
 * True when the company's name IS a listed agency, or begins with one and continues only with a corporate
 * suffix. A bare word match anywhere in the name is not enough: it hides real employers such as
 * "Fort Hays Tech | North Central" (matched "hays") and "Huxley Bertram Engineering" (matched "huxley").
 */
export function isStaffingAgency(company: string | null | undefined): boolean {
  if (!company) return false;
  const norm = normaliseCompany(company);
  if (!norm) return false;
  for (const name of STAFFING_AGENCY_NAMES) {
    const agency = normaliseCompany(name);
    if (norm === agency) return true;
    if (norm.startsWith(agency + " ")) {
      const rest = norm.slice(agency.length + 1).split(" ")[0];
      if (AGENCY_CONTINUATIONS.has(rest)) return true;
    }
  }
  return false;
}

/**
 * PostgREST imatch pattern for one agency name (imatch is a case-insensitive POSIX regex). Same rule as
 * isStaffingAgency: the name must be the whole company or the start of it followed by a corporate suffix.
 */
export const staffingImatchPattern = (name: string): string => {
  const agency = escapeRegex(normaliseCompany(name)).replace(/ /g, "[^a-z0-9]+");
  const continuations = Array.from(AGENCY_CONTINUATIONS).join("|");
  return `^${agency}([^a-z0-9]+(${continuations})([^a-z0-9]|$).*)?$`;
};

// --- PostgREST filter builder --------------------------------------------------------------------------------

export const PREFERENCE_EXCLUSIONS_FLAG = "PREFERENCE_EXCLUSIONS_ENABLED";

export interface PreferenceExclusions {
  excludeClearance?: boolean;
  excludeCitizenOnly?: boolean;
  /** "manager" hides clear-IC titles; "ic" hides clear-manager titles; anything else is no filter. */
  roleTrack?: string | null;
  excludeStaffingAgencies?: boolean;
}

export function parsePreferenceExclusionParams(params: URLSearchParams): PreferenceExclusions {
  const on = (k: string) => params.get(k) === "true";
  const track = params.get("roleTrack");
  return {
    excludeClearance: on("excludeClearance"),
    excludeCitizenOnly: on("excludeCitizenOnly"),
    roleTrack: track === "manager" || track === "ic" ? track : null,
    excludeStaffingAgencies: on("excludeStaffing"),
  };
}

export function preferenceExclusionsActive(x: PreferenceExclusions): boolean {
  return Boolean(x.excludeClearance || x.excludeCitizenOnly || x.roleTrack || x.excludeStaffingAgencies);
}

/** Client-side serializer: saved exclusions to request params (server ignores them while the flag is off). */
export function appendPreferenceExclusionParams(params: URLSearchParams, x: PreferenceExclusions | undefined | null): void {
  if (!x) return;
  if (x.excludeClearance) params.set("excludeClearance", "true");
  if (x.excludeCitizenOnly) params.set("excludeCitizenOnly", "true");
  if (x.roleTrack === "ic" || x.roleTrack === "manager") params.set("roleTrack", x.roleTrack);
  if (x.excludeStaffingAgencies) params.set("excludeStaffing", "true");
}

/** Escapes a value for use inside a PostgREST or()/and() group (commas and parens are structural there). */
const safe = (v: string) => v.replace(/[(),."']/g, " ");

const WAR = "work_authorization_requirements";

/**
 * Applies the active exclusions to a PostgREST query builder (supabase-js chaining API).
 * Rows with NULL/unknown classification are always kept (owner's honesty rule).
 */
export function applyPreferenceExclusions<Q extends { or: (f: string) => Q; not: (c: string, o: string, v: unknown) => Q }>(
  q: Q,
  x: PreferenceExclusions
): Q {
  let out = q;
  if (x.excludeClearance) {
    // Three terms: the whole classification column is NULL, or the sub-status is NULL (partially classified row),
    // or the sub-status is anything but requirement_stated. A bare `neq` against a NULL sub-status is NULL in SQL
    // three-valued logic and would hide unknown rows - the owner's honesty rule forbids that.
    out = out.or(`${WAR}.is.null,${WAR}->clearance->>status.is.null,${WAR}->clearance->>status.neq.requirement_stated`);
  }
  if (x.excludeCitizenOnly) {
    out = out.or(`${WAR}.is.null,${WAR}->citizenship->>status.is.null,${WAR}->citizenship->>status.neq.requirement_stated`);
  }
  if (x.roleTrack === "manager") {
    // Keep: NOT any clear-IC signal, or a manager signal (a title with both signals is manager-led).
    const noIc = `and(${IC_TITLE_ILIKE.map((p) => `title.not.ilike.${safe(p)}`).join(",")})`;
    const mgr = `or(${MANAGER_TITLE_ILIKE.map((p) => `title.ilike.${safe(p)}`).join(",")})`;
    out = out.or(`${noIc},${mgr}`);
  } else if (x.roleTrack === "ic") {
    // Keep: no manager signal at all. A title with both signals ("Engineering Manager") is manager-led, so it hides.
    out = out.or(`and(${MANAGER_TITLE_ILIKE.map((p) => `title.not.ilike.${safe(p)}`).join(",")})`);
  }
  if (x.excludeStaffingAgencies) {
    // Word-bounded regex (imatch = ~*): a listed name inside a longer word ("hays" in "Haystack") must not hide it.
    for (const name of STAFFING_AGENCY_NAMES) {
      out = out.not("company", "imatch", staffingImatchPattern(name));
    }
  }
  return out;
}
