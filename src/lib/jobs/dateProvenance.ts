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
const EXPLICIT_OFFSET = /(Z|[+-]\d{2}:?\d{2})$/i;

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
  if (EXPLICIT_OFFSET.test(s)) {
    const iso = toIso(Date.parse(s));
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
