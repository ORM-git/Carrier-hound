import raw from "./data/city-gazetteer.json";

/**
 * The city gazetteer (13 Dec 2026).
 *
 * The registry in `cities.ts` is the radar's 37 cities: it carries coordinates and drives the globe. It is not, and was
 * never meant to be, a list of every city the corpus names. Measured on 13 Dec 2026: of the 400 most common single-token
 * location values (106,185 active rows), 51,096 were cities that registry knows and 22,527 were real cities it does not
 * - Hong Kong, Hamburg, Manchester, Mexico City, Dallas. An extractor built on 37 cities would have been mostly blind
 * spots, and its output would have looked like a coverage failure rather than a dictionary failure.
 *
 * So this file is a real gazetteer: every city from GeoNames cities5000 (population above 5,000, 70,220 places) whose
 * name - or an alternate name GeoNames records for it - is a token the corpus actually uses. The alias list on each
 * entry is therefore not a hand-written guess: it is the set of spellings our own rows use for that place, which is
 * exactly what makes Gurgaon and Gurugram one entry.
 *
 * Seed and reproduction: the token lists are the first comma-segment of every comma-format location and every
 * single-token location in active rows, with counts (top 2,000 of each on 13 Dec 2026). The generator is
 * `scripts/build-city-gazetteer.md`; regenerating is a re-run against a fresh token dump, not an edit by hand.
 *
 * What is deliberately NOT here: countries, states and provinces, regions ("Europe", "EMEA", "Bay Area"), remote
 * markers, and junk ("Hybrid", "2 Locations", "[object object]"). Those resolve to null and are named in
 * `NON_CITY_TOKENS` so a report can say "not a city" instead of "we do not know", which is a different problem.
 */
export interface GazetteerCity {
  /** GeoNames id. Stable across regenerations, which is what makes a backfill idempotent. */
  id: string;
  name: string;
  countryCode: string;
  country: string;
  /** First-level administrative division (state, province), used to tell Springfield, IL from Springfield, MA. */
  region: string;
  population: number;
  /** Every spelling the corpus uses for this place, plus GeoNames' own name and ASCII name. */
  aliases: string[];
}

/** The generated file is compact (single-letter keys) because it is 1,877 entries long; this is the only place that shape is read. */
interface RawGazetteerCity {
  id: string;
  n: string;
  cc: string;
  cn: string;
  r: string;
  pop: number;
  a: string[];
}

export const CITY_GAZETTEER: GazetteerCity[] = (raw as RawGazetteerCity[]).map((c) => ({
  id: c.id,
  name: c.n,
  countryCode: c.cc,
  country: c.cn,
  region: c.r,
  population: c.pop,
  aliases: c.a,
}));

