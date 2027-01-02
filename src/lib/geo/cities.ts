/**
 * Trusted Geo Registry & Location Normalizer for CareerMonke 3D Radar.
 * Coordinates are [longitude, latitude] in degrees.
 */
import usStates from "../../../data/us-states.json";

export interface GeoLocation {
  id: string;
  name: string;
  countryCode: string; // ISO 3166-1 alpha-2 (e.g. US, IN, GB)
  region: 'americas' | 'europe' | 'asia_pac' | 'global';
  coordinates: [number, number]; // [lng, lat]
  aliases?: string[];
}

export interface ResolvedLocation {
  type: 'city' | 'country' | 'worldwide_remote' | 'unlocated';
  id: string;
  name: string;
  countryCode: string | null;
  region: 'americas' | 'europe' | 'asia_pac' | 'global';
  coordinates: [number, number] | null;
}

// 1. Curated Tech Hub Cities with precise coordinates
//
// TWO LISTS, TWO JOBS (13 Dec). This one is what the radar globe draws, so every entry needs real coordinates: a
// plausible-looking wrong pin is worse than a missing one, because nobody reading the map can tell it is wrong.
// A text filter needs only names and aliases, so it can be fed from a much larger gazetteer (the 14,575-city file on
// the city-extractor branch) without coordinates. Do not add a city here to make a search work, and do not invent a
// coordinate to add a city here - extend the resolver's place list instead.
export const TRUSTED_CITIES: GeoLocation[] = [
  // North America
  {
    id: 'sf-bay',
    name: 'San Francisco',
    countryCode: 'US',
    region: 'americas',
    coordinates: [-122.4194, 37.7749],
    aliases: ['sf', 'san francisco', 'san jose', 'oakland', 'palo alto', 'mountain view', 'sunnyvale', 'santa clara', 'redwood city', 'san mateo', 'berkeley', 'fremont', 'menlo park', 'cupertino', 'bay area', 'south san francisco'],
  },
  {
    id: 'nyc',
    name: 'New York',
    countryCode: 'US',
    region: 'americas',
    coordinates: [-74.006, 40.7128],
    aliases: ['new york', 'new york city', 'nyc', 'brooklyn', 'manhattan', 'queens'],
  },
  {
    id: 'seattle',
    name: 'Seattle',
    countryCode: 'US',
    region: 'americas',
    coordinates: [-122.3321, 47.6062],
    aliases: ['seattle', 'bellevue', 'redmond', 'kirkland'],
  },
  {
    id: 'austin',
    name: 'Austin',
    countryCode: 'US',
    region: 'americas',
    coordinates: [-97.7431, 30.2672],
    aliases: ['austin', 'round rock'],
  },
  {
    id: 'boston',
    name: 'Boston',
    countryCode: 'US',
    region: 'americas',
    coordinates: [-71.0589, 42.3601],
    aliases: ['boston', 'cambridge', 'somerville', 'waltham'],
  },
  {
    id: 'los-angeles',
    name: 'Los Angeles',
    countryCode: 'US',
    region: 'americas',
    coordinates: [-118.2437, 34.0522],
    aliases: ['los angeles', 'santa monica', 'culver city', 'pasadena', 'burbank', 'irvine'],
  },
  {
    id: 'chicago',
    name: 'Chicago',
    countryCode: 'US',
    region: 'americas',
    coordinates: [-87.6298, 41.8781],
    aliases: ['chicago', 'evanston', 'naperville'],
  },
  {
    id: 'denver',
    name: 'Denver',
    countryCode: 'US',
    region: 'americas',
    coordinates: [-104.9903, 39.7392],
    aliases: ['denver', 'boulder', 'colorado springs'],
  },
  {
    id: 'washington-dc',
    name: 'Washington DC',
    countryCode: 'US',
    region: 'americas',
    coordinates: [-77.0369, 38.9072],
    aliases: ['washington', 'washington dc', 'dc', 'arlington', 'mclean', 'bethesda'],
  },
  {
    id: 'toronto',
    name: 'Toronto',
    countryCode: 'CA',
    region: 'americas',
    coordinates: [-79.3832, 43.6532],
    aliases: ['toronto', 'waterloo', 'mississauga', 'markham'],
  },
  {
    id: 'vancouver',
    name: 'Vancouver',
    countryCode: 'CA',
    region: 'americas',
    coordinates: [-123.1207, 49.2827],
    aliases: ['vancouver', 'burnaby', 'richmond'],
  },
  {
    id: 'montreal',
    name: 'Montreal',
    countryCode: 'CA',
    region: 'americas',
    coordinates: [-73.5673, 45.5017],
    aliases: ['montreal', 'laval'],
  },
  {
    id: 'sao-paulo',
    name: 'São Paulo',
    countryCode: 'BR',
    region: 'americas',
    coordinates: [-46.6333, -23.5505],
    aliases: ['sao paulo', 'são paulo', 'campinas'],
  },

  // Europe
  {
    id: 'london',
    name: 'London',
    countryCode: 'GB',
    region: 'europe',
    coordinates: [-0.1278, 51.5074],
    aliases: ['london', 'greater london', 'reading', 'cambridge uk', 'oxford'],
  },
  {
    id: 'berlin',
    name: 'Berlin',
    countryCode: 'DE',
    region: 'europe',
    coordinates: [13.405, 52.52],
    aliases: ['berlin', 'potsdam'],
  },
  {
    id: 'munich',
    name: 'Munich',
    countryCode: 'DE',
    region: 'europe',
    coordinates: [11.582, 48.1351],
    aliases: ['munich', 'münchen'],
  },
  {
    id: 'paris',
    name: 'Paris',
    countryCode: 'FR',
    region: 'europe',
    coordinates: [2.3522, 48.8566],
    aliases: ['paris', 'courbevoie', 'boulogne-billancourt'],
  },
  {
    id: 'amsterdam',
    name: 'Amsterdam',
    countryCode: 'NL',
    region: 'europe',
    coordinates: [4.9041, 52.3676],
    aliases: ['amsterdam', 'utrecht', 'rotterdam', 'the hague'],
  },
  {
    id: 'dublin',
    name: 'Dublin',
    countryCode: 'IE',
    region: 'europe',
    coordinates: [-6.2603, 53.3498],
    aliases: ['dublin', 'cork', 'galway'],
  },
  {
    id: 'stockholm',
    name: 'Stockholm',
    countryCode: 'SE',
    region: 'europe',
    coordinates: [18.0686, 59.3293],
    aliases: ['stockholm', 'kista', 'gothenburg'],
  },
  {
    id: 'zurich',
    name: 'Zurich',
    countryCode: 'CH',
    region: 'europe',
    coordinates: [8.5417, 47.3769],
    aliases: ['zurich', 'zürich', 'geneva', 'lausanne'],
  },
  {
    id: 'madrid',
    name: 'Madrid',
    countryCode: 'ES',
    region: 'europe',
    coordinates: [-3.7038, 40.4168],
    aliases: ['madrid'],
  },
  {
    id: 'barcelona',
    name: 'Barcelona',
    countryCode: 'ES',
    region: 'europe',
    coordinates: [2.1734, 41.3851],
    aliases: ['barcelona'],
  },
  {
    id: 'warsaw',
    name: 'Warsaw',
    countryCode: 'PL',
    region: 'europe',
    coordinates: [21.0122, 52.2297],
    aliases: ['warsaw', 'warszawa', 'krakow', 'wroclaw'],
  },
  {
    id: 'belgrade',
    name: 'Belgrade',
    countryCode: 'RS',
    region: 'europe',
    coordinates: [20.4489, 44.7866],
    aliases: ['belgrade', 'beograd', 'novi sad'],
  },

  // India
  {
    // Owner decision, 20 Dec 2026 ("one spelling in the data, Bengaluru"): this entry's name IS the
    // canonical spelling, because three writers take their spelling from it - the city extractor
    // (cityFromLocation, REGISTRY_BY_TOKEN), the city backfill's registry values, and the filter's primary
    // pattern. Renaming only the display would leave the data split. 'bangalore' stays an alias, so a reader
    // who types either spelling still resolves here and both spellings still match in the filter.
    id: 'blr',
    name: 'Bengaluru',
    countryCode: 'IN',
    region: 'asia_pac',
    coordinates: [77.5946, 12.9716],
    aliases: ['bangalore', 'bengaluru', 'whitefield', 'electronic city', 'koramangala', 'bellandur'],
  },
  {
    id: 'hyd',
    name: 'Hyderabad',
    countryCode: 'IN',
    region: 'asia_pac',
    coordinates: [78.4867, 17.385],
    aliases: ['hyderabad', 'secunderabad', 'hitec city', 'gachibowli'],
  },
  {
    id: 'pune',
    name: 'Pune',
    countryCode: 'IN',
    region: 'asia_pac',
    coordinates: [73.8567, 18.5204],
    // 'poona' is dead in this corpus (0 active rows against Pune's 3,098) and is here as insurance, not coverage:
    // a reader who types the old name should reach Pune, not an empty page that looks like a working filter.
    aliases: ['pune', 'hinjewadi', 'poona'],
  },
  {
    id: 'mumbai',
    name: 'Mumbai',
    countryCode: 'IN',
    region: 'asia_pac',
    coordinates: [72.8777, 19.076],
    aliases: ['mumbai', 'bombay', 'navi mumbai', 'thane', 'bkc', 'powai'],
  },
  {
    // Gurugram before Delhi NCR so a search for either spelling resolves to the city, not to the whole metro: the
    // metro entry keeps its own aliases for a reader who asks for "Delhi NCR". 2,402 active rows spell it one of the
    // two ways (1,756 Gurugram, 647 Gurgaon, some both), and before this entry a typed "Gurgaon" matched only its own
    // spelling.
    id: 'gurugram',
    name: 'Gurugram',
    countryCode: 'IN',
    region: 'asia_pac',
    coordinates: [77.0266, 28.4595],
    aliases: ['gurugram', 'gurgaon', 'gurgaon rural'],
  },
  {
    id: 'delhi-ncr',
    name: 'Delhi NCR',
    countryCode: 'IN',
    region: 'asia_pac',
    coordinates: [77.1025, 28.7041],
    aliases: ['delhi', 'new delhi', 'gurgaon', 'gurugram', 'noida', 'faridabad', 'ghaziabad'],
  },
  {
    id: 'chennai',
    name: 'Chennai',
    countryCode: 'IN',
    region: 'asia_pac',
    coordinates: [80.2707, 13.0827],
    aliases: ['chennai', 'madras'],
  },
  {
    // A picker value with no entry here falls back to its own spelling and misses every other one (26 Dec 2026): the
    // drawer offers "Kolkata, West Bengal" and "Ahmedabad, Gujarat", and neither city had an entry, so a reader who
    // picked Kolkata matched rows spelled "kolkata" and nothing else. "calcutta" is the spelling that matters - it is
    // the one Indian listings still use.
    id: 'kolkata',
    name: 'Kolkata',
    countryCode: 'IN',
    region: 'asia_pac',
    coordinates: [88.3639, 22.5726],
    aliases: ['kolkata', 'calcutta'],
  },
  {
    id: 'ahmedabad',
    name: 'Ahmedabad',
    countryCode: 'IN',
    region: 'asia_pac',
    coordinates: [72.5714, 23.0225],
    aliases: ['ahmedabad', 'ahemdabad', 'amdavad'],
  },

  // APAC & Middle East
  {
    id: 'singapore',
    name: 'Singapore',
    countryCode: 'SG',
    region: 'asia_pac',
    coordinates: [103.8198, 1.3521],
    aliases: ['singapore'],
  },
  {
    id: 'tokyo',
    name: 'Tokyo',
    countryCode: 'JP',
    region: 'asia_pac',
    coordinates: [139.6917, 35.6895],
    aliases: ['tokyo', 'shibuya', 'minato', 'chiyoda', 'shinjuku'],
  },
  {
    id: 'sydney',
    name: 'Sydney',
    countryCode: 'AU',
    region: 'asia_pac',
    coordinates: [151.2093, -33.8688],
    aliases: ['sydney', 'north sydney', 'surry hills'],
  },
  {
    id: 'melbourne',
    name: 'Melbourne',
    countryCode: 'AU',
    region: 'asia_pac',
    coordinates: [144.9631, -37.8136],
    aliases: ['melbourne', 'richmond vic'],
  },
  {
    id: 'seoul',
    name: 'Seoul',
    countryCode: 'KR',
    region: 'asia_pac',
    coordinates: [126.978, 37.5665],
    aliases: ['seoul', 'gangnam', 'pangyo'],
  },
  {
    id: 'tel-aviv',
    name: 'Tel Aviv',
    countryCode: 'IL',
    region: 'europe',
    coordinates: [34.7818, 32.0853],
    aliases: ['tel aviv', 'herzliya'],
  },
];

