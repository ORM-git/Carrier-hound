import { TRUSTED_CITIES } from "@/lib/geo/cities";
import { normalizeUserCountries } from "@/lib/jobs/eligibility";
import { normaliseLocationInput, resolveLocationFilter } from "@/lib/jobs/locationFilter";

/** The three columns that go together (20261216b). Null in all three means that no writer has read the row yet. */
export interface JobCity {
  city: string | null;
  city_source: "location" | "title" | "description" | null;
  city_status: "resolved" | "unresolved" | "remote" | "multi";
}

export interface JobCityInput {
  location?: string | null;
  title?: string | null;
  description?: string | null;
  remote?: boolean | null;
  country_code?: string | null;
}

export const JOB_CITY_COLUMNS = ["city", "city_source", "city_status"] as const;

/** On in ingest only when this is 'true'. jobs_public shows `city` to a reader who has not paid, and hides `location`. */
export const JOB_CITY_FLAG = "INGEST_JOB_CITY";

type City = (typeof TRUSTED_CITIES)[number];
const namesOf = (city: City) => [city.name, ...(city.aliases ?? [])].map((name) => name.toLowerCase());

// Every name in the registry of the radar and the location filter. A name on two cities belongs to the first, as in both.
const BY_NAME = new Map<string, City>();
for (const city of TRUSTED_CITIES) for (const name of namesOf(city)) if (!BY_NAME.has(name)) BY_NAME.set(name, city);

// Longest first, so "cambridge uk" is read before "cambridge". The edges are the filter's own: no letter or digit beside it.
const NAME = new RegExp(
  `(?<![\\p{L}\\p{N}])(?:${[...BY_NAME.keys()].sort((a, b) => b.length - a.length).map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})(?![\\p{L}\\p{N}])`,
  "giu",
);

// Registry names that a title or a body mostly uses for something else ("Reading Tutor", "DC motor").
const NOT_IN_TEXT = /^(reading|cork|dc|sf|queens|cambridge|oxford|richmond|washington)$/i;

const isCountry = (text: string) => normalizeUserCountries([text]).codes.length > 0;
const isRemoteText = (text: string) => resolveLocationFilter(text).kind === "remote";

function cities(names: string[]): City[] {
  const found = new Set(names.map((name) => BY_NAME.get(name.toLowerCase())!));
  // "Gurugram, Delhi NCR" is one place: the second name is the metro of the first.
  for (const metro of found) {
    const named = names.filter((name) => BY_NAME.get(name.toLowerCase()) === metro);
    const onlyByItsOwnName = named.every((name) => name.toLowerCase() === metro.name.toLowerCase());
    if (onlyByItsOwnName && names.some((name) => !named.includes(name) && namesOf(metro).includes(name.toLowerCase()))) found.delete(metro);
  }
  return [...found];
}

function citiesInLocation(location: string): { found: City[]; another: boolean } {
  const places = location.split(";").map(normaliseLocationInput).filter(Boolean);
  const perPlace = places.map((place) => {
    // "Buffalo, New York" and "Seattle, Washington" name a state, not a second city.
    const [first, second = "", ...rest] = place.split(",").map((part) => part.trim());
    const state = second === "washington" || (second === "new york" && !first.match(NAME) && !isCountry(first));
    return (state ? [first, ...rest] : [first, second, ...rest]).join(" ").match(NAME) ?? [];
  });
  return {
    found: cities(perPlace.flat()),
    // shortcut: only ";" separates places for certain, so "London, Manchester" reads as London. Upgrade with a larger registry.
    another: places.some((place, i) => perPlace[i].length === 0 && !isCountry(place) && !isRemoteText(place)),
  };
}

const citiesInText = (text: string) => cities((text.match(NAME) ?? []).filter((name) => /^\p{Lu}/u.test(name) && !NOT_IN_TEXT.test(name)));

/** A body names offices, clients and head offices, so only a labelled place counts ("Location: Pune"). */
const labelledPlace = (description: string) =>
  description.match(/\blocation\s*[:–-]\s*([^\n.;]{2,80})/i)?.[1] ?? description.match(/\b(?:role|position|job) is (?:based|located) in ([^\n.;]{2,80})/i)?.[1] ?? "";

/**
 * Which city a job is in, which field said so, and why there is none (row 296).
 *
 * The location decides when there is one. The title and then the description are read only when it is empty, or is the
 * "Unspecified" that the adapters write for empty: a location that names a place the registry does not hold is not a
 * reason to take a city from the text.
 */
export function deriveJobCity(job: JobCityInput): JobCity {
  const none = (city_status: JobCity["city_status"]): JobCity => ({ city: null, city_source: null, city_status });
  const location = (job.location ?? "").trim();
  if (job.remote === true || (location && isRemoteText(location))) return none("remote");

  const decide = (city_source: NonNullable<JobCity["city_source"]>, found: City[], another = false): JobCity => {
    if (found.length > 1 || (found.length === 1 && another)) return none("multi");
    if (found.length === 0) return none("unresolved");
    // The filter's own rule: a row that states another country is not in this city ("Dublin, OH", US). "XX" states none.
    const country = (job.country_code ?? "").trim().toUpperCase();
    return country && country !== "XX" && country !== found[0].countryCode ? none("unresolved") : { city: found[0].name, city_source, city_status: "resolved" };
  };

  if (location && !/^unspecified$/i.test(location)) {
    const { found, another } = citiesInLocation(location);
    return decide("location", found, another);
  }
  const inTitle = citiesInText(job.title ?? "");
  return inTitle.length ? decide("title", inTitle) : decide("description", citiesInText(labelledPlace(job.description ?? "")));
}

/** Whether a stored row already holds this answer, so a second pass writes nothing. */
export function sameJobCity(stored: Partial<Record<(typeof JOB_CITY_COLUMNS)[number], string | null>>, next: JobCity): boolean {
  return JOB_CITY_COLUMNS.every((column) => (stored[column] ?? null) === next[column]);
}
