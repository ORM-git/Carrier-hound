import { describe, expect, it } from "vitest";
import { LOCATION_OPTIONS } from "@/data/onboardingCategories";
import { TRUSTED_CITIES } from "@/lib/geo/cities";
import { locationOrClause, normaliseLocationInput, resolveLocationFilter } from "@/lib/jobs/locationFilter";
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


describe("resolveLocationFilter: a city inside a multi-city metro", () => {
  const patterns = (input: string) => resolveLocationFilter(input).patterns;

  it("expands Gurugram only to Gurugram's own spellings", () => {
    expect(patterns("Gurugram, Haryana")).toEqual(["gurugram", "gurgaon"]);
    expect(patterns("Gurgaon")).toEqual(["gurugram", "gurgaon"]);
  });

  it("does not mix a neighbouring NCR city into Gurugram", () => {
    for (const name of ["noida", "faridabad", "ghaziabad", "delhi"]) {
      expect(patterns("Gurugram, Haryana")).not.toContain(name);
    }
  });

  it("keeps Noida's own spellings together", () => {
    expect(patterns("Noida, Uttar Pradesh")).toEqual(["noida", "greater noida"]);
  });

  it("expands the metro itself to all of it", () => {
    expect(patterns("Delhi NCR")).toEqual(
      expect.arrayContaining(["delhi", "new delhi", "gurgaon", "gurugram", "noida", "faridabad", "ghaziabad"]),
    );
  });

  it("leaves a metro whose aliases are neighbourhoods of one city alone", () => {
    expect(patterns("Bengaluru, Karnataka")).toEqual(
      expect.arrayContaining(["bangalore", "bengaluru", "whitefield"]),
    );
  });
});

describe("resolveLocationFilter: every city in a multi-city metro answers for itself", () => {
  // Data-driven off the registry: a city added to the metro's subCities table is covered without a new case here, which
  // is the property that stops a future addition from quietly expanding to the whole region.
  const ncr = TRUSTED_CITIES.find((c) => c.id === "delhi-ncr")!;

  it("expands each city only to its own spellings", () => {
    for (const spellings of Object.values(ncr.subCities || {})) {
      for (const spelling of spellings) {
        const patterns = resolveLocationFilter(spelling).patterns;
        expect(patterns.length, `${spelling} must resolve to something`).toBeGreaterThan(0);
        for (const pattern of patterns) {
          expect(spellings, `${spelling} must not expand to ${pattern}`).toContain(pattern);
        }
      }
    }
  });

  it("expands the region name to every city in the region", () => {
    const patterns = resolveLocationFilter("Delhi NCR").patterns;
    for (const spellings of Object.values(ncr.subCities || {})) {
      for (const spelling of spellings) expect(patterns).toContain(spelling);
    }
  });
});
