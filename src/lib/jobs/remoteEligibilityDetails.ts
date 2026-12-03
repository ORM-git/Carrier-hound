/**
 * Offline extraction of explicit remote allowed-country and timezone constraints (checklist #19, first slice).
 * Pure and unwired: nothing in ingestion, serving, scoring, matching, the API or the UI reads it, and it does not
 * change `remote_eligibility`.
 *
 * Contract:
 * - Sources: the location field only when it says "remote" or a worldwide word ("Remote - United States",
 *   "Anywhere"); description sentences only when they state eligibility ("based in", "located in", "reside",
 *   "eligible/authorized to work", "hire", "open to", "anywhere in", "only", "remote in/within/from/across") or a
 *   timezone (UTC/GMT offset, overlap, timezone name). Sentences about headquarters, offices, founding or
 *   incorporation are skipped. A plain location ("Berlin, Germany") and company prose are never read.
 * - Countries: only names and ISO codes from `COUNTRY_CODE_TO_NAME` (src/lib/countries.ts) plus the single-country
 *   aliases USA / U.S. / U.S.A. / UK / U.K. used by eligibility.ts. Cities and states are never mapped. ISO codes
 *   that are also US states or common words (CA, IN, DE, IL, MT, IT, NO, AT, BE, PT, SE, AE, PH) go to `ambiguous`.
 *   "New Mexico" is not Mexico and "Northern Ireland" is not Ireland. A negated or excluded country ("unable to hire
 *   in Canada") goes to `ambiguous`.
 * - Worldwide only from explicit wording (worldwide, anywhere, all regions, all time zones; "global" only in the
 *   location field). "anywhere in <country>" is that country. Worldwide never becomes a country list.
 * - Regions (EMEA, APAC, Europe, LATAM...) are `ambiguous` evidence and are never expanded into countries.
 * - Timezones are separate from countries and never add one. UTC/GMT offsets give an `offset`, a `window`
 *   ("UTC-5 to UTC+1") or an `overlap` ("4 hours of overlap with UTC-3"). Timezone names (EST, PST, CET, "Central
 *   European Time"...) have no safe offset (DST, IST/CST mean several zones), so they are `ambiguous`, never mapped.
 * - Disagreement is reported, never resolved: worldwide plus countries, statements naming different country sets,
 *   or different values of one timezone kind go to `conflicts`. Every item keeps its source field, sentence,
 *   matched text and rule.
 * - Bare "Remote" is `unknown`, as in #857.
 *   shortcut: keyword rules over sentences, 45 countries; upgrade to a clause parser / full ISO table if real postings need it.
 */
import { COUNTRY_CODE_TO_NAME } from "../countries";

export const extractorVersion = "remote-eligibility-details-v1";

export type SourceField = "location" | "description";
export type Rule = "location_remote_label" | "description_eligibility_statement" | "description_timezone_statement";

export interface Evidence {
  sourceField: SourceField;
  /** The location value or description sentence, as written. */
  sourceText: string;
  /** The exact text that matched. */
  matched: string;
  rule: Rule;
}

export interface CountryItem {
  code: string;
  evidence: Evidence;
}

export interface TimezoneItem {
  kind: "offset" | "window" | "overlap";
  /** For offset, and for overlap when it names an explicit offset (else null). */
  offsetMinutes?: number | null;
  fromOffsetMinutes?: number;
  toOffsetMinutes?: number;
  overlapHours?: number;
  evidence: Evidence;
}

export interface AmbiguousItem {
  reason: "region" | "country_code_collision" | "negated_or_excluded" | "timezone_name" | "offset_out_of_range" | "overlap_without_hours";
  evidence: Evidence;
}

export interface RemoteEligibilityDetails {
  extractorVersion: string;
  /** unknown = the text does not say. It never means "no restriction". */
  scope: "worldwide" | "countries" | "conflicting" | "unknown";
  allowedCountries: CountryItem[];
  worldwide: Evidence[];
  timezones: TimezoneItem[];
  ambiguous: AmbiguousItem[];
  conflicts: { domain: "countries" | "timezones"; evidence: Evidence[] }[];
}

