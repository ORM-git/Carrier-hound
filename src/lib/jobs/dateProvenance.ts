/**
 * Row 38: timezone provenance for source posting dates.
 * OFFLINE CONTRACT, unwired: nothing imports this outside its test.
 *
 * Why: normalizeDate (scripts/utils/sanitizer.ts) calls `new Date(input)`. For a naive
 * datetime string with no offset ("2026-11-01 10:30:00") JavaScript parses it in the
 * SERVER'S local timezone, so the same source date becomes a different instant depending
 * on which machine ran the scrape, and nothing records which assumption was made. This
 * contract makes the assumption explicit and deterministic instead:
 *  - offset/Z present           -> exact instant, "explicit-offset"
 *  - YYYY-MM-DD                 -> UTC midnight, day precision only, "date-only-utc"
 *  - ISO naive datetime         -> assumed UTC, provenance says the source tz is unknown
 *  - number (ms epoch) / Date   -> exact instant, "exact-instant"
 *  - anything else non-empty    -> never guessed: "unsupported-format" or "invalid", iso null
 *
 * Wiring points when a later PR adopts it: scripts/ingest.ts posted_at normalizeDate calls
 * and the Python fetchers' posted_at parsing. Historical repair (re-deriving provenance for
 * rows already stored, and any provenance column) is a DB decision for the owner and is out
 * of scope here.
 */
export const DATE_PROVENANCE_VERSION = "date-provenance-v1";

export type TzProvenance =
  | "missing" // no usable source date; posted_at stays null (#761)
  | "invalid" // present but not a real date; posted_at stays null (#761)
  | "unsupported-format" // non-ISO source format; a source mapping must declare it, never guessed
  | "explicit-offset" // source carried its own offset/Z; instant is exact
  | "date-only-utc" // YYYY-MM-DD: UTC midnight, day precision only, not a real instant
  | "naive-datetime-assumed-utc" // ISO datetime with no offset: assumed UTC, true source tz unknown
  | "exact-instant"; // number (ms epoch) or Date object: already an exact instant

/** Every allowed value, for the persisted column's CHECK constraint parity (20261206i). */
export const TZ_PROVENANCE_VALUES: readonly TzProvenance[] = [
  "missing",
  "invalid",
  "unsupported-format",
  "explicit-offset",
  "date-only-utc",
  "naive-datetime-assumed-utc",
  "exact-instant",
];

