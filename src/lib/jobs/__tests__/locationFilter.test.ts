import { describe, expect, it } from "vitest";
import { LOCATION_OPTIONS } from "@/data/onboardingCategories";
import { applyLocationPoolFilter, locationAdmitsRow, locationMatchesPatterns, locationOrClause, normaliseLocationInput, resolveLocationFilter, resolvePlaceCountryCode } from "@/lib/jobs/locationFilter";
import { applySearchFilters, type SearchFilterCtx } from "@/lib/jobs/searchFilters";

/**
 * Cities in the search filter (13 Dec 2026).
 *
 * Every one of the nine values the city picker offers returned ZERO active jobs: the filter stripped the comma and did
 * one `location ILIKE '%bengaluru karnataka%'`, while the corpus writes "Bengaluru, Karnataka". A metro is worse than
 * that: "Delhi NCR" is four different strings in the data and nothing summed them. These assertions drive the real
 * filter and read the clause it builds, so a regression fails here rather than in a reader's empty feed.
 */

/** Records every call the query builder receives, so the clause can be read rather than guessed. */
interface RecorderQuery {
  calls: Array<{ method: string; args: any[] }>;
  // Declared so the pool-filter helper's generic constraint accepts the recorder; the Proxy fills them in.
  or: (clause: string) => RecorderQuery;
  ilike: (column: string, pattern: string) => RecorderQuery;
  [method: string]: any;
}

function recorder(): RecorderQuery {
  const calls: Array<{ method: string; args: any[] }> = [];
  const q: any = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === "calls") return calls;
        return (...args: any[]) => {
          calls.push({ method: String(prop), args });
          return q;
        };
      },
    }
  );
  return q as RecorderQuery;
}

function ctx(over: Partial<SearchFilterCtx> = {}): SearchFilterCtx {
  return {
    category: "all",
    remoteOnly: false,
    countryCodeParam: "",
    locationParam: "",
    jobTypeParam: "",
    levelParam: "",
    experienceParam: "",
    workModelParam: "",
    dateParam: "",
    feedConstraints: { excludedTitles: [], includedCompanies: [], excludedCompanies: [], datePosted: "" },
    requiredYears: null,
    companyParam: "",
    salaryMinParam: "",
    sourceTypeParam: "",
    hasServiceKey: true,
    cleanQuery: "",
    ...over,
  };
}

function locationClauses(locationParam: string): string[] {
  const q = recorder();
  applySearchFilters(q, ctx({ locationParam }));
  return q.calls
    .filter((c) => c.method === "or" || c.method === "ilike")
    .map((c) => String(c.args[0] ?? "") + " " + String(c.args[1] ?? ""))
    .filter((c) => c.includes("location"));
}

describe("the picker's own values all resolve", () => {
  it("every value LOCATION_OPTIONS offers produces at least one pattern", () => {
    // The guard the whole change hangs on: a value the app suggests that resolves to nothing is a filter that
    // silently matches nothing, which is exactly what shipped.
    for (const value of LOCATION_OPTIONS) {
      const resolved = resolveLocationFilter(value);
      expect(resolved.patterns.length, `${value} must resolve to at least one pattern`).toBeGreaterThan(0);
      for (const p of resolved.patterns) {
        expect(p.trim().length, `${value} -> empty pattern`).toBeGreaterThan(0);
        expect(p.includes(","), `${value} -> pattern with a comma would split the or() list: ${p}`).toBe(false);
      }
    }
  });

  it("no pattern keeps the comma-and-space shape that matched nothing", () => {
    for (const value of LOCATION_OPTIONS) {
      for (const p of resolveLocationFilter(value).patterns) {
        expect(p).not.toMatch(/,\s*/);
        expect(p).not.toMatch(/\s{2,}/);
      }
    }
  });
});