export interface RemoteEligibilityInput {
  location?: string | null;
  description?: string | null;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const all = (re: RegExp, text: string) => Array.from(text.matchAll(new RegExp(re.source, re.flags)));

const ALIASES: Record<string, string> = { "U.S.A.": "US", "U.S.": "US", USA: "US", "U.K.": "GB", UK: "GB" };
const CODE_COLLISIONS = new Set(["CA", "IN", "DE", "IL", "MT", "IT", "NO", "AT", "BE", "PT", "SE", "AE", "PH"]);
// Built on first use: countries.ts re-exports eligibility.ts, so read it lazily like eligibility.ts does.
let tables: { names: RegExp; nameToCode: Record<string, string>; codes: RegExp } | undefined;
const getTables = () =>
  (tables ??= {
    names: new RegExp(`(?<!\\b(?:New|Northern)\\s)\\b(${Object.values(COUNTRY_CODE_TO_NAME).sort((a, b) => b.length - a.length).map(escape).join("|")})\\b`, "gi"),
    nameToCode: Object.fromEntries(Object.entries(COUNTRY_CODE_TO_NAME).map(([code, name]) => [name.toLowerCase(), code])),
    codes: new RegExp(`(?<![A-Za-z.])(${[...Object.keys(ALIASES), ...Object.keys(COUNTRY_CODE_TO_NAME)].sort((a, b) => b.length - a.length).map(escape).join("|")})(?![A-Za-z])`, "g"),
  });

const REGION = /\b(?:EMEA|APAC|LATAM|EU|DACH|ANZ)\b|\b(?:North America|South America|Latin America|Americas|European Union|Europe|Asia Pacific|Asia|Africa|Middle East|Nordics|Oceania)\b/gi;
const LOCATION_QUALIFIES = /\bremote\b|\b(?:worldwide|anywhere|global|all regions|all time ?zones)\b/i;
const LOCATION_WORLDWIDE = /\b(?:work from anywhere|worldwide|anywhere|global|all regions|all time ?zones)\b/gi;
const DESCRIPTION_WORLDWIDE = /\b(?:worldwide|anywhere in the world|work from anywhere|from anywhere|all regions|all time ?zones|any country)\b/gi;
const ELIGIBILITY = /\b(?:remote (?:in|within|from|across)|based in|located in|reside|residing|resident|living in|live in|eligible to work|authori[sz]ed to work|hire|hiring|open to|anywhere (?:in|within)|only)\b/i;
const REMOTE_WORDING = /\bremote\b|\bwork from\b/i;
const HQ = /\b(?:headquarter(?:s|ed)?|HQ|offices?|founded|incorporated)\b/i;
const NEGATED = /\b(?:not|cannot|can['’]t|unable|except|excluding|outside)\b/i;

const OFFSET = /\b(?:UTC|GMT)(?:\s*([+\-−])\s*(\d{1,2})(?::?(\d{2}))?)?(?!\d)/g;
const RANGE_JOIN = /^\s*(?:to|-|–|—|and|through|until)\s*$/i;
const OVERLAP = /\b(\d{1,2})\+?\s*(?:hours?|hrs?)\s+(?:of\s+)?overlap(?:\s+with\s+[^.;,]*?(?=\s+(?:is|are)\b|[.;,]|$))?|\boverlap\s+of\s+(?:at least\s+)?(\d{1,2})\s*(?:hours?|hrs?)\b/i;
const TIMEZONE_NAME = /\b(?:EST|EDT|CST|CDT|MST|MDT|PST|PDT|AKST|HST|CET|CEST|EET|EEST|WET|BST|IST|AEST|AEDT|JST|SGT|HKT)\b|\b(?:(?:Eastern|Central|Mountain|Pacific|Atlantic) (?:Standard |Daylight )?Time|Central European (?:Summer )?Time|Eastern European Time|Western European Time)\b/g;

const isAnywhereIn = (text: string, end: number) => /^\s+(?:in|within)\b/i.test(text.slice(end));

export function extractRemoteEligibilityDetails(input: RemoteEligibilityInput): RemoteEligibilityDetails {
  const result: RemoteEligibilityDetails = { extractorVersion, scope: "unknown", allowedCountries: [], worldwide: [], timezones: [], ambiguous: [], conflicts: [] };
  const countrySets: { codes: string; items: CountryItem[] }[] = [];
  const statements: { sourceField: SourceField; sourceText: string; places: Rule | null; timezones: Rule | null; worldwide: RegExp | null }[] = [];

  const location = (input.location ?? "").trim();
  if (LOCATION_QUALIFIES.test(location)) statements.push({ sourceField: "location", sourceText: location, places: "location_remote_label", timezones: "location_remote_label", worldwide: LOCATION_WORLDWIDE });
  for (const raw of (input.description ?? "").split(/\n+|(?<=[.;!?])\s+(?=[A-Z])/)) {
    const sourceText = raw.trim();
    if (!sourceText || HQ.test(sourceText)) continue;
    const eligible = ELIGIBILITY.test(sourceText);
    const timezone = new RegExp(OFFSET.source).test(sourceText) || /\boverlap\b/i.test(sourceText) || new RegExp(TIMEZONE_NAME.source).test(sourceText);
    statements.push({
      sourceField: "description",
      sourceText,
      places: eligible ? "description_eligibility_statement" : null,
      timezones: timezone ? "description_timezone_statement" : null,
      worldwide: eligible || REMOTE_WORDING.test(sourceText) ? DESCRIPTION_WORLDWIDE : null,
    });
  }

  for (const s of statements) {
    const ev = (rule: Rule, matched: string): Evidence => ({ sourceField: s.sourceField, sourceText: s.sourceText, matched, rule });
    const text = s.sourceText;

    if (s.worldwide) {
      const rule = s.places ?? (s.sourceField === "location" ? "location_remote_label" : "description_eligibility_statement");
      for (const m of all(s.worldwide, text)) if (!isAnywhereIn(text, m.index! + m[0].length)) result.worldwide.push(ev(rule, m[0]));
    }

    if (s.places) {
      const { names, nameToCode, codes } = getTables();
      const found = [
        ...all(names, text).map((m) => ({ at: m.index!, matched: m[0], code: nameToCode[m[0].toLowerCase()], collision: false })),
        ...all(codes, text).map((m) => ({ at: m.index!, matched: m[0], code: ALIASES[m[0]] ?? m[0], collision: CODE_COLLISIONS.has(m[0]) })),
      ].sort((a, b) => a.at - b.at);
      const negated = NEGATED.test(text);
      const items: CountryItem[] = [];
      for (const f of found) {
        if (f.collision) result.ambiguous.push({ reason: "country_code_collision", evidence: ev(s.places, f.matched) });
        else if (negated) result.ambiguous.push({ reason: "negated_or_excluded", evidence: ev(s.places, f.matched) });
        else if (!items.some((i) => i.code === f.code)) items.push({ code: f.code, evidence: ev(s.places, f.matched) });
      }
      for (const m of all(REGION, text)) result.ambiguous.push({ reason: "region", evidence: ev(s.places, m[0]) });
      if (items.length) countrySets.push({ codes: items.map((i) => i.code).sort().join(","), items });
    }

    if (s.timezones) {
      const rule = s.timezones;
      const offsets = all(OFFSET, text).map((m) => {
        const minutes = m[1] ? (m[1] === "+" ? 1 : -1) * (Number(m[2]) * 60 + Number(m[3] ?? 0)) : 0;
        return { at: m.index!, end: m.index! + m[0].length, raw: m[0], minutes, valid: minutes >= -12 * 60 && minutes <= 14 * 60 };
      });
      for (const o of offsets) if (!o.valid) result.ambiguous.push({ reason: "offset_out_of_range", evidence: ev(rule, o.raw) });
      const valid = offsets.filter((o) => o.valid);
      for (const m of all(TIMEZONE_NAME, text)) result.ambiguous.push({ reason: "timezone_name", evidence: ev(rule, m[0]) });
      const overlap = text.match(OVERLAP);
      if (overlap) result.timezones.push({ kind: "overlap", overlapHours: Number(overlap[1] ?? overlap[2]), offsetMinutes: valid[0]?.minutes ?? null, evidence: ev(rule, overlap[0]) });
      else if (/\boverlap\b/i.test(text)) result.ambiguous.push({ reason: "overlap_without_hours", evidence: ev(rule, "overlap") });
      else if (valid.length >= 2 && RANGE_JOIN.test(text.slice(valid[0].end, valid[1].at)))
        result.timezones.push({ kind: "window", fromOffsetMinutes: valid[0].minutes, toOffsetMinutes: valid[1].minutes, evidence: ev(rule, text.slice(valid[0].at, valid[1].end)) });
      else for (const o of valid) result.timezones.push({ kind: "offset", offsetMinutes: o.minutes, evidence: ev(rule, o.raw) });
    }
  }

  // Countries in first-seen order; statements that disagree are kept and reported.
  for (const set of countrySets) for (const item of set.items) if (!result.allowedCountries.some((c) => c.code === item.code)) result.allowedCountries.push(item);
  const countryEvidence = countrySets.flatMap((s) => s.items.map((i) => i.evidence));
  if (result.worldwide.length && countryEvidence.length) result.conflicts.push({ domain: "countries", evidence: [...result.worldwide, ...countryEvidence] });
  else if (new Set(countrySets.map((s) => s.codes)).size > 1) result.conflicts.push({ domain: "countries", evidence: countryEvidence });
  for (const kind of ["offset", "window", "overlap"] as const) {
    const items = result.timezones.filter((t) => t.kind === kind);
    if (new Set(items.map((t) => `${t.offsetMinutes}|${t.fromOffsetMinutes}|${t.toOffsetMinutes}|${t.overlapHours}`)).size > 1) result.conflicts.push({ domain: "timezones", evidence: items.map((t) => t.evidence) });
  }

  result.scope = result.worldwide.length && result.allowedCountries.length ? "conflicting" : result.allowedCountries.length ? "countries" : result.worldwide.length ? "worldwide" : "unknown";
  return result;
}
