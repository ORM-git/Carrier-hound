/**
 * Which city a job is in, from the evidence the row actually carries.
 *
 * Owner, 12 Dec ("sabka city ka uthao"): every active job should end up either classified to a verified city or
 * explicitly marked unresolved, remote or multi-location. A confident wrong city is worse than an honest null - it
 * puts a Bangalore job in a Gurugram search and nobody can tell - so this resolver is deliberately conservative and
 * says which field it used, so a wrong value can be traced rather than argued about.
 *
 * Evidence order (owner, 12 Dec): an explicit place in `location` beats one in the title, which beats one in the
 * description. A description mentions headquarters, clients, relocation support and "remote from anywhere" far more
 * often than the posting place, so a bare mention there is NOT evidence: only a labelled phrase ("Location: X",
 * "based in X", "work location - X") counts.
 *
 * Measured live 12 Dec, which is why the alias map exists at all: "Gurgaon" matches 517 India rows and "Gurugram"
 * 1,504, with no row carrying both. One place, two names, and a reader searching the name they know misses three
 * quarters of it.
 */

export type CityStatus = "resolved" | "unresolved" | "remote" | "multi";

export interface CityResolution {
  /** Trusted city id ("gurugram", "bengaluru"), or null when the row is not resolved to one city. */
  city: string | null;
  /** The field the city came from. null whenever city is null. */
  source: "location" | "title" | "description" | null;
  /** The metro a city belongs to ("delhi-ncr"), or null. Kept beside the city, never instead of it. */
  metro: string | null;
  status: CityStatus;
}

interface IndiaCity {
  id: string;
  metro: string | null;
  /** Lowercase needles. Matched on word boundaries, so "delhi" never fires inside "new delhi" twice. */
  aliases: string[];
}

/**
 * India's hiring cities, with NCR members kept as their own cities inside one metro.
 *
 * The existing trusted map (src/lib/geo/cities.ts) folds Delhi, New Delhi, Noida, Gurugram, Faridabad and Ghaziabad
 * into a single "Delhi NCR" bucket, which is why the Radar can say 4,003 for the metro but never "Gurugram". Here
 * each is a city with a metro label, so both questions can be answered.
 */
const INDIA_CITIES: IndiaCity[] = [
  { id: "bengaluru", metro: null, aliases: ["bangalore", "bengaluru", "whitefield", "electronic city", "koramangala", "bellandur", "marathahalli", "hebbal", "yelahanka", "hsr layout", "indiranagar"] },
  { id: "mumbai", metro: null, aliases: ["mumbai", "bombay", "navi mumbai", "thane", "bkc", "powai", "andheri", "lower parel", "goregaon", "malad", "vashi", "airoli"] },
  { id: "pune", metro: null, aliases: ["pune", "poona", "hinjewadi", "kharadi", "magarpatta", "baner", "wakad"] },
  { id: "hyderabad", metro: null, aliases: ["hyderabad", "secunderabad", "hitec city", "hitech city", "gachibowli", "madhapur", "kondapur"] },
  { id: "chennai", metro: null, aliases: ["chennai", "madras", "tambaram", "guindy", "omr"] },
  { id: "kolkata", metro: null, aliases: ["kolkata", "calcutta", "salt lake", "new town kolkata"] },
  { id: "gurugram", metro: "delhi-ncr", aliases: ["gurugram", "gurgaon"] },
  { id: "noida", metro: "delhi-ncr", aliases: ["noida", "greater noida"] },
  { id: "delhi", metro: "delhi-ncr", aliases: ["delhi", "new delhi", "connaught place"] },
  { id: "faridabad", metro: "delhi-ncr", aliases: ["faridabad"] },
  { id: "ghaziabad", metro: "delhi-ncr", aliases: ["ghaziabad", "indirapuram"] },
  { id: "ahmedabad", metro: null, aliases: ["ahmedabad", "gandhinagar"] },
  { id: "jaipur", metro: null, aliases: ["jaipur"] },
  { id: "indore", metro: null, aliases: ["indore"] },
  { id: "coimbatore", metro: null, aliases: ["coimbatore", "kovai"] },
  { id: "chandigarh", metro: null, aliases: ["chandigarh", "mohali", "panchkula"] },
  { id: "kochi", metro: null, aliases: ["kochi", "cochin", "ernakulam", "infopark"] },
  { id: "thiruvananthapuram", metro: null, aliases: ["thiruvananthapuram", "trivandrum", "technopark"] },
  { id: "mysuru", metro: null, aliases: ["mysuru", "mysore"] },
  { id: "vadodara", metro: null, aliases: ["vadodara", "baroda"] },
  { id: "lucknow", metro: null, aliases: ["lucknow"] },
  { id: "nagpur", metro: null, aliases: ["nagpur"] },
  { id: "surat", metro: null, aliases: ["surat"] },
  { id: "visakhapatnam", metro: null, aliases: ["visakhapatnam", "vizag"] },
  { id: "bhubaneswar", metro: null, aliases: ["bhubaneswar", "bhubaneshwar"] },
  { id: "goa", metro: null, aliases: ["goa", "panaji", "panjim"] },
  { id: "dehradun", metro: null, aliases: ["dehradun"] },
  { id: "nashik", metro: null, aliases: ["nashik", "nasik"] },
  { id: "madurai", metro: null, aliases: ["madurai"] },
  { id: "tiruchirappalli", metro: null, aliases: ["tiruchirappalli", "trichy"] },
  { id: "mangaluru", metro: null, aliases: ["mangaluru", "mangalore"] },
  { id: "aurangabad", metro: null, aliases: ["aurangabad", "chhatrapati sambhajinagar"] },
  { id: "rajkot", metro: null, aliases: ["rajkot"] },
  { id: "jodhpur", metro: null, aliases: ["jodhpur"] },
  { id: "udaipur", metro: null, aliases: ["udaipur"] },
  { id: "guwahati", metro: null, aliases: ["guwahati"] },
  { id: "ranchi", metro: null, aliases: ["ranchi"] },
  { id: "raipur", metro: null, aliases: ["raipur"] },
  { id: "bhopal", metro: null, aliases: ["bhopal"] },
  { id: "patna", metro: null, aliases: ["patna"] },
  { id: "kanpur", metro: null, aliases: ["kanpur"] },
  { id: "ludhiana", metro: null, aliases: ["ludhiana"] },
  { id: "agra", metro: null, aliases: ["agra"] },
  { id: "varanasi", metro: null, aliases: ["varanasi", "banaras"] },
  { id: "warangal", metro: null, aliases: ["warangal"] },
  { id: "hubballi", metro: null, aliases: ["hubballi", "hubli"] },
  { id: "belagavi", metro: null, aliases: ["belagavi", "belgaum"] },
];