describe("a metro is its spellings", () => {
  it("Bengaluru covers Bengaluru and Bangalore", () => {
    const { patterns } = resolveLocationFilter("Bengaluru, Karnataka");
    expect(patterns).toEqual(expect.arrayContaining(["bengaluru", "bangalore"]));
  });

  it("Delhi NCR covers the four strings the corpus actually holds", () => {
    const { patterns } = resolveLocationFilter("Delhi NCR (Delhi, Gurugram, Noida)");
    expect(patterns).toEqual(expect.arrayContaining(["delhi", "gurugram", "gurgaon", "noida"]));
  });

  it("a country-qualified value resolves the same as the bare city", () => {
    expect(resolveLocationFilter("Bengaluru, Karnataka, India").patterns).toEqual(
      resolveLocationFilter("Bengaluru, Karnataka").patterns
    );
  });

  it("an unknown place is matched as typed rather than dropped", () => {
    expect(resolveLocationFilter("Atlantis").patterns).toEqual(["atlantis"]);
    expect(resolveLocationFilter("Somewhere, Nowhere").patterns).toEqual(["somewhere"]);
  });

  it("remote keeps the remote clause instead of becoming a substring", () => {
    expect(resolveLocationFilter("Worldwide / Remote").kind).toBe("remote");
    expect(resolveLocationFilter("remote").kind).toBe("remote");
  });

  it("an empty value resolves to nothing, which the callers skip", () => {
    expect(resolveLocationFilter("   ").patterns).toEqual([]);
    expect(locationOrClause([])).toBeNull();
  });
});

describe("the clause the search filter builds", () => {
  it("ORs the metro's spellings for a picked city", () => {
    const clauses = locationClauses("Bengaluru, Karnataka").join(" | ");
    expect(clauses).toContain("location.ilike.%bengaluru%");
    expect(clauses).toContain("location.ilike.%bangalore%");
  });

  it("never sends the old comma-stripped phrase", () => {
    for (const value of LOCATION_OPTIONS) {
      const clauses = locationClauses(value).join(" | ").toLowerCase();
      expect(clauses, `${value} still sends the dead phrase`).not.toContain("bengaluru karnataka");
      expect(clauses).not.toContain("delhi ncr delhi gurugram noida");
    }
  });

  it("covers the whole Delhi metro, not just one name", () => {
    const clauses = locationClauses("Delhi NCR (Delhi, Gurugram, Noida)").join(" | ");
    for (const name of ["delhi", "gurugram", "gurgaon", "noida"]) {
      expect(clauses).toContain(`location.ilike.%${name}%`);
    }
  });

  it("a single-pattern value stays a plain ilike rather than an or() list", () => {
    const q = recorder();
    applySearchFilters(q, ctx({ locationParam: "Atlantis" }));
    expect(q.calls.some((c) => c.method === "ilike" && String(c.args[1]).includes("atlantis"))).toBe(true);
    expect(q.calls.some((c) => c.method === "or" && String(c.args[0]).includes("location"))).toBe(false);
  });
});

describe("normaliseLocationInput", () => {
  it("keeps the comma, drops the characters that break a PostgREST filter, collapses whitespace", () => {
    expect(normaliseLocationInput("  Bengaluru,   Karnataka ")).toBe("bengaluru, karnataka");
    expect(normaliseLocationInput("Delhi NCR (Delhi, Gurugram)")).toBe("delhi ncr delhi, gurugram");
    expect(normaliseLocationInput("a%b_c\"d'e;f")).toBe("a b c d e f");
  });
});

describe("applyLocationPoolFilter (the route pool query, not the filter)", () => {
  // The pool query decides which rows are even read. It used to be a bare `location ilike %term%`, so a reader typing
  // "Gurgaon" never let a "Gurugram" row into the pool and no downstream alias resolution could recover it.
  it("expands a spelling to every alias of the city it names", () => {
    const q = recorder();
    applyLocationPoolFilter(q, "Gurgaon");
    const orCall = q.calls.find((c) => c.method === "or");
    expect(orCall, "an alias-bearing city must OR its spellings, not ilike one").toBeTruthy();
    const clause = String(orCall!.args[0]);
    expect(clause).toContain("location.ilike.%gurugram%");
    expect(clause).toContain("location.ilike.%gurgaon%");
    // Both spellings resolve to the city, not to the metro: a reader asking for Gurgaon gets Gurugram rows and is not
    // handed all of Delhi NCR. The metro still answers a "Delhi NCR" search through its own entry.
    expect(clause).not.toContain("location.ilike.%noida%");
    expect(clause).not.toContain("location.ilike.%delhi%");
  });

  it("keeps the remote clause as it was", () => {
    const q = recorder();
    applyLocationPoolFilter(q, "Remote");
    const orCall = q.calls.find((c) => c.method === "or");
    expect(String(orCall!.args[0])).toBe("remote.eq.true,location.ilike.%remote%");
  });

  it("leaves the query untouched for an empty value or 'all'", () => {
    for (const v of ["", "   ", "all", "ALL"]) {
      const q = recorder();
      applyLocationPoolFilter(q, v);
      expect(q.calls).toHaveLength(0);
    }
  });

  it("falls back to a single ilike for a place the registry does not know", () => {
    const q = recorder();
    applyLocationPoolFilter(q, "Atlantis");
    expect(q.calls.some((c) => c.method === "ilike" && String(c.args[1]).includes("atlantis"))).toBe(true);
    expect(q.calls.some((c) => c.method === "or")).toBe(false);
  });
});