// 2. Country Centroids (for fallback when location is country-wide or unmapped city)
export const COUNTRY_CENTROIDS: Record<string, { name: string; coordinates: [number, number]; region: 'americas' | 'europe' | 'asia_pac' | 'global' }> = {
  US: { name: 'United States', coordinates: [-98.5795, 39.8283], region: 'americas' },
  IN: { name: 'India', coordinates: [78.9629, 20.5937], region: 'asia_pac' },
  GB: { name: 'United Kingdom', coordinates: [-3.436, 55.3781], region: 'europe' },
  DE: { name: 'Germany', coordinates: [10.4515, 51.1657], region: 'europe' },
  FR: { name: 'France', coordinates: [2.2137, 46.2276], region: 'europe' },
  CA: { name: 'Canada', coordinates: [-106.3468, 56.1304], region: 'americas' },
  AU: { name: 'Australia', coordinates: [133.7751, -25.2744], region: 'asia_pac' },
  NL: { name: 'Netherlands', coordinates: [5.2913, 52.1326], region: 'europe' },
  SE: { name: 'Sweden', coordinates: [18.6435, 60.1282], region: 'europe' },
  CH: { name: 'Switzerland', coordinates: [8.2275, 46.8182], region: 'europe' },
  ES: { name: 'Spain', coordinates: [-3.7492, 40.4637], region: 'europe' },
  IE: { name: 'Ireland', coordinates: [-8.2439, 53.4129], region: 'europe' },
  SG: { name: 'Singapore', coordinates: [103.8198, 1.3521], region: 'asia_pac' },
  JP: { name: 'Japan', coordinates: [138.2529, 36.2048], region: 'asia_pac' },
  BR: { name: 'Brazil', coordinates: [-51.9253, -14.235], region: 'americas' },
  IL: { name: 'Israel', coordinates: [34.8516, 31.0461], region: 'europe' },
  PL: { name: 'Poland', coordinates: [19.1451, 51.9194], region: 'europe' },
  RS: { name: 'Serbia', coordinates: [20.4489, 44.0165], region: 'europe' },
  KR: { name: 'South Korea', coordinates: [127.7669, 35.9078], region: 'asia_pac' },
};

