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
 * "Dublin, Co" is County Dublin). "London, CA" is Canada as often as California and keeps the answer it had.
 */
const NOT_A_US_STATE_AFTER: Record<string, string[]> = {
  ES: ['CT', 'MD'],
  GB: ['CA'],
  IE: ['CO'],
  IN: ['TN'],
  NL: ['NH', 'UT'],
  PL: ['MA'],
};

/**
 * A case-insensitive pattern for "this text names the city, and not as a US town", or null for a US city.
 *
 * "Vancouver, WA", "Vancouver, Washington, United States" and "WA-Vancouver-98665" do not match for Vancouver.
 * "Vancouver, BC; Seattle, WA" does: only the state written against the city's own name counts, the rule the Python
 * ingest applies (_US_NAMESAKE_RE in scripts/scraper/enrichment.py), so another place in the list never decides.
 *
 * The pin's count runs this as a RegExp and the pin's list sends the same string to Postgres, so the two cannot
 * disagree. It holds no backslash and no quote, which mean different things to JavaScript, PostgREST and Postgres.
 */
export function cityOutsideUsPattern(city: GeoLocation): string | null {
  if (city.countryCode === 'US') return null;
  const notHere = [city.countryCode, ...(NOT_A_US_STATE_AFTER[city.countryCode] ?? [])];
  const codes = Object.keys(usStates).filter((code) => !notHere.includes(code)).join('|');
  // "London, New York" and "London, Washington, DC" are two cities.
  const names = Object.values(usStates)
    .filter((name) => name !== 'New York')
    .map((name) => (name === 'Washington' ? 'Washington(?![ ,]+D[.]?C)' : name))
    .join('|');
  const us = 'United States|USA?|U[.]S[.]?(?:A[.]?)?';
  const state = `(?:${codes}|${names})`;
  // The state has to end the place, so "London, or remote" is not Oregon and "Dublin, in-office" is not Indiana.
  const ends = '(?= *(?:$|[,;/|()]|-?[0-9]{5}|-US)| +(?:-|&|or |and ))';
  // The other order: "WA-Vancouver-98665", "US-WA-Vancouver". It counts only where a place starts, so the WA in
  // "Seattle, WA, Vancouver, BC" stays with Seattle.
  const before = `(?<!(?:^|[;/|]) *(?:(?:${us}) *[-,] *(?:(?:${codes}) *[-,] *)?|(?:${codes})-))`;
  const others = (city.aliases ?? []).join('|');
  const named = `(?:${city.name}[a-z0-9]*${others ? `|(?<![a-z0-9])(?:${others})` : ''})(?![a-z0-9])`;
  return `${before}${named}(?! *[ ,(-] *(?:${state}|${us})${ends})`;
}

const outsideUs = new Map<string, RegExp | null>();
function namedOnlyAsUsTown(city: GeoLocation, loc: string): boolean {
  let pattern = outsideUs.get(city.id);
  if (pattern === undefined) {
    const source = cityOutsideUsPattern(city);
    pattern = source ? new RegExp(source, 'i') : null;
    outsideUs.set(city.id, pattern);
  }
  return pattern !== null && !pattern.test(loc);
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
  let usTown = false;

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
      // With no code, a state written against the city says which one it is: "Richmond, VA" is not in Vancouver.
      if (!cc && namedOnlyAsUsTown(city, loc)) {
        usTown = true;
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
  if (!effectiveCc && usTown) effectiveCc = 'US';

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