/**
 * The client's place filter on a masked row (21 Dec 2026, found live).
 *
 * The paywall blanks `location` for guests and Free and marks the row `comp_masked: true`, while the server has already
 * answered the reader's place filter for it. Testing the blank field dropped every masked row, so a city-filtered feed
 * stopped at the unmasked remainder - five cards on /jobs?location=Mumbai - while the tail kept asking for pages it then
 * threw away. The rule lives here, in the one function the client and the pool clause share, rather than in a second
 * predicate beside it.
 */
describe("locationAdmitsRow: a masked row is taken on the server's word, and only when its place is blank", () => {
  it("keeps a row whose city matches", () => {
    expect(locationAdmitsRow({ location: "Mumbai, Maharashtra", comp_masked: false }, "Mumbai")).toBe(true);
  });

  it("drops a row whose city does not match - the filter still works wherever the client can see the place", () => {
    expect(locationAdmitsRow({ location: "Pune, Maharashtra", comp_masked: false }, "Mumbai")).toBe(false);
  });

  it("drops an unmasked row with no location: nothing was blanked, so there is nothing to take on trust", () => {
    expect(locationAdmitsRow({ location: "", comp_masked: false }, "Mumbai")).toBe(false);
    expect(locationAdmitsRow({ location: null }, "Mumbai")).toBe(false);
  });

  it("keeps a masked row with no location - the server already answered the place filter", () => {
    expect(locationAdmitsRow({ location: "", comp_masked: true }, "Mumbai")).toBe(true);
    expect(locationAdmitsRow({ location: null, comp_masked: true }, "Mumbai")).toBe(true);
  });

  it("still checks a masked row that carries a real city", () => {
    expect(locationAdmitsRow({ location: "Mumbai", comp_masked: true }, "Mumbai")).toBe(true);
    expect(locationAdmitsRow({ location: "Pune", comp_masked: true }, "Mumbai")).toBe(false);
  });

  it("no place selected means nothing is filtered", () => {
    expect(locationAdmitsRow({ location: "Pune", comp_masked: false }, "")).toBe(true);
  });
});

/**
 * A place match is a place in a country (25 Dec 2026).
 *
 * "Kota" is a city in Rajasthan and also the Indonesian word for city, so `location.ilike.%kota%` answered with "KOTA
 * BANDUNG, Jawa Barat, id" and "Kota Jakarta Selatan, Indonesia" beside "Kota, Rajasthan, IN" - reproduced live on the
 * public search route on 25 Dec, presented as a strict match. The substring prefilter cannot know; the row predicate
 * can, because the row states its own country.
 */