/** The country a location names in words, or ''. */
function countryNamedIn(loc: string): string {
  if (/\b(united states|usa|us|u\.s(\.a)?)\b/i.test(loc)) return 'US';
  if (/\b(india|bharat)\b/i.test(loc)) return 'IN';
  if (/\b(united kingdom|uk|u\.k|great britain|(?<!\bnew )england|scotland)\b/i.test(loc)) return 'GB';
  if (/\b(germany|deutschland)\b/i.test(loc)) return 'DE';
  if (/\b(france)\b/i.test(loc)) return 'FR';
  if (/\b(canada)\b/i.test(loc)) return 'CA';
  if (/\b(australia)\b/i.test(loc)) return 'AU';
  if (/\b(netherlands|holland)\b/i.test(loc)) return 'NL';
  if (/\b(sweden)\b/i.test(loc)) return 'SE';
  if (/\b(switzerland)\b/i.test(loc)) return 'CH';
  if (/\b(spain|españa)\b/i.test(loc)) return 'ES';
  if (/\b(ireland)\b/i.test(loc)) return 'IE';
  if (/\b(singapore)\b/i.test(loc)) return 'SG';
  if (/\b(japan)\b/i.test(loc)) return 'JP';
  if (/\b(brazil|brasil)\b/i.test(loc)) return 'BR';
  if (/\b(poland|polska)\b/i.test(loc)) return 'PL';
  return '';
}

