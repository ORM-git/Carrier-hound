/**
 * A row carries ONE location string (jobs.location). Some sources pack several places into it, separated by ";"
 * or "|" ("New York, NY; Austin, TX", "London | Manchester"). The card shows the first place and "+N more", the
 * way Jobright does, but only when the string itself lists more than one place: nothing is inferred, and a single
 * place never grows a count.
 *
 * Data, 14 Dec: 32,786 active rows carry ";" and 5,040 carry "|" - the only two separators used for this. Commas
 * are part of a place ("City, State"), never a separator.
 */
const SEPARATORS = /[;|]/;

export interface LocationSummary {
  /** The first place, as the source wrote it. */
  primary: string;
  /** How many further places the string lists (0 when it lists one). */
  extra: number;
  /** Every place in the string, in order, deduplicated. */
  all: string[];
}

export function locationSummary(location: string | null | undefined): LocationSummary {
  const raw = (location || "").trim();
  if (!raw) return { primary: "", extra: 0, all: [] };
  if (!SEPARATORS.test(raw)) return { primary: raw, extra: 0, all: [raw] };
  const parts = Array.from(
    new Set(
      raw
        .split(SEPARATORS)
        .map((p) => p.trim())
        .filter(Boolean),
    ),
  );
  if (parts.length <= 1) return { primary: parts[0] ?? raw, extra: 0, all: parts.length ? parts : [raw] };
  return { primary: parts[0], extra: parts.length - 1, all: parts };
}

/**
 * The place a phone card chip can hold: the city, not the whole postal line.
 *
 * Main, 14 Dec: the chip holds 115px of text at 360 and "Ahmedabad, Gujarat, India" needs 183px, so every phone card
 * cut the place to "Ahmedabad, G...". Padding cannot close 68px. The city is what a person scans in a list; state and
 * country are what they read after they open the job, and the detail keeps the full place.
 *
 * Never blank, in this order: the first place segment the source wrote (the city in "City, State, Country"), then the
 * country the row carries, then the first place again, and the caller keeps its own "Unlisted" when even that is
 * empty. A row that lists a state first ("Karnataka, India") shows "Karnataka": it is the first place that row
 * states, and guessing which segment is a city would need a gazetteer the app does not have.
 */
/**
 * The display form of a place name, so one row's "BENGALURU" and another's "bangalore" do not read as two cities
 * (row 89, live at 390: Bengaluru on one card, bangalore on the next).
 *
 * The rule, and it is deliberately conservative - this is a display fix, not a data rewrite:
 *  - a word of two letters or fewer is left alone, because US, UK and LA are acronyms and "Us" is not a place;
 *  - a word with a capital anywhere but its first letter is left alone, because McAllen, DeKalb and iPhone are
 *    written that way on purpose and title-casing them would be the bug this is fixing, in the other direction;
 *  - a word carrying anything that is not a letter, apostrophe, full stop or hyphen is left alone, so "St. Louis",
 *    "Baden-Württemberg" and anything with a digit or an ampersand survive untouched;
 *  - everything else is title-cased, which turns "bangalore" into "Bangalore" and leaves "Remote" exactly as it is.
 * Applied to the label only: nothing stored changes, and what a masked card shows is not touched.
 */
export function displayPlace(value: string): string {
  const trimmed = (value || "").trim();
  if (!trimmed) return trimmed;
  return trimmed
    .split(/(\s+)/)
    .map((word) => {
      if (!/[A-Za-z]/.test(word)) return word;
      if (/[^A-Za-z.'-]/.test(word)) return word;
      if (word.length <= 2) return word;
      // Mixed casing only: McAllen and DeKalb carry a deliberate interior capital, while BENGALURU is a source
      // shouting and is exactly what this fixes.
      if (/[a-z]/.test(word) && /[A-Z]/.test(word.slice(1))) return word;
      return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
    })
    .join("");
}

export function cityLabel(location: string | null | undefined, country?: string | null): string {
  const primary = locationSummary(location).primary;
  const first = (primary.split(",")[0] || "").trim();
  if (first) return displayPlace(first);
  const c = (country || "").trim();
  if (c) return displayPlace(c);
  return primary;
}