/**
 * Words that mean the row is not tied to one office. Present anywhere in the place evidence, they stop a bare
 * description mention from being read as a posting city.
 */
const SPREAD_WORDS = /\b(remote|anywhere|multiple locations|multiple cities|pan india|across india)\b/i;

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Alias hits on word boundaries, so "delhi" does not fire inside "new delhi" and "gurgaon-2" still counts. */
function citiesIn(text: string): string[] {
  const hay = (text || "").toLowerCase();
  if (!hay.trim()) return [];
  const hits = new Set<string>();
  for (const c of INDIA_CITIES) {
    for (const alias of c.aliases) {
      const re = new RegExp(`(^|[^a-z])${escapeRe(alias)}([^a-z]|$)`, "i");
      if (re.test(hay)) {
        hits.add(c.id);
        break;
      }
    }
  }
  return [...hits];
}

function cityById(id: string): IndiaCity | undefined {
  return INDIA_CITIES.find((c) => c.id === id);
}

/** "Delhi NCR", "NCR", "Delhi/NCR" name the metro, not one city: metro set, city null. */
function metroOnly(text: string): string | null {
  const hay = (text || "").toLowerCase();
  if (/\b(delhi\s*(ncr|\/\s*ncr)|ncr|national capital region)\b/i.test(hay)) return "delhi-ncr";
  return null;
}

const NCR_METRO_CITIES = new Set(["delhi", "gurugram", "noida", "faridabad", "ghaziabad"]);

/**
 * City hits where a metro qualifier is not read as a second city.
 *
 * "Gurugram, Delhi NCR" is the ordinary shape of an Indian location string, and it used to count two hits -
 * gurugram, plus delhi from inside "Delhi NCR" - which made it multi-location with no city, so a Gurugram job
 * dropped out of a Gurugram filter (QA, 12 Dec, on the shipped extractor).
 *
 * The rule: when the text carries an NCR qualifier and every city it names is an NCR member, the word "Delhi" in
 * "Delhi NCR" is naming the region, not competing with the city beside it. "Mumbai / Delhi NCR" is not that case -
 * Mumbai is outside the metro - so it stays multi-location, which is what it is.
 */
/** True when the text names Delhi itself, rather than only the "Delhi NCR" region qualifier. */
function namesDelhiCity(text: string): boolean {
  const hay = (text || "").toLowerCase();
  if (/\bnew\s+delhi\b/.test(hay)) return true;
  return /\bdelhi\b(?!\s*\/?\s*ncr)/.test(hay);
}

function citiesInPlace(text: string): string[] {
  const hits = citiesIn(text);
  if (hits.length > 1 && hits.includes("delhi") && metroOnly(text) && hits.every((id) => NCR_METRO_CITIES.has(id))) {
    return hits.filter((id) => id !== "delhi");
  }
  return hits;
}