/**
 * State codes that mean something else after a city in this country, so they are no evidence of the US: the country's
 * own code is always one, and these are its regions ("Amsterdam, NH" is Noord-Holland, "Chennai, TN" is Tamil Nadu,
 * "Dublin, Co" is County Dublin, "Sydney, WA" is a list with Western Australia). "London, CA" is Canada as often as
 * California and keeps the answer it had.
 */
const NOT_A_US_STATE_AFTER: Record<string, string[]> = {
  AU: ['WA'],
  ES: ['CT', 'MD'],
  GB: ['CA'],
  IE: ['CO'],
  IN: ['TN'],
  NL: ['NH', 'UT'],
  PL: ['MA'],
};

type Region = 'US' | 'CA' | 'AU' | 'GB';
const REGIONS: Record<Region, Record<string, string>> = {
  US: usStates,
  CA: {
    AB: 'Alberta', BC: 'British Columbia', MB: 'Manitoba', NB: 'New Brunswick', NL: 'Newfoundland and Labrador',
    NS: 'Nova Scotia', NT: 'Northwest Territories', NU: 'Nunavut', ON: 'Ontario', PE: 'Prince Edward Island',
    QC: 'Quebec', SK: 'Saskatchewan', YT: 'Yukon',
  },
  AU: {
    ACT: 'Australian Capital Territory', NSW: 'New South Wales', NT: 'Northern Territory', QLD: 'Queensland',
    SA: 'South Australia', TAS: 'Tasmania', VIC: 'Victoria', WA: 'Western Australia',
  },
  GB: {},
};
const COUNTRY_WORDS: Record<string, string> = {
  US: 'United States|USA?|U[.]S[.]?(?:A[.]?)?',
  GB: 'United Kingdom|Great Britain|UK|U[.]K[.]?|(?<!new )England|Scotland|(?<!south )Wales',
};