/** Lowercase, strip accents and punctuation, expand "St." to "saint". The same function built the alias keys. */
export function normaliseCityToken(input: string): string {
  return String(input ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/ø/g, "o")
    .replace(/ß/g, "ss")
    .replace(/ł/g, "l")
    .replace(/\bst\.\s*/g, "saint ")
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Tokens the corpus uses that are not cities and must never resolve to one. Kept explicit so a report can separate
 * "this row says a country" from "this row names a place the gazetteer does not know" - the first is a ceiling, the
 * second is a gap we can close.
 */
export const NON_CITY_TOKENS: ReadonlySet<string> = new Set([
  // not a place at all
  "unspecified", "hybrid", "2 locations", "3 locations", "4 locations", "multiple locations", "multiple countries",
  "multiple states", "location tbd", "na", "n a", "main", "main office", "main location", "corporate", "corporate office",
  "hq", "in office", "in home", "home", "homeoffice", "field", "distributed", "global", "nationwide", "anywhere",
  "worldwide", "us only", "us remote", "in office", "object object", "statistician network", "media markt",
  "western missouri medical center main hospital", "brattleboro memorial hospital campus", "bundesweit",
  // regions and groupings
  "europe", "emea", "apac", "americas", "latin america", "north america", "south america", "asia", "asia pacific",
  "middle east", "africa", "oceania", "bay area", "sf bay area", "san francisco bay area", "orange county",
  "greater manchester", "all of new york state", "metro manila", "manila rizal", "tel aviv district",
  "tokyo prefecture", "north york", "south lanarkshire", "nottinghamshire", "northamptonshire", "helsinki uusimaa",
  "greater london", "south jakarta", "new cairo city", "9th arrondissement of paris", "ortigas center",
  "tatu city", "pangyo software dream center", "viman nagar pune", "bengaluru east", "bridgetowne quezon city",
  // US states and their abbreviations, and Indian states: a state is not a city
  "texas", "tx", "california", "ca", "north carolina", "nc", "new jersey", "nj", "new york state", "ny", "ohio", "oh",
  "illinois", "il", "michigan", "mi", "pennsylvania", "pa", "florida", "fl", "georgia", "ga", "virginia", "va",
  "washington state", "wa", "massachusetts", "ma", "maryland", "md", "colorado", "co", "arizona", "az", "utah", "ut",
  "iowa", "ia", "louisiana", "la", "tennessee", "tn", "wisconsin", "wi", "minnesota", "mn", "missouri", "mo",
  "oklahoma", "ok", "connecticut", "ct", "arkansas", "ar", "south carolina", "sc", "kansas", "ks", "oregon", "or",
  "nevada", "nv", "kentucky", "ky", "indiana", "in", "alabama", "al", "mississippi", "ms", "nebraska", "ne",
  "idaho", "id", "hawaii", "hi", "maine", "me", "new hampshire", "nh", "new mexico", "nm", "rhode island", "ri",
  "delaware", "de", "montana", "mt", "north dakota", "nd", "south dakota", "sd", "vermont", "vt", "west virginia",
  "wv", "wyoming", "wy", "alaska", "ak",
  "maharashtra", "karnataka", "telangana", "tamil nadu", "uttar pradesh", "madhya pradesh", "andhra pradesh",
  "gujarat", "haryana", "punjab", "himachal pradesh", "west bengal", "kerala", "rajasthan", "bihar", "odisha",
  "jharkhand", "assam", "goa", "uttarakhand", "chhattisgarh", "delhi ncr delhi",
]);

/** Two-letter region codes the corpus writes in a location: "Springfield, IL" is Illinois, not Massachusetts. */
export const REGION_CODES: Record<string, string> = {
  ak: "alaska", al: "alabama", ar: "arkansas", az: "arizona", ca: "california", co: "colorado",
  ct: "connecticut", dc: "district of columbia", de: "delaware", fl: "florida", ga: "georgia", hi: "hawaii",
  ia: "iowa", id: "idaho", il: "illinois", in: "indiana", ks: "kansas", ky: "kentucky",
  la: "louisiana", ma: "massachusetts", md: "maryland", me: "maine", mi: "michigan", mn: "minnesota",
  mo: "missouri", ms: "mississippi", mt: "montana", nc: "north carolina", nd: "north dakota", ne: "nebraska",
  nh: "new hampshire", nj: "new jersey", nm: "new mexico", nv: "nevada", ny: "new york", oh: "ohio",
  ok: "oklahoma", or: "oregon", pa: "pennsylvania", ri: "rhode island", sc: "south carolina", sd: "south dakota",
  tn: "tennessee", tx: "texas", ut: "utah", va: "virginia", vt: "vermont", wa: "washington",
  wi: "wisconsin", wv: "west virginia", wy: "wyoming",
};

/** ISO country codes, so "Bengaluru, IN" is India and "Toronto, CA" is Canada rather than California. */
export const COUNTRY_CODES: Record<string, string> = {
  ad: "andorra", ae: "united arab emirates", af: "afghanistan", ag: "antigua and barbuda", ai: "anguilla", al: "albania",
  am: "armenia", an: "netherlands antilles", ao: "angola", aq: "antarctica", ar: "argentina", as: "american samoa",
  at: "austria", au: "australia", aw: "aruba", ax: "aland islands", az: "azerbaijan", ba: "bosnia and herzegovina",
  bb: "barbados", bd: "bangladesh", be: "belgium", bf: "burkina faso", bg: "bulgaria", bh: "bahrain",
  bi: "burundi", bj: "benin", bl: "saint barthelemy", bm: "bermuda", bn: "brunei", bo: "bolivia",
  bq: "bonaire, saint eustatius and saba ", br: "brazil", bs: "bahamas", bt: "bhutan", bv: "bouvet island", bw: "botswana",
  by: "belarus", bz: "belize", ca: "canada", cc: "cocos islands", cd: "democratic republic of the congo", cf: "central african republic",
  cg: "republic of the congo", ch: "switzerland", ci: "ivory coast", ck: "cook islands", cl: "chile", cm: "cameroon",
  cn: "china", co: "colombia", cr: "costa rica", cs: "serbia and montenegro", cu: "cuba", cv: "cabo verde",
  cw: "curacao", cx: "christmas island", cy: "cyprus", cz: "czechia", de: "germany", dj: "djibouti",
  dk: "denmark", dm: "dominica", do: "dominican republic", dz: "algeria", ec: "ecuador", ee: "estonia",
  eg: "egypt", eh: "western sahara", er: "eritrea", es: "spain", et: "ethiopia", fi: "finland",
  fj: "fiji", fk: "falkland islands", fm: "micronesia", fo: "faroe islands", fr: "france", ga: "gabon",
  gb: "united kingdom", gd: "grenada", ge: "georgia", gf: "french guiana", gg: "guernsey", gh: "ghana",
  gi: "gibraltar", gl: "greenland", gm: "gambia", gn: "guinea", gp: "guadeloupe", gq: "equatorial guinea",
  gr: "greece", gs: "south georgia and the south sandwich islands", gt: "guatemala", gu: "guam", gw: "guinea-bissau", gy: "guyana",
  hk: "hong kong", hm: "heard island and mcdonald islands", hn: "honduras", hr: "croatia", ht: "haiti", hu: "hungary",
  id: "indonesia", ie: "ireland", il: "israel", im: "isle of man", in: "india", io: "british indian ocean territory",
  iq: "iraq", ir: "iran", is: "iceland", it: "italy", je: "jersey", jm: "jamaica",
  jo: "jordan", jp: "japan", ke: "kenya", kg: "kyrgyzstan", kh: "cambodia", ki: "kiribati",
  km: "comoros", kn: "saint kitts and nevis", kp: "north korea", kr: "south korea", kw: "kuwait", ky: "cayman islands",
  kz: "kazakhstan", la: "laos", lb: "lebanon", lc: "saint lucia", li: "liechtenstein", lk: "sri lanka",
  lr: "liberia", ls: "lesotho", lt: "lithuania", lu: "luxembourg", lv: "latvia", ly: "libya",
  ma: "morocco", mc: "monaco", md: "moldova", me: "montenegro", mf: "saint martin", mg: "madagascar",
  mh: "marshall islands", mk: "north macedonia", ml: "mali", mm: "myanmar", mn: "mongolia", mo: "macao",
  mp: "northern mariana islands", mq: "martinique", mr: "mauritania", ms: "montserrat", mt: "malta", mu: "mauritius",
  mv: "maldives", mw: "malawi", mx: "mexico", my: "malaysia", mz: "mozambique", na: "namibia",
  nc: "new caledonia", ne: "niger", nf: "norfolk island", ng: "nigeria", ni: "nicaragua", nl: "the netherlands",
  no: "norway", np: "nepal", nr: "nauru", nu: "niue", nz: "new zealand", om: "oman",
  pa: "panama", pe: "peru", pf: "french polynesia", pg: "papua new guinea", ph: "philippines", pk: "pakistan",
  pl: "poland", pm: "saint pierre and miquelon", pn: "pitcairn", pr: "puerto rico", ps: "palestinian territory", pt: "portugal",
  pw: "palau", py: "paraguay", qa: "qatar", re: "reunion", ro: "romania", rs: "serbia",
  ru: "russia", rw: "rwanda", sa: "saudi arabia", sb: "solomon islands", sc: "seychelles", sd: "sudan",
  se: "sweden", sg: "singapore", sh: "saint helena", si: "slovenia", sj: "svalbard and jan mayen", sk: "slovakia",
  sl: "sierra leone", sm: "san marino", sn: "senegal", so: "somalia", sr: "suriname", ss: "south sudan",
  st: "sao tome and principe", sv: "el salvador", sx: "sint maarten", sy: "syria", sz: "eswatini", tc: "turks and caicos islands",
  td: "chad", tf: "french southern territories", tg: "togo", th: "thailand", tj: "tajikistan", tk: "tokelau",
  tl: "timor leste", tm: "turkmenistan", tn: "tunisia", to: "tonga", tr: "turkey", tt: "trinidad and tobago",
  tv: "tuvalu", tw: "taiwan", tz: "tanzania", ua: "ukraine", ug: "uganda", um: "united states minor outlying islands",
  us: "united states", uy: "uruguay", uz: "uzbekistan", va: "vatican", vc: "saint vincent and the grenadines", ve: "venezuela",
  vg: "british virgin islands", vi: "u.s. virgin islands", vn: "vietnam", vu: "vanuatu", wf: "wallis and futuna", ws: "samoa",
  xk: "kosovo", ye: "yemen", yt: "mayotte", za: "south africa", zm: "zambia", zw: "zimbabwe",
};

/** Every country name, normalised. A country is not a city: these resolve to null with reason not_a_city. */
export const COUNTRY_TOKENS: ReadonlySet<string> = new Set([
  "afghanistan", "aland islands", "albania", "algeria", "american samoa",
  "andorra", "angola", "anguilla", "antarctica", "antigua and barbuda",
  "argentina", "armenia", "aruba", "australia", "austria",
  "azerbaijan", "bahamas", "bahrain", "bangladesh", "barbados",
  "belarus", "belgium", "belize", "benin", "bermuda",
  "bhutan", "bolivia", "bonaire, saint eustatius and saba ", "bosnia and herzegovina", "botswana",
  "bouvet island", "brazil", "british indian ocean territory", "british virgin islands", "brunei",
  "bulgaria", "burkina faso", "burundi", "cabo verde", "cambodia",
  "cameroon", "canada", "cayman islands", "central african republic", "chad",
  "chile", "china", "christmas island", "cocos islands", "colombia",
  "comoros", "cook islands", "costa rica", "croatia", "cuba",
  "curacao", "cyprus", "czechia", "democratic republic of the congo", "denmark",
  "djibouti", "dominica", "dominican republic", "ecuador", "egypt",
  "el salvador", "equatorial guinea", "eritrea", "estonia", "eswatini",
  "ethiopia", "falkland islands", "faroe islands", "fiji", "finland",
  "france", "french guiana", "french polynesia", "french southern territories", "gabon",
  "gambia", "georgia", "germany", "ghana", "gibraltar",
  "greece", "greenland", "grenada", "guadeloupe", "guam",
  "guatemala", "guernsey", "guinea", "guinea-bissau", "guyana",
  "haiti", "heard island and mcdonald islands", "honduras", "hong kong", "hungary",
  "iceland", "india", "indonesia", "iran", "iraq",
  "ireland", "isle of man", "israel", "italy", "ivory coast",
  "jamaica", "japan", "jersey", "jordan", "kazakhstan",
  "kenya", "kiribati", "kosovo", "kuwait", "kyrgyzstan",
  "laos", "latvia", "lebanon", "lesotho", "liberia",
  "libya", "liechtenstein", "lithuania", "luxembourg", "macao",
  "madagascar", "malawi", "malaysia", "maldives", "mali",
  "malta", "marshall islands", "martinique", "mauritania", "mauritius",
  "mayotte", "mexico", "micronesia", "moldova", "monaco",
  "mongolia", "montenegro", "montserrat", "morocco", "mozambique",
  "myanmar", "namibia", "nauru", "nepal", "netherlands antilles",
  "new caledonia", "new zealand", "nicaragua", "niger", "nigeria",
  "niue", "norfolk island", "north korea", "north macedonia", "northern mariana islands",
  "norway", "oman", "pakistan", "palau", "palestinian territory",
  "panama", "papua new guinea", "paraguay", "peru", "philippines",
  "pitcairn", "poland", "portugal", "puerto rico", "qatar",
  "republic of the congo", "reunion", "romania", "russia", "rwanda",
  "saint barthelemy", "saint helena", "saint kitts and nevis", "saint lucia", "saint martin",
  "saint pierre and miquelon", "saint vincent and the grenadines", "samoa", "san marino", "sao tome and principe",
  "saudi arabia", "senegal", "serbia", "serbia and montenegro", "seychelles",
  "sierra leone", "singapore", "sint maarten", "slovakia", "slovenia",
  "solomon islands", "somalia", "south africa", "south georgia and the south sandwich islands", "south korea",
  "south sudan", "spain", "sri lanka", "sudan", "suriname",
  "svalbard and jan mayen", "sweden", "switzerland", "syria", "taiwan",
  "tajikistan", "tanzania", "thailand", "the netherlands", "timor leste",
  "togo", "tokelau", "tonga", "trinidad and tobago", "tunisia",
  "turkey", "turkmenistan", "turks and caicos islands", "tuvalu", "u.s. virgin islands",
  "uganda", "ukraine", "united arab emirates", "united kingdom", "united states",
  "united states minor outlying islands", "uruguay", "uzbekistan", "vanuatu", "vatican",
  "venezuela", "vietnam", "wallis and futuna", "western sahara", "yemen",
  "zambia", "zimbabwe",
]);

/** Index from normalised alias to the cities that answer to it. Built once per process. */
const byAlias: Map<string, GazetteerCity[]> = (() => {
  const index = new Map<string, GazetteerCity[]>();
  for (const city of CITY_GAZETTEER) {
    const keys = new Set([city.name, ...city.aliases].map(normaliseCityToken).filter(Boolean));
    for (const key of keys) {
      const list = index.get(key);
      if (list) {
        if (!list.some((c) => c.id === city.id)) list.push(city);
      } else {
        index.set(key, [city]);
      }
    }
  }
  return index;
})();

export type CityMatch =
  | { kind: "match"; city: GazetteerCity }
  | { kind: "ambiguous"; candidates: GazetteerCity[] }
  | { kind: "none" };

/**
 * Resolve one token to a city.
 *
 * `context` is the rest of the location string ("Bengaluru, Karnataka, India" -> ["karnataka", "india"]). It is how
 * two cities that share a name are told apart: a context segment matching the city's region or country narrows the
 * candidates, and only when that leaves one does the row get a city. With no context, a name that belongs to several
 * cities resolves only if the largest is at least three times the next - otherwise it is ambiguous, because picking
 * the bigger Springfield would be a guess wearing a city's clothes.
 */
export function matchCityToken(token: string, context: readonly string[] = []): CityMatch {
  const key = normaliseCityToken(token);
  if (!key) return { kind: "none" };
  let candidates = byAlias.get(key);
  if (!candidates || candidates.length === 0) return { kind: "none" };
  // A country is not a city. The exception is the city-state, where the country and the city are the same place:
  // "Singapore" is both, and refusing it left the largest city in the corpus's own vocabulary unresolved.
  if (COUNTRY_TOKENS.has(key)) {
    candidates = candidates.filter((city) => normaliseCityToken(city.country) === key);
    if (candidates.length === 0) return { kind: "none" };
  }
  if (candidates.length === 1) return { kind: "match", city: candidates[0] };

  // Expand the codes the corpus writes into the names the gazetteer carries: "IL" -> illinois, "IN" -> india.
  const segments = context
    .flatMap((segment) => {
      const key = normaliseCityToken(segment);
      if (!key) return [];
      const expanded = [key];
      if (REGION_CODES[key]) expanded.push(REGION_CODES[key]);
      if (COUNTRY_CODES[key]) expanded.push(COUNTRY_CODES[key]);
      return expanded;
    })
    .filter(Boolean);

  if (segments.length > 0) {
    // The region is the sharp instrument and the country is the blunt one. Filtering on both at once would keep every
    // Springfield in the United States, which is how "Springfield, IL" came out ambiguous with the country as context.
    const byRegion = candidates.filter((city) => segments.includes(normaliseCityToken(city.region)));
    if (byRegion.length === 1) return { kind: "match", city: byRegion[0] };
    if (byRegion.length > 1) return dominantOrAmbiguous(byRegion);

    const byCountry = candidates.filter((city) => segments.includes(normaliseCityToken(city.country)));
    if (byCountry.length === 1) return { kind: "match", city: byCountry[0] };
    if (byCountry.length > 1) return dominantOrAmbiguous(byCountry);
  }
  return dominantOrAmbiguous(candidates);
}

function dominantOrAmbiguous(candidates: GazetteerCity[]): CityMatch {
  const sorted = [...candidates].sort((a, b) => b.population - a.population);
  const [first, second] = sorted;
  if (!second || first.population >= 3 * second.population) return { kind: "match", city: first };
  return { kind: "ambiguous", candidates: sorted.slice(0, 5) };
}

export interface TextCityScan {
  /** Cities the text names unambiguously. */
  cities: GazetteerCity[];
  /**
   * True when the text also names a place whose name belongs to several cities ("Hyderabad" exists in India and in
   * Pakistan). That is still a second place named, so a title saying "Bengaluru or Hyderabad" must not come back with
   * Bengaluru just because Hyderabad was the ambiguous half.
   */
  namesSeveralPlaces: boolean;
}

/**
 * City names that are also ordinary English words. Reading a title is not the same as reading a location: measured on a
 * 3,000-row sample on 13 Dec 2026, an unguarded scan turned "Senior Solution Engineer" into Nice and "Mobile Development
 * Coach" into Mobile, Alabama. A name on this list is never taken from free text.
 */
const COMMON_WORD_ALIASES: ReadonlySet<string> = new Set([
  "nice", "mobile", "reading", "split", "bath", "sale", "deal", "cork", "bat", "hyde", "hull", "derby", "wells",
  "independence", "liberty", "union", "commerce", "industry", "enterprise", "surprise", "truth", "accident",
  "friendship", "hope", "pride", "energy", "security", "prospect", "summit", "junction", "centre", "central",
  "north", "south", "east", "west", "valley", "spring", "riverside", "lake", "park", "garden", "grove", "heights",
  "view", "rock", "port", "bay", "apach", "apac", "emea", "usa", "us", "uk", "uae", "home", "main", "field",
  "corporate", "global", "hybrid", "remote", "unknown", "nationwide", "onsite", "office", "hq",
  // continents, regions and generic place words: GeoNames carries towns with these names, and a title saying
  // "(Europe, Asia)" is naming regions, not cities.
  "asia", "europe", "africa", "americas", "oceania", "international", "city", "state", "county", "island",
  "islands", "beach", "harbour", "harbor", "airport", "station", "green", "cross", "upper", "lower", "great",
  "little", "new", "old", "saint", "santa", "fort", "mount", "lake", "falls", "springs", "park", "heights",
]);

/** Region names the gazetteer itself carries, used to accept a "City, Region" tail. */
const REGION_NAMES: ReadonlySet<string> = new Set(
  CITY_GAZETTEER.map((c) => normaliseCityToken(c.region)).filter((r) => r.length > 2)
);

/** Words that enumerate places: "Bengaluru or Hyderabad" names two cities, not one. */
const ENUMERATORS: ReadonlySet<string> = new Set(["or", "and", "&", "plus", "either", "both"]);

/** A city named in a sentence is nearly always introduced by one of these. */
const PLACE_PREPOSITIONS: ReadonlySet<string> = new Set([
  "in", "at", "near", "from", "to", "around", "across", "within", "based", "located", "office", "offices", "onsite",
  "on-site", "commute", "relocate", "hiring", "role", "position", "jobs", "job",
]);

/**
 * Every city the text names, read strictly.
 *
 * Two guards, both measured rather than assumed: the name must be capitalised in the original text, and it must either
 * follow a place preposition ("hiring in Pune", "based in Berlin") or be written as "City, ST". Without them the scan
 * invents cities out of ordinary words, and an invented city is worse than a null because it looks like data.
 */
export function scanTextForCities(text: string, limitChars = 4_000): TextCityScan {
  const original = String(text ?? "").slice(0, limitChars);
  if (!original.trim()) return { cities: [], namesSeveralPlaces: false };
  const words = original.split(/\s+/).filter(Boolean);
  const found = new Map<string, GazetteerCity>();
  let namesSeveralPlaces = false;

  for (let i = 0; i < words.length; i++) {
    for (let n = 3; n >= 1; n--) {
      if (i + n > words.length) continue;
      const span = words.slice(i, i + n);
      const key = normaliseCityToken(span.join(" "));
      if (!key) continue;
      const hit = byAlias.get(key);
      if (!hit) continue;
      if (COMMON_WORD_ALIASES.has(key) || COUNTRY_TOKENS.has(key) || NON_CITY_TOKENS.has(key)) break;

      const first = span[0].replace(/[^A-Za-z\u00C0-\u00FF]/g, "");
      const capitalised = /^[A-Z\u00C0-\u00DE]/.test(first) && !(first.length > 2 && first === first.toUpperCase());
      const before = words.slice(Math.max(0, i - 3), i).map((w) => w.replace(/[^A-Za-z-]/g, "").toLowerCase());
      const after = words[i + n] ?? "";
      const prevRaw = words[i - 1] ?? "";
      const prepositioned = before.some((w) => PLACE_PREPOSITIONS.has(w) || ENUMERATORS.has(w));
      // "Bengaluru or Hyderabad": the first city in an enumeration is followed by the enumerator, not preceded by one.
      const enumerated = ENUMERATORS.has(String(words[i + n] ?? "").replace(/[^A-Za-z&]/g, "").toLowerCase());
      // "Engineer - Bengaluru", "Engineer, Bengaluru", "Role @ Berlin": a separator immediately before the name is the
      // same signal a preposition gives in a sentence.
      // A separator counts only when the name ends the title ("Engineer - Bengaluru"), not anywhere a dash appears.
      const atEnd = i + n >= words.length - 1;
      const separated = atEnd && /[,;:|/@(\u00b7\u2013\u2014-]$/.test(prevRaw);
      // "City, ST" or "City, <region name>": the tail has to be a real administrative division, not any capitalised word.
      const stateTail =
        /^,?\s*[A-Z]{2}$/.test(after) ||
        (REGION_NAMES.has(normaliseCityToken(after.replace(/^,/, ""))) && after.length > 2);

      if (!capitalised || !(prepositioned || enumerated || separated || stateTail)) break;

      if (hit.length === 1) found.set(hit[0].id, hit[0]);
      else namesSeveralPlaces = true;
      break;
    }
  }
  return { cities: [...found.values()], namesSeveralPlaces };
}

/** Convenience wrapper for callers that only need the resolved cities. */
export function citiesInText(text: string, limitChars = 4_000): GazetteerCity[] {
  return scanTextForCities(text, limitChars).cities;
}

export function gazetteerSize(): number {
  return CITY_GAZETTEER.length;
}
