import {
  COUNTRY_TOKENS,
  NON_CITY_TOKENS,
  matchCityToken,
  scanTextForCities,
  normaliseCityToken,
  type GazetteerCity,
} from "./cityGazetteer";

/**
 * City extraction (13 Dec 2026).
 *
 * Measured on the corpus that day: `city`, `city_source` and `city_status` are null on all 682,520 active rows. Every
 * place-wise number the product shows is derived from the location string at query time, and nothing records where a
 * city came from. That is the difference between a field that can be audited and one that has to be trusted.
 *
 * So this extractor returns, for every row, a city or a null AND the reason. Three rules decide everything:
 *
 * 1. **Location beats title beats description.** A city read off the location is what the employer published; a city
 *    inferred from a title is weaker and says so in `source`.
 * 2. **A guess is worse than a null.** "India" stays null, "Hybrid" stays null, and a name shared by several cities
 *    stays null unless the location's own state or country segment picks one out. A null can be counted and reported
 *    as the ceiling on place-wise search; a guess looks like data.
 * 3. **Remote is a dimension, not a city.** A remote job keeps `remote: true` and no city, so a place filter can
 *    include or exclude it deliberately instead of the row vanishing from every city view.
 */
export type CitySource = "location" | "title" | "description";
export type CityStatus = "extracted" | "ambiguous" | "unextractable";

export interface ExtractedCity {
  cityId: string | null;
  cityName: string | null;
  countryCode: string | null;
  source: CitySource | null;
  status: CityStatus;
  remote: boolean;
  /** Why the city is null, in a form a report can group by. Empty when a city was found. */
  reason: string;
}

export interface CityExtractionInput {
  location?: string | null;
  title?: string | null;
  description?: string | null;
  /** The row's own remote flag, when it has one. */
  remote?: boolean | null;
  /**
   * Whether a title or a description may be read for a city. Off by default, and off for waves 1 and 2: the weaker
   * sources contributed 0.6% of extractions on a 3,000-row sample and one in eleven of those was visibly wrong
   * ("Senior Solution Engineer" became Nice, France). A wrong city is worse than a null - a null is counted, a wrong
   * city shows a reader filtering Gurugram something in France - so text sources earn their way in with their own
   * measurement, not by being available.
   */
  allowTextSources?: boolean;
}

const REMOTE_ONLY = /^\s*(remote|worldwide|anywhere|work from anywhere|wfh|home ?based|telecommute|distributed|virtual)\s*$/i;
const REMOTE_MENTION = /\b(remote|worldwide|anywhere|work from anywhere|wfh|home ?based|telecommute|distributed)\b/i;
/** Trailing words that decorate a city name without changing it ("San Francisco Office", "Stockholm HQ"). */
const TRAILING_DECORATION = /\s+(office|hq|headquarters|campus|city|metro|metropolitan area|area|branch|site)$/i;
/** Separators between two places in one field: "San Francisco; New York City". */
const MULTI_SEPARATORS = /[;|]/;
/** Prefix forms that put the city last: "India - Bengaluru", "United States > Arizona > Phoenix". */
const PREFIX_SEPARATORS = /\s+[-–>]\s+|\s*>\s*/;

const clean = (value: string | null | undefined): string => String(value ?? "").replace(/\s+/g, " ").trim();

const stripParentheticals = (value: string): string => value.replace(/\([^)]*\)/g, " ").replace(/\s+/g, " ").trim();

const undecorate = (token: string): string[] => {
  const out = [token];
  const stripped = token.replace(TRAILING_DECORATION, "").trim();
  if (stripped && stripped !== token) out.push(stripped);
  const lastPrefixed = token.split(PREFIX_SEPARATORS).pop()?.trim();
  if (lastPrefixed && lastPrefixed !== token) {
    out.push(lastPrefixed);
    const undecorated = lastPrefixed.replace(TRAILING_DECORATION, "").trim();
    if (undecorated && undecorated !== lastPrefixed) out.push(undecorated);
  }
  return out;
};

type LocationResult =
  | { kind: "city"; city: GazetteerCity }
  | { kind: "ambiguous"; reason: string; candidates: GazetteerCity[] }
  | { kind: "none"; reason: string };