describe("a city filter does not cross the country the request names", () => {
  const rows = [
    { location: "Kota, Rajasthan, IN", country_code: "IN" },
    { location: "KOTA BANDUNG, Jawa Barat, id", country_code: "ID" },
    { location: "Kota Jakarta Selatan, Indonesia", country_code: "ID" },
    { location: "Kota Kinabalu, Sabah, Malaysia", country_code: "MY" },
  ];

  it("Kota with country IN keeps the Indian row and drops every other country's", () => {
    const got = rows.filter((r) => locationAdmitsRow(r, "Kota", "IN")).map((r) => r.location);
    expect(got).toEqual(["Kota, Rajasthan, IN"]);
  });

  it("a city that exists in two countries never returns the other one when a country is set", () => {
    const twoCountries = [
      { location: "Kota, Rajasthan, IN", country_code: "IN" },
      { location: "Kota Kinabalu, Sabah, Malaysia", country_code: "MY" },
    ];
    expect(twoCountries.filter((r) => locationAdmitsRow(r, "Kota", "MY")).map((r) => r.country_code)).toEqual(["MY"]);
    expect(twoCountries.filter((r) => locationAdmitsRow(r, "Kota", "IN")).map((r) => r.country_code)).toEqual(["IN"]);
  });

  it("a row that states no country is left to the text decision, so a remote row is not lost", () => {
    expect(locationAdmitsRow({ location: "Kota, Rajasthan", country_code: null }, "Kota", "IN")).toBe(true);
  });

  it("without a country in the request the answer is unchanged - that case needs its own decision", () => {
    expect(rows.filter((r) => locationAdmitsRow(r, "Kota")).map((r) => r.country_code)).toEqual(["IN", "ID", "ID", "MY"]);
  });
});

/**
 * The country reaching the place rule is the code the country clause used (25 Dec 2026).
 *
 * The clause accepts names and codes alike and normalises them; a predicate handed the raw string compared "India" to
 * a stored "IN" and dropped every row the clause had just admitted - the empty page the clause's own comment records
 * from 19 Dec. The bar's own clears ("all", and "any" through isExplicitClear) must scope nothing at all.
 */
describe("the place rule is handed a resolved country code", () => {
  it("a country NAME resolves to its code, so country=India does not empty the page", () => {
    expect(resolvePlaceCountryCode("India")).toBe("IN");
    expect(
      locationAdmitsRow({ location: "Kota, Rajasthan, IN", country_code: "IN" }, "Kota", resolvePlaceCountryCode("India"))
    ).toBe(true);
  });

  it("a code passes through, in either case", () => {
    expect(resolvePlaceCountryCode("IN")).toBe("IN");
    expect(resolvePlaceCountryCode("in")).toBe("IN");
  });

  it("the bar's clears scope nothing", () => {
    for (const clear of ["any", "ALL", "all", "", null, undefined]) {
      expect(resolvePlaceCountryCode(clear as string | null | undefined), String(clear)).toBe("");
    }
    expect(
      locationAdmitsRow({ location: "KOTA BANDUNG, Jawa Barat, id", country_code: "ID" }, "Kota", resolvePlaceCountryCode("any"))
    ).toBe(true);
  });
});

// Two picker values had no registry entry (26 Dec 2026): "Kolkata, West Bengal" and "Ahmedabad, Gujarat". An
// unregistered city falls back to its own spelling, so a reader who picked Kolkata matched rows spelled "kolkata" and
// nothing else - which is the 13 Dec failure in a smaller form, and silent. The cell names the row that failed.
describe("a picker value with no registry entry would fall back to its own spelling", () => {
  it("a Kolkata search finds a row stored as Calcutta", () => {
    const resolved = resolveLocationFilter("Kolkata, West Bengal");
    expect(resolved.patterns, "the registry resolves Kolkata to its own spellings").toContain("calcutta");
    expect(
      locationMatchesPatterns("Calcutta, West Bengal, India", resolved.patterns),
      "a row that spells it Calcutta is found by a Kolkata search"
    ).toBe(true);
  });

  it("an Ahmedabad search finds the misspelling and the Gujarati name", () => {
    // 26 Dec 2026 (review): the first version of this cell only asserted that "Ahmedabad, Gujarat, India" matches, and
    // that passes on main without any entry at all - the unregistered fallback uses the picker's own spelling, which is
    // exactly this string. A green that cannot go red is not evidence. These two spellings are the ones Indian listings
    // actually use, and neither is the picker's value, so only a registry entry can supply them.
    const resolved = resolveLocationFilter("Ahmedabad, Gujarat");
    expect(resolved.patterns, "the registry resolves Ahmedabad to its own spellings").toContain("ahemdabad");
    expect(resolved.patterns, "and to the Gujarati name").toContain("amdavad");
    expect(
      locationMatchesPatterns("Ahemdabad, Gujarat, India", resolved.patterns),
      "a row that spells it Ahemdabad is found by an Ahmedabad search"
    ).toBe(true);
    expect(locationMatchesPatterns("Amdavad, Gujarat, India", resolved.patterns)).toBe(true);
  });
});