export interface DateWithProvenance {
  iso: string | null;
  tzProvenance: TzProvenance;
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const ISO_NAIVE_DATETIME = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?$/;
const EXPLICIT_OFFSET = /(Z|[+-]\d{1,2}:?\d{2})$/i;

/**
 * A trailing numeric offset whose hour has one digit ("+5:30") names the same instant as "+05:30", and every parser
 * here wants two. V8 reads "+05:30" and rejects or ignores "+5:30", which is how `Jan 15, 2026 10:30 GMT+5:30` came
 * out as 10:30Z - the wall clock read as UTC, five and a half hours wrong, with the zone silently dropped. Padding the
 * token before anything looks at it keeps the string's own zone the one that answers.
 */
const TRAILING_OFFSET = /([+-])(\d{1,2}):?(\d{2})$/;
export function padTrailingOffset(input: string): string {
  return input.replace(TRAILING_OFFSET, (_m, sign: string, hour: string, minute: string) => `${sign}${hour.padStart(2, "0")}:${minute}`);
}

/**
 * Row 168: the named zones a board actually prints, and the offset each one names.
 *
 * V8 reads only a handful of abbreviations - GMT, UTC, EST/EDT, CST/CDT, MST/MDT, PST/PDT and
 * `UTC+05:30` - and returns Invalid Date for everything else, so `new Date("Jan 15, 2026 10:30 IST")`
 * was null while the same instant written `GMT+0530` parsed. For an India-first corpus that dropped
 * posted_at on every row a board dated with a named zone, silently: the row ingested and sorted wrong.
 *
 * An abbreviation that names more than one offset is the whole risk here, so each one below carries the
 * reading this corpus takes and the reason:
 *  - IST is India (+05:30), not Israel (+02:00) or Ireland (+01:00). India-first corpus, and the boards
 *    that print IST are Indian employers. This is the row's own case.
 *  - BST is British Summer Time (+01:00), not Bangladesh (+06:00). UK boards print BST; a Bangladesh
 *    board printing BST is rare, and the two are indistinguishable in the string.
 *  - CST is US Central (-06:00), which is how V8 itself reads CST, so the two lanes and the native path
 *    cannot disagree. A board meaning China Standard Time must print `+08:00` or `CST (China)`; guessing
 *    +08:00 here would be wrong for every US board instead.
 *  - AST is left OUT on purpose: Atlantic (-04:00) and Arabia (+03:00) are seven hours apart, and a
 *    seven-hour guess is worse than the null this row exists to remove. Same for any abbreviation whose
 *    offsets differ by more than an hour and whose common reading is not obvious.
 *
 * An abbreviation that is not in this table is not resolved: the string still returns null rather than a
 * guessed instant. A null date is recoverable; a wrong one is a lie in the corpus.
 */
export const NAMED_ZONE_OFFSETS: Readonly<Record<string, string>> = Object.freeze({
  // UTC family and Europe
  UTC: "+00:00",
  GMT: "+00:00",
  WET: "+00:00",
  WEST: "+01:00",
  BST: "+01:00",
  CET: "+01:00",
  CEST: "+02:00",
  EET: "+02:00",
  EEST: "+03:00",
  MSK: "+03:00",
  // South Asia
  IST: "+05:30",
  PKT: "+05:00",
  NPT: "+05:45",
  BDT: "+06:00",
  // South-East and East Asia
  ICT: "+07:00",
  WIB: "+07:00",
  SGT: "+08:00",
  HKT: "+08:00",
  MYT: "+08:00",
  PHT: "+08:00",
  JST: "+09:00",
  KST: "+09:00",
  // Oceania
  AWST: "+08:00",
  ACST: "+09:30",
  ACDT: "+10:30",
  AEST: "+10:00",
  AEDT: "+11:00",
  CHST: "+10:00",
  NZST: "+12:00",
  NZDT: "+13:00",
  // Africa
  WAT: "+01:00",
  CAT: "+02:00",
  SAST: "+02:00",
  EAT: "+03:00",
  // Americas (the US abbreviations are here for the Python lane and for parity, not because V8 needs them)
  NST: "-03:30",
  BRT: "-03:00",
  ART: "-03:00",
  CLT: "-04:00",
  COT: "-05:00",
  PET: "-05:00",
  EST: "-05:00",
  EDT: "-04:00",
  CST: "-06:00",
  CDT: "-05:00",
  MST: "-07:00",
  MDT: "-06:00",
  PST: "-08:00",
  PDT: "-07:00",
  AKST: "-09:00",
  AKDT: "-08:00",
  HST: "-10:00",
});

/** A trailing zone token: 2-5 letters, standing alone at the end of the string, optionally before a comma. */
const NAMED_ZONE_SUFFIX = /(?:^|[\s,])([A-Za-z]{2,5})(,?\s*)$/;

/**
 * A zone in brackets - "(IST)", "[IST]", "(India Standard Time)" - optionally before a trailing comma.
 *
 * Row 435 (28 Dec 2026). "Jan 15, 2026 10:30 (IST)" names the same instant as the bare form, and the suffix rule above
 * never sees it: the last character is the closing bracket, so the token is not at the end of the string. What happens
 * next depends on the caller, and the one that matters is the write path. `normalizeDateWithProvenance` answers null,
 * and `normalizeDate` (scripts/utils/sanitizer.ts:1435, which scripts/ingest.ts:5508 uses for jobs.posted_at) then
 * falls through to `parseLegacyDateInUtc`, which appends " UTC" and lets V8 parse the string. V8 ignores the
 * parenthetical and reads the wall clock as UTC, so the row is stored at 10:30Z instead of 05:00Z: the posting date is
 * five and a half hours late, and a wrong instant looks like data.
 *
 * Only a token the offset table (or the two full Indian names) already knows is unwrapped, so "(Remote)" and any other
 * parenthetical are left exactly as they were: this is not a licence to strip every trailing bracket.
 */
const TRAILING_BRACKETED_ZONE = /[(\[{]\s*([A-Za-z][A-Za-z\s/]{1,38}?)\s*[)\]}](\s*,?\s*)$/;

function unwrapTrailingBracketedZone(input: string): string {
  const match = TRAILING_BRACKETED_ZONE.exec(input);
  if (!match) return input;
  const token = match[1].trim().replace(/\s+/g, " ");
  const known =
    NAMED_ZONE_OFFSETS[token.toUpperCase()] !== undefined ||
    /^(?:Asia\/(?:Kolkata|Calcutta)|India Standard Time)$/i.test(token);
  if (!known) return input;
  return `${input.slice(0, match.index)} ${token}${match[2]}`;
}

/**
 * Rewrite a trailing named zone to the offset it names, so every parser downstream sees a numeric offset.
 * Null when the string names no zone this table knows, which leaves the caller's existing behaviour intact.
 */
export function resolveNamedZone(
  input: string,
): { rewritten: string; zone: string; offset: string } | null {
  // A zone the source put in brackets is the same statement as a bare one (row 435): unwrap it first, so the suffix
  // rule below sees the token it already knows how to rewrite.
  input = unwrapTrailingBracketedZone(input);
  // The Indian zone's two full names say what "IST" says, with no second reading.
  input = input.replace(/(?:Asia\/(?:Kolkata|Calcutta)|India Standard Time)(?=,?\s*$)/i, "IST");
  const match = NAMED_ZONE_SUFFIX.exec(input);
  if (!match) return null;
  const zone = match[1].toUpperCase();
  const offset = NAMED_ZONE_OFFSETS[zone];
  if (!offset) return null;
  // Everything before the token, without the space that separated it: "10:30 IST" -> "10:30+05:30".
  const tokenStart = match.index + match[0].length - match[2].length - match[1].length;
  // With no hh:mm before it, the offset needs "GMT": V8 rejects "Jan 15, 2026+05:30" (row 168).
  const before = input.slice(0, tokenStart).trimEnd();
  const rewritten = `${before}${/\d:\d/.test(before) ? "" : " GMT"}${offset}`;
  return { rewritten, zone, offset };
}

function toIso(ms: number): string | null {
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

export function normalizeDateWithProvenance(
  input: string | number | Date | null | undefined,
): DateWithProvenance {
  if (input == null || (typeof input === "string" && !input.trim())) {
    return { iso: null, tzProvenance: "missing" };
  }
  if (input instanceof Date) {
    const ms = input.getTime();
    return Number.isNaN(ms)
      ? { iso: null, tzProvenance: "invalid" }
      : { iso: input.toISOString(), tzProvenance: "exact-instant" };
  }
  if (typeof input === "number") {
    if (!Number.isFinite(input)) return { iso: null, tzProvenance: "invalid" };
    return { iso: new Date(input).toISOString(), tzProvenance: "exact-instant" };
  }
  const s = input.trim();
  const offsetPadded = padTrailingOffset(s);
  if (EXPLICIT_OFFSET.test(offsetPadded)) {
    const iso = toIso(Date.parse(offsetPadded));
    return iso ? { iso, tzProvenance: "explicit-offset" } : { iso: null, tzProvenance: "invalid" };
  }
  // Row 168: a string that names its zone in words ("... 10:30 IST") names an exact instant just as
  // surely as one that carries +05:30, so it is resolved here, before the ISO shapes, and reported as
  // explicit-offset rather than unsupported-format. An unknown abbreviation falls through unchanged.
  const namedZone = resolveNamedZone(s);
  if (namedZone) {
    const iso = toIso(Date.parse(namedZone.rewritten));
    return iso ? { iso, tzProvenance: "explicit-offset" } : { iso: null, tzProvenance: "invalid" };
  }
  if (DATE_ONLY.test(s)) {
    // Date-only ISO is defined as UTC midnight by the spec; it is a day, not an instant.
    const iso = toIso(Date.parse(s));
    return iso ? { iso, tzProvenance: "date-only-utc" } : { iso: null, tzProvenance: "invalid" };
  }
  if (ISO_NAIVE_DATETIME.test(s)) {
    // No offset in the source: assume UTC deterministically instead of the server-local
    // interpretation `new Date(s)` would apply, and record that the true tz is unknown.
    const asUtc = s.replace(" ", "T") + "Z";
    const iso = toIso(Date.parse(asUtc));
    return iso
      ? { iso, tzProvenance: "naive-datetime-assumed-utc" }
      : { iso: null, tzProvenance: "invalid" };
  }
  // US-style, month-name or any other format: parsing it would silently depend on server
  // locale/tz. Report it so a source mapping can declare the format; never guess.
  return { iso: null, tzProvenance: "unsupported-format" };
}