function cityFromLocation(location: string): LocationResult {
  if (!location) return { kind: "none", reason: "no_location" };
  const bare = stripParentheticals(location);
  if (REMOTE_ONLY.test(bare)) return { kind: "none", reason: "remote_only" };

  // Two or more places in one field is a multi-site posting. One city cannot be true of it.
  const parts = bare.split(MULTI_SEPARATORS).map((p) => p.trim()).filter(Boolean);
  if (parts.length > 1) {
    const resolved = parts.map((p) => matchCityToken(p.split(",")[0], p.split(",").slice(1)));
    const cities = resolved.filter((r): r is { kind: "match"; city: GazetteerCity } => r.kind === "match");
    const ids = new Set(cities.map((c) => c.city.id));
    if (ids.size === 1 && cities.length === parts.length) return { kind: "city", city: cities[0].city };
    return { kind: "ambiguous", reason: "multi_city", candidates: cities.map((c) => c.city) };
  }

  const segments = bare.split(",").map((s) => s.trim()).filter(Boolean);
  const token = segments[0] ?? "";
  const context = segments.slice(1);
  for (const candidate of undecorate(token)) {
    const match = matchCityToken(candidate, context);
    if (match.kind === "match") return { kind: "city", city: match.city };
    if (match.kind === "ambiguous") return { kind: "ambiguous", reason: "ambiguous_name", candidates: match.candidates };
  }

  const normalised = normaliseCityToken(token);
  if (NON_CITY_TOKENS.has(normalised) || COUNTRY_TOKENS.has(normalised)) return { kind: "none", reason: "not_a_city" };
  if (segments.length > 1) return { kind: "none", reason: "unknown_city_with_region" };
  return { kind: "none", reason: "unknown_token" };
}

function cityFromText(text: string): { cities: GazetteerCity[]; several: boolean } {
  const scan = scanTextForCities(text);
  return { cities: scan.cities, several: scan.namesSeveralPlaces };
}

/**
 * Extract one row's city. Pure: no database, no clock, no environment. The same input always gives the same output,
 * which is what makes a backfill re-runnable and its counts comparable between waves.
 */
export function extractCity(input: CityExtractionInput): ExtractedCity {
  const location = clean(input.location);
  const title = clean(input.title);
  const description = clean(input.description);
  const remote = Boolean(input.remote) || REMOTE_ONLY.test(stripParentheticals(location)) || REMOTE_MENTION.test(location);

  const fromLocation = cityFromLocation(location);
  if (fromLocation.kind === "city") {
    return {
      cityId: fromLocation.city.id,
      cityName: fromLocation.city.name,
      countryCode: fromLocation.city.countryCode,
      source: "location",
      status: "extracted",
      remote,
      reason: "",
    };
  }

  // A location that named several places is an answer, not a gap: falling through to the description would pick one of
  // them, which is the guess this whole module refuses to make.
  if (fromLocation.kind === "ambiguous") {
    return { cityId: null, cityName: null, countryCode: null, source: null, status: "ambiguous", remote, reason: fromLocation.reason };
  }

  // Location could not name one city. Title and description are weaker evidence and are labelled as such - but they are
  // only read when the caller has asked for them, which the backfill waves do not.
  const sourcesToRead = input.allowTextSources ? (["title", "description"] as const) : ([] as const);
  for (const source of sourcesToRead) {
    const text = source === "title" ? title : description;
    if (!text) continue;
    const { cities, several } = cityFromText(text);
    if (several && cities.length >= 1) {
      return { cityId: null, cityName: null, countryCode: null, source: null, status: "ambiguous", remote, reason: `several_places_in_${source}` };
    }
    if (cities.length === 1) {
      return {
        cityId: cities[0].id,
        cityName: cities[0].name,
        countryCode: cities[0].countryCode,
        source,
        status: "extracted",
        remote,
        reason: "",
      };
    }
    if (cities.length > 1) {
      // Several cities named in the text is not evidence of one of them.
      return { cityId: null, cityName: null, countryCode: null, source: null, status: "ambiguous", remote, reason: `multi_city_in_${source}` };
    }
  }

  // The only way here is a location that named no city and text that named none either.
  return {
    cityId: null,
    cityName: null,
    countryCode: null,
    source: null,
    status: "unextractable",
    remote,
    reason: fromLocation.kind === "none" ? fromLocation.reason : "no_city_found",
  };
}