/**
 * Where else a registry name is a real place: the states, provinces or UK that hold a town of that name with more than
 * 5,000 people (GeoNames, from the gazetteer on cm/city-extractor), plus the smaller Australian Richmonds and Waterloo.
 * A code says nothing by itself - WA is Washington and Western Australia, CA is California and Canada - so away from
 * the city's side it counts only for a pair listed here, and any other pair leaves the row where it was.
 */
const NAMESAKES: Record<string, Partial<Record<Region, string[]>>> = {
  amsterdam: { US: ['NY'] },
  belgrade: { US: ['MT'] },
  berkeley: { AU: ['NSW'] },
  berlin: { US: ['NH', 'NJ', 'WI', 'MD'] },
  boston: { GB: [] },
  cambridge: { CA: ['ON'], GB: [] },
  delhi: { US: ['CA'], CA: ['ON'] },
  dublin: { US: ['CA', 'OH', 'GA'] },
  evanston: { CA: ['AB'] },
  geneva: { US: ['IL', 'NY', 'OH'] },
  irvine: { GB: [] },
  kirkland: { CA: ['QC'] },
  london: { US: ['OH', 'KY'], CA: ['ON'] },
  madras: { US: ['OR'] },
  markham: { US: ['IL'] },
  melbourne: { US: ['FL'] },
  'north sydney': { CA: ['NS'] },
  oxford: { US: ['MS', 'OH', 'AL', 'CT', 'NC', 'MA', 'PA'] },
  paris: { US: ['TX', 'TN', 'KY', 'IL', 'ME'], CA: ['ON'] },
  potsdam: { US: ['NY'] },
  reading: { US: ['PA', 'MA', 'OH'] },
  richmond: { US: ['VA', 'CA', 'IN', 'KY', 'TX', 'MI', 'MO'], AU: ['VIC', 'NSW', 'QLD', 'SA', 'TAS'], GB: [] },
  rotterdam: { US: ['NY'] },
  somerville: { AU: ['VIC'] },
  sydney: { CA: ['NS'] },
  toronto: { AU: ['NSW'] },
  vancouver: { US: ['WA'] },
  waltham: { GB: [] },
  warsaw: { US: ['IN'] },
  washington: { GB: [] },
  waterloo: { US: ['IA', 'IL', 'NY'], AU: ['NSW'] },
};

