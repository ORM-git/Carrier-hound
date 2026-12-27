import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { filterRowsByLocation, locationAdmitsRow, locationMatchesFilter, locationMatchesPatterns } from "../locationFilter";
import { passesFilter } from "../relaxedRow";

/**
 * Owner, 14 Dec: the pool clause is `location.ilike.%pattern%`, so a registry alias matches inside a longer word. Live
 * on the deadline answer, 5 of 5 runs: a reader who filtered San Francisco was served a Sales Advisor in Mansfield,
 * Massachusetts, because the San Francisco entry carries the alias "sf" and "Man-sf-ield" contains it.
 *
 * Both directions are asserted, because the cheap fix - deleting short aliases - would take San Francisco with it.
 */
describe("location patterns match at token boundaries", () => {
  it("still matches the city and its metro aliases", () => {
    expect(locationMatchesFilter("San Francisco, CA, US", "San Francisco")).toBe(true);
    expect(locationMatchesFilter("Oakland, CA", "San Francisco")).toBe(true);
    expect(locationMatchesFilter("Mountain View, CA, US", "San Francisco")).toBe(true);
    expect(locationMatchesFilter("SF, NY, Seattle, Remote", "San Francisco")).toBe(true);
    expect(locationMatchesFilter("San Francisco surroundings", "San Francisco")).toBe(true);
    expect(locationMatchesFilter("South San Francisco, CA", "San Francisco")).toBe(true);
  });

  it("does not match an alias inside a longer word", () => {
    // The live defect: "sf" inside "Mansfield".
    expect(locationMatchesFilter("Mansfield, MA, United States", "San Francisco")).toBe(false);
    // The same shape with another short alias, so the rule is the boundary and not a special case for "sf".
    expect(locationMatchesPatterns("Newark, DE", ["new"])).toBe(false);
    expect(locationMatchesPatterns("Gurugram", ["gurugram"])).toBe(true);
  });

  it("matches a whole word, never a fragment of one", () => {
    expect(locationMatchesPatterns("Remote - Berlin", ["berlin"])).toBe(true);
    expect(locationMatchesPatterns("Berlin Heights, OH", ["berlin"])).toBe(true);
    expect(locationMatchesPatterns("Berlindale, OH", ["berlin"])).toBe(false);
    expect(locationMatchesPatterns("", ["berlin"])).toBe(false);
    expect(locationMatchesPatterns(null, ["berlin"])).toBe(false);
  });

  it("keeps the remote branch", () => {
    expect(locationMatchesFilter("Remote (Worldwide)", "remote")).toBe(true);
    expect(locationMatchesFilter("Berlin, Germany", "remote")).toBe(false);
  });

  it("Sfântu Gheorghe is not San Francisco: the boundary is Unicode-aware, not ASCII-only", () => {
    // The ASCII class ([^a-z0-9]) treated "â" as a boundary, so "sf" matched "Sfântu Gheorghe" - the same defect as
    // Mansfield, reached through a letter the class did not know about. Its own case so a regression names it.
    expect(locationMatchesPatterns("Sfântu Gheorghe, Romania", ["sf"])).toBe(false);
    expect(locationMatchesFilter("Sfântu Gheorghe, Romania", "San Francisco")).toBe(false);
    // And a real boundary in the same shape still matches.
    expect(locationMatchesPatterns("Sf, Romania", ["sf"])).toBe(true);
  });

  it("the tightening does not lose New York City for a New York filter", () => {
    // The over-tightening guard: a word-boundary rule must keep a longer place name that STARTS with the pattern.
    expect(locationMatchesFilter("New York City, NY", "New York")).toBe(true);
    expect(locationMatchesFilter("New York, NY", "New York")).toBe(true);
    expect(locationMatchesFilter("San Francisco Bay Area", "San Francisco")).toBe(true);
  });

  it("known limit: a city name inside another city's name still matches", () => {
    // "Navi Mumbai" is a different city from Mumbai and this matcher cannot tell them apart; it needs a city field,
    // not a smarter regex. Asserted rather than hidden, for the same reason as the Oakland case below.
    expect(locationMatchesFilter("Navi Mumbai, MH", "Mumbai")).toBe(true);
  });

  it("the known limit is asserted, not hidden: a metro alias cannot tell two cities of one name apart", () => {
    // The registry has no state for a metro alias, so the "oakland" alias matches Oakland, Kentucky as well as
    // Oakland, California. Fixing that needs a state-aware alias list, not a smarter matcher - and a silent guess
    // would be the same wrong-city answer this predicate exists to remove.
    expect(locationMatchesFilter("Oakland, KY", "San Francisco")).toBe(true);
    expect(locationMatchesFilter("Oakland, CA", "San Francisco")).toBe(true);
  });
});