/**
 * A labelled place phrase in a description: the only way a description is allowed to decide a city.
 * "Location: Pune", "Job location - Gurugram", "the role is based in Bengaluru".
 */
const LABELLED = [
  /\b(?:job\s+)?location\s*[:\-–]\s*([^.;|\n]{2,60})/i,
  /\bwork\s+location\s*[:\-–]\s*([^.;|\n]{2,60})/i,
  /\bposition\s+is\s+based\s+in\s+([^.;|\n]{2,60})/i,
  /\brole\s+is\s+based\s+in\s+([^.;|\n]{2,60})/i,
  /\bbased\s+(?:out\s+)?in\s+([^.;|\n]{2,60})/i,
];

function labelledPlace(description: string): string | null {
  const text = description || "";
  for (const re of LABELLED) {
    const m = text.match(re);
    if (m && m[1]) return m[1];
  }
  return null;
}

export interface CityInput {
  location?: string | null;
  title?: string | null;
  description?: string | null;
  countryCode?: string | null;
  remote?: boolean | null;
  remoteScope?: string | null;
}

/**
 * Resolve one job. Only India is handled for now (owner: "pehele india ka city ka uthao"); any other country comes
 * back unresolved rather than guessed, so the pass cannot touch the rest of the corpus by accident.
 */
export function resolveCity(job: CityInput): CityResolution {
  const unresolved: CityResolution = { city: null, source: null, metro: null, status: "unresolved" };
  const cc = (job.countryCode || "").toUpperCase().trim();
  if (cc !== "IN") return unresolved;

  const location = (job.location || "").trim();
  const title = (job.title || "").trim();
  const description = job.description || "";

  // 1. The location field, which is the only field that states the posting place.
  if (location) {
    const inLocation = citiesInPlace(location);
    // "Delhi NCR" names the metro, not Delhi the city: only a city other than Delhi itself makes it specific.
    if (inLocation.length === 1 && !(inLocation[0] === "delhi" && metroOnly(location) && !namesDelhiCity(location))) {
      const c = cityById(inLocation[0])!;
      return { city: c.id, source: "location", metro: c.metro, status: "resolved" };
    }
    if (inLocation.length > 1) {
      // "Pune / Bengaluru" is a real multi-location posting: no single city, and saying one would be a guess.
      return { city: null, source: null, metro: null, status: "multi" };
    }
    const metro = metroOnly(location);
    if (metro) return { city: null, source: null, metro, status: "unresolved" };
  }

  // 2. The title, same rule.
  const inTitle = citiesInPlace(title);
  if (inTitle.length === 1) {
    const c = cityById(inTitle[0])!;
    return { city: c.id, source: "title", metro: c.metro, status: "resolved" };
  }
  if (inTitle.length > 1) return { city: null, source: null, metro: null, status: "multi" };

  // 3. The description, only from a labelled phrase, never a bare mention, and never when the row is spread out.
  const labelled = labelledPlace(description);
  // The whole description decides whether the row is spread out, not just the captured phrase: "Location: Pune.
  // This role is remote anywhere in India." is not a Pune job.
  if (labelled && !SPREAD_WORDS.test(description)) {
    const inLabelled = citiesIn(labelled);
    if (inLabelled.length === 1) {
      const c = cityById(inLabelled[0])!;
      return { city: c.id, source: "description", metro: c.metro, status: "resolved" };
    }
  }

  // 4. Nothing usable. Remote is its own axis, not a city: the row keeps no city and is never dropped from a place
  //    view - it is shown in every city's list under the remote strip.
  const remote = Boolean(job.remote) || /remote|anywhere|work from home/i.test(location);
  return remote ? { city: null, source: null, metro: null, status: "remote" } : unresolved;
}

/** The metro a city belongs to, for the browse's "all of Delhi NCR" case. */
export function metroOf(cityId: string | null): string | null {
  if (!cityId) return null;
  return cityById(cityId)?.metro ?? null;
}

/** Every city this resolver can produce, for the browse's link list and for the backfill's own report. */
export function knownCities(): Array<{ id: string; metro: string | null }> {
  return INDIA_CITIES.map((c) => ({ id: c.id, metro: c.metro }));
}

/**
 * What a backfill run's write counters mean.
 *
 * A run that attempted writes and completed none has failed, however quietly it printed: a backfill that writes
 * nothing and exits 0 is indistinguishable from a healthy run in a log. A dry run, or a run with nothing to write,
 * is not a failure.
 */
export function writeOutcome(apply: boolean, attempted: number, written: number): "skip" | "ok" | "failed" {
  if (!apply || attempted === 0) return "skip";
  return written === 0 ? "failed" : "ok";
}