/** The states the US pins are in, so that the state after one of them is read as its own. */
const PIN_STATES: Record<string, string[]> = {
  'sf-bay': ['CA'],
  nyc: ['NY'],
  seattle: ['WA'],
  austin: ['TX'],
  boston: ['MA'],
  'los-angeles': ['CA'],
  chicago: ['IL'],
  denver: ['CO'],
  'washington-dc': ['DC', 'VA', 'MD'],
};

// "London, New York" and "London, Washington, DC" are two cities.
const stateName = (name: string) => (name === 'Washington' ? 'Washington(?![ ,]+D[.]?C)' : name);
/**
 * A state's name after another place name is the state, never the city of that name: "Vancouver, Clark County,
 * Washington" is a Washington job, not the Washington DC pin, and "Vancouver, Washington, United States" is Vancouver
 * WA. The DC entry's `washington` alias therefore counts only where the place starts; its `dc` alias and its own
 * country tail keep "Washington, DC" and "Washington, D.C." on the pin.
 */
const STATE_NAME_AFTER_A_PLACE = new Set(['washington']);
const afterAPlace = '(?<![^;|]*, *)';
/** A county inside one place: "Clark County", "Boone Parish", "Brooklyn Borough". */
const COUNTY = '[^,;/|]*(?<![a-z0-9])(?:County|Parish|Borough)(?![a-z0-9])';
const countryWords = (cc: string) => COUNTRY_WORDS[cc] ?? COUNTRY_CENTROIDS[cc]?.name ?? cc;
// A region or a country has to end the place, so "London, or remote" is not Oregon and "Dublin, in-office" is not
// Indiana.
const ENDS = '(?= *(?:$|[,;/|()]|-?[0-9]{5}|-US)| +(?:-|&|or |and ))';
// The rest of one place: a list is split at ; / | and at "or", "and", "&".
const SAME_PLACE = '(?:(?! (?:or|and|&) )[^;/|])*';

/**
 * A case-insensitive pattern for "this text names the city in its own country", or null when no other country has one.
 *
 * It fails for a place that is somewhere else in every spot the city is named:
 *  - a US state against the city's own name, either side: "Vancouver, WA", "WA-Vancouver-98665".
 *  - a region further on in the same place, when NAMESAKES says the city is really there: "Vancouver, Clark County, WA",
 *    "Richmond, VIC", "Cambridge, ON". The city decides what the code means, never the code alone.
 *
 * "Vancouver, BC; Seattle, WA" and "Toronto, Atlanta, GA" match: a code never decides for a city it does not hold, for
 * another known city written right before it, or for a city whose own province or country is there too.
 *
 * The pin's count runs this as a RegExp and the pin's list sends the same string to Postgres, so the two cannot
 * disagree. It holds no backslash and no quote, which mean different things to JavaScript, PostgREST and Postgres.
 */