describe("the row predicate mirrors the pool clause arm for arm", () => {
  it("a remote filter keeps a remote job whose location names a city", () => {
    // The pool clause for "remote" is `remote.eq.true,location.ilike.%remote%`. A predicate that read only the text
    // dropped these, which turned "remote" into "the word remote appears in the location". The pinned PostgREST
    // fixture caught it on the row ending ...103 (a remote data role, location "Berlin, Germany", remote true).
    const berlinRemote = { location: "Berlin, Germany", remote: true };
    expect(locationAdmitsRow(berlinRemote, "remote")).toBe(true);
    expect(filterRowsByLocation([berlinRemote], "remote")).toHaveLength(1);
    // And the text arm still works, and an on-site Berlin row is still not a remote match.
    expect(locationAdmitsRow({ location: "Remote (Worldwide)", remote: true }, "remote")).toBe(true);
    expect(locationAdmitsRow({ location: "Berlin, Germany", remote: false }, "remote")).toBe(false);
  });
});

describe("one decider: the server helper and the client composition admit the same rows", () => {
  const rows = [
    { id: "sf", location: "San Francisco, CA, United States", tierProvenance: null },
    { id: "mansfield", location: "Mansfield, MA, United States", tierProvenance: null },
    { id: "relaxed", location: "Hyderabad, Telangana, India", tierProvenance: { tier: 2, relaxations: ["place"] as const } },
  ];

  it("drops Mansfield, keeps San Francisco, keeps a row the ladder relaxed on place", () => {
    expect(filterRowsByLocation(rows, "sf").map((r) => r.id)).toEqual(["sf", "relaxed"]);
  });

  it("the client's own composition (passesFilter around the same predicate) agrees row for row", () => {
    // page.tsx: passesFilter(job, "place", (j) => locationAdmitsRow(j, selectedLocation, resolvePlaceCountryCode(...))). If the two
    // sides ever drift, this is the test that says so.
    const clientAdmitted = rows
      .filter((row) => passesFilter(row as any, "place", (j: any) => locationAdmitsRow(j, "sf")))
      .map((r) => r.id);
    expect(clientAdmitted).toEqual(filterRowsByLocation(rows, "sf").map((r) => r.id));
  });

  it("an empty or 'all' filter admits everything, so a relaxed rung that clears place is untouched", () => {
    expect(filterRowsByLocation(rows, "")).toHaveLength(3);
    expect(filterRowsByLocation(rows, "all")).toHaveLength(3);
  });
});

describe("every path that serves a row for a location filter calls the one decider", () => {
  // A source assertion, deliberately: the call sites are the fix. Each of these used to be a substring, or to be
  // absent altogether, and the unit tests above would still pass while the reader was served Mansfield - the
  // predicate has to be reached from the route, not only exist. Reverting any of these lines turns this red.
  const source = (path: string) => readFileSync(path, "utf8");

  it("the browser pool decides place with the shared predicate, not a bare substring", () => {
    const page = source("src/app/jobs/page.tsx");
    expect(page).toContain('passesFilter(job, "place", (j) => locationAdmitsRow(j, selectedLocation, resolvePlaceCountryCode(selectedCountryCode)))');
  });

  it("the recommended route runs the pool, the continuation reads and the tail through it", () => {
    const route = source("src/app/api/jobs/recommended/route.ts");
    expect(route).toContain("filterRowsByLocation");
    // The authority sits beside the skill exclusion, so every read that can put a row on the page passes it.
    expect(route).toMatch(/applyLocationRows\(applySkillExclusion\(rawPoolRows\)\)/);
    // The continuation rows reach the authority through admitRows(), the same decider applied to the same rows;
    // the relaxation work moved the call shape, not the rule. Proven both ways: removing applyLocationRows from
    // admitRows turns this red.
    // Same rule, new shape: the admission chain is now three named steps so each one's drop count can be logged
    // (24 Dec 2026). The order is the assertion - skill exclusion, then the location authority, then eligibility -
    // and it is still proven both ways: removing applyLocationRows from the chain turns this red.
    expect(route).toMatch(/const afterSkills = applySkillExclusion\(candidates\)/);
    expect(route).toMatch(/const afterLocation = applyLocationRows\(afterSkills, placeAlreadyRelaxed\)/);
  });

  it("the search route decides the scan and the page with it", () => {
    const route = source("src/app/api/jobs/search/route.ts");
    expect(route).toContain("locationAdmitsRow(item, filterBar.location, resolvePlaceCountryCode(countryCodeParam))");
    expect(route).toContain("filterRowsByLocation(rows, filterBar.location, resolvePlaceCountryCode(countryCodeParam))");
  });

  it("the service path decides its pool rows with it", () => {
    const service = source("src/lib/jobs/service.ts");
    expect(service).toContain("filterRowsByLocation(data || [], location, resolvePlaceCountryCode(countryCode))");
  });
});