export function cityInOwnCountryPattern(city: GeoLocation, only?: Region): string | null {
  const cc = city.countryCode;
  const names = [...new Set([city.name.toLowerCase(), ...(city.aliases ?? [])])];
  const abroad = (Object.keys(REGIONS) as Region[]).filter(
    (r) => r !== cc && (!only || r === only) && (r === 'US' || names.some((n) => NAMESAKES[n]?.[r])),
  );
  if (abroad.length === 0) return null;

  const us = COUNTRY_WORDS.US;
  const notHere = [cc, ...(NOT_A_US_STATE_AFTER[cc] ?? [])];
  let before = '';
  let beside = '';
  if (abroad.includes('US')) {
    const codes = Object.keys(usStates).filter((code) => !notHere.includes(code)).join('|');
    const states = Object.values(usStates).filter((name) => name !== 'New York').map(stateName).join('|');
    // The other order: "WA-Vancouver-98665", "US-WA-Vancouver". It counts only where a place starts, so the WA in
    // "Seattle, WA, Vancouver, BC" stays with Seattle.
    before = `(?<!(?:^|[;/|]) *(?:(?:${us}) *[-,] *(?:(?:${codes}) *[-,] *)?|(?:${codes})-))`;
    // "Richmond, CA" is Canada or California. "Richmond, CA, USA" is not.
    const ownCodeInUs = cc in usStates ? `|${cc}(?: +[0-9]{5})?[ ,-]+(?:${us})` : '';
    beside = `(?! *[ ,(-] *(?:${codes}|${states}|${us}${ownCodeInUs})${ENDS})`;
  }

  /** "No region of a country where this name is also a town": in front of it, or further on in the same place. */
  const spelled = names.map((name) => {
    const isName = name === city.name.toLowerCase();
    const stateAfterAPlace = STATE_NAME_AFTER_A_PLACE.has(name) && !isName ? afterAPlace : '';
    const text = `${stateAfterAPlace}${isName ? `${city.name}[a-z0-9]*` : `(?<![a-z0-9])${name}`}(?![a-z0-9])`;
    let front = '';
    const back: string[] = [];
    for (const r of abroad) {
      const held = NAMESAKES[name]?.[r]?.filter((code) => !notHere.includes(code));
      if (!held) continue;
      const where = [...held, ...held.map((code) => REGIONS[r][code]).filter((n) => n !== 'New York').map(stateName)];
      if (held.length > 0) front += `(?<!(?:^|[;/|]) *(?:(?:${countryWords(r)}) *[-,] *)?(?:${where.join('|')}) *[-,] *(?:[^,;/|]*, *)?)`;
      // "Dublin, Austin, TX" is two cities: the state belongs to the known city in front of it.
      const theirs = TRUSTED_CITIES.filter(
        (c) => c !== city && (held.includes(c.countryCode) || (r === 'US' ? PIN_STATES[c.id]?.some((st) => held.includes(st)) : c.countryCode === r)),
      ).flatMap((c) => c.aliases ?? []);
      const lastWords = [...new Set(theirs)].filter((n) => n !== name && !theirs.some((m) => n.endsWith(` ${m}`)));
      const notTheirs = lastWords.length > 0 ? `(?<![ ,(-](?:${lastWords.join('|')})[ ,(-]+)` : '';
      back.push(`${notTheirs}(?:${[...where, countryWords(r)].join('|')})`);
    }
    // A county and then a state settle the place: "Berlin, Hartford County, CT" is a Connecticut job, not Berlin, and
    // "Madrid, Boone County, Iowa" is Iowa. Every state counts here, not only the ones NAMESAKES lists for this name,
    // because the text saying the city is in another state has settled it. The county is what makes it one place: a
    // bare second name is a second city ("Toronto, Atlanta, GA"), which is the owner's open question and keeps its pin.
    if (abroad.includes('US')) {
      const usStatesHere = Object.entries(usStates).filter(([code]) => !notHere.includes(code));
      const stateCodes = usStatesHere.map(([code]) => code).join('|');
      const stateNames = usStatesHere
        .map(([, state]) => state)
        .filter((state) => state !== 'New York')
        .map(stateName)
        .join('|');
      back.push(`${COUNTY}[ ,]*(?:${stateCodes}|${stateNames})`);
    }
    return { text, held: back.length > 0, clear: back.length > 0 ? `${front}${text}(?!${SAME_PLACE}[ ,(-](?:${back.join('|')})${ENDS})` : text };
  });
  // Its own province or country further on: the place is here, whatever else the text holds.
  const own = [cc, countryWords(cc), ...Object.entries(REGIONS[cc as Region] ?? {}).flat()].join('|');
  const ours = spelled.filter((n) => n.held).map((n) => n.text).join('|');
  const inOwn = ours && `(?:${ours})(?=${SAME_PLACE}[ ,(-](?:${own})${ENDS})|`;
  return `${before}(?:${inOwn}${spelled.map((n) => n.clear).join('|')})${beside}`;
}

const patterns = new Map<string, RegExp | null>();
function inOwnCountry(city: GeoLocation, loc: string, only?: Region): boolean {
  const key = `${city.id} ${only ?? ''}`;
  let pattern = patterns.get(key);
  if (pattern === undefined) {
    const source = cityInOwnCountryPattern(city, only);
    pattern = source ? new RegExp(source, 'i') : null;
    patterns.set(key, pattern);
  }
  return pattern === null || pattern.test(loc);
}

/**
 * Whether a place after the city names a US state, by code or by name: "Vancouver, Clark County, Washington".
 *
 * Only the places after the first one are read, so a city whose own name is a state's ("Washington") is not read as
 * the state in its own name.
 */
function usStateAfterTheCity(loc: string): boolean {
  const states: Record<string, string> = usStates;
  const places = loc.split(/[,;|/]/).map((part) => part.trim());
  return places.slice(1).some((place) => {
    const word = place.replace(/[.\s]+$/, '');
    return Boolean(states[word]) || Object.values(states).some((name) => name.toLowerCase() === word);
  });
}

/** The other country the text puts this city in, or '' when it is where the registry has it. */
function namesakeCountry(city: GeoLocation, loc: string): string {
  if (inOwnCountry(city, loc)) return '';
  // A country the text names and the city is not in is where the job is: "Berlin, ... , France" is France.
  const named = countryNamedIn(loc);
  if (named && named !== city.countryCode) return named;
  // A state the text names and the city is not in is the United States: "Vancouver, Clark County, Washington" is a
  // Washington job, which the DC pin used to take because the state and the pin share a name.
  if (usStateAfterTheCity(loc)) return 'US';
  return (Object.keys(REGIONS) as Region[]).find((r) => !inOwnCountry(city, loc, r)) ?? 'US';
}

/**
 * Normalizes raw location string and country_code into a resolved Geo target.
 */
export function resolveLocation(
  rawLocation: string | null | undefined,
  rawCountryCode: string | null | undefined,
  remoteScope: string | null | undefined,
  remoteEligibility: string | null | undefined
): ResolvedLocation {
  const loc = (rawLocation || '').toLowerCase().trim();
  const cc = (rawCountryCode || '').toUpperCase().trim();

  // 1. Worldwide Remote Check: strictly true global remote roles
  const isWorldwideRemote =
    (remoteScope === 'remote' || loc.includes('remote')) &&
    (remoteEligibility === 'worldwide' ||
      /\b(worldwide|anywhere|global|all timezones|work from anywhere)\b/i.test(loc));

  if (isWorldwideRemote) {
    return {
      type: 'worldwide_remote',
      id: 'worldwide-remote',
      name: 'Worldwide Remote',
      countryCode: null,
      region: 'global',
      coordinates: null,
    };
  }

  // The job's country: its code, else a country the text names. A city counts only when it is in that country (31 Dec
  // 2026): "London, Ontario" with code CA was a London pin, and "Cambridge, UK" was a Boston one.
  let effectiveCc = cc || countryNamedIn(loc);
  let elsewhere = '';

  // 2. Match trusted tech hub cities by alias or name
  if (loc) {
    for (const city of TRUSTED_CITIES) {
      if (effectiveCc && city.countryCode !== effectiveCc) continue;
      const named =
        loc.includes(city.name.toLowerCase()) ||
        // Word boundary check for a city alias
        (city.aliases ?? []).some((alias) =>
          new RegExp(`\\b${alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(loc)
        );
      if (!named) continue;
      // With no code, the state or province says which one it is: "Richmond, VA" is not in Vancouver.
      const abroad = cc ? '' : namesakeCountry(city, loc);
      if (abroad) {
        elsewhere ||= abroad;
        continue;
      }
      return {
        type: 'city',
        id: city.id,
        name: city.name,
        countryCode: city.countryCode,
        region: city.region,
        coordinates: city.coordinates,
      };
    }
  }
  effectiveCc ||= elsewhere;

  // 3. Fallback: the country itself, when it is known or named.
  if (effectiveCc && COUNTRY_CENTROIDS[effectiveCc]) {
    const cData = COUNTRY_CENTROIDS[effectiveCc];
    return {
      type: 'country',
      id: `country-${effectiveCc.toLowerCase()}`,
      name: cData.name,
      countryCode: effectiveCc,
      region: cData.region,
      coordinates: cData.coordinates,
    };
  }

  // 4. Unlocated bucket (unknown country + unknown city)
  return {
    type: 'unlocated',
    id: 'unlocated',
    name: 'Unlocated',
    countryCode: null,
    region: 'global',
    coordinates: null,
  };
}
