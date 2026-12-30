// The gate, the batching and the order restore for the guest city read on `job_pool` (30 Dec 2026). The two reads
// themselves live in the route, because they need today's select, `status`, `is_active` and source rules; these cells pin
// the parts a wrong wiring would break silently: a shape the pool cannot answer, a page in the wrong order, a page that
// shrank because a batch came back short.
import { describe, expect, it } from "vitest";
import {
  JOB_POOL_CITY_ID_SELECT,
  POOL_ID_FETCH_CHUNK,
  POOL_ID_FETCH_MARGIN,
  POOL_ID_FETCH_SIZE,
  canServeCityReadOnPool,
  chunkIds,
  fillJobFunctionFallback,
  poolCityParamsAllowed,
  restoreServedOrder,
} from "@/lib/jobs/jobPoolCityRead";

const base = { hasServiceKey: true, isGuest: true, hasSignedInReader: false, isDbPaging: false, location: "Bengaluru", hasSearchTerm: false, activeFilters: ["location"] };

describe("the guest city read may only be served from the pool when the pool can answer it", () => {
  it("admits the measured shape: a guest, a city, no term, no filter the copy cannot answer", () => {
    expect(canServeCityReadOnPool(base)).toBe(true);
    // A country is answerable: with a city and a country together today's read already skips the eligibility prefilter,
    // and explicitCountryConstraint spells its clause over country_code, remote and location, all on the copy.
    expect(canServeCityReadOnPool({ ...base, activeFilters: ["location", "countryCode"] })).toBe(true);
    expect(canServeCityReadOnPool({ ...base, activeFilters: ["location", "country_code"] })).toBe(true);
  });

  it("refuses every shape the pool would answer wrongly, each for its own reason", () => {
    expect(canServeCityReadOnPool({ ...base, hasServiceKey: false })).toBe(false);
    expect(canServeCityReadOnPool({ ...base, isGuest: false })).toBe(false);
    expect(canServeCityReadOnPool({ ...base, location: "" })).toBe(false);
    expect(canServeCityReadOnPool({ ...base, location: "  " })).toBe(false);
    expect(canServeCityReadOnPool({ ...base, hasSearchTerm: true })).toBe(false);
    for (const name of ["jobType", "category", "company", "yearsBands", "workModel", "sourceType", "sort"]) {
      expect(canServeCityReadOnPool({ ...base, activeFilters: ["location", name] }), `${name} was admitted`).toBe(false);
    }
    // sort=newest pages in the database, and this branch is the ranked walk; a signed-in reader carries saved roles,
    // countries and excluded companies that the copy has no columns for.
    expect(canServeCityReadOnPool({ ...base, isDbPaging: true })).toBe(false);
    expect(canServeCityReadOnPool({ ...base, hasSignedInReader: true })).toBe(false);
  });

  it("sends every place that is not a city to today's read, because those widen the read instead of narrowing it", () => {
    for (const place of ["remote", "Remote", "REMOTE", "work from anywhere", "Work From Anywhere", "anywhere", "worldwide", "all", "any"]) {
      expect(canServeCityReadOnPool({ ...base, location: place }), `${place} was admitted`).toBe(false);
    }
    // And the cities that only look like them are still cities.
    for (const city of ["Remote, OR", "Bengaluru", "Anywhere City", "Allahabad"]) {
      expect(canServeCityReadOnPool({ ...base, location: city }), `${city} was refused`).toBe(true);
    }
  });
});

describe("the request's parameters are an allowlist, not a denylist", () => {
  it("admits a plain city read and refuses any parameter it cannot answer", () => {
    expect(poolCityParamsAllowed([["location", "Bengaluru"], ["country_code", "IN"], ["page", "1"]], "match")).toBe(true);
    // No country at all is refused: today's read would take one from the location text and this read cannot.
    expect(poolCityParamsAllowed([["location", "Bengaluru"], ["page", "1"]], "match")).toBe(false);
    // countryCode alone is refused for the same reason - the route's strict filter reads the snake spelling only.
    expect(poolCityParamsAllowed([["location", "Bengaluru"], ["countryCode", "IN"]], "match")).toBe(false);
    expect(poolCityParamsAllowed([["location", "Bengaluru"], ["country_code", "IN"], ["pageSize", "25"]], "relevance")).toBe(true);
    // The page sends both spellings, and they agree.
    expect(poolCityParamsAllowed([["location", "Bengaluru"], ["countryCode", "IN"], ["country_code", "IN"]], "match")).toBe(true);
    // They disagree: refused, rather than answered with one of them.
    expect(poolCityParamsAllowed([["location", "Bengaluru"], ["countryCode", "IN"], ["country_code", "US"]], "match")).toBe(false);
    // sourceType is the one that let a wrong read in: today gives 1 job for sourceType=aggregator, the pool gave all 5.
    expect(poolCityParamsAllowed([["location", "Bengaluru"], ["country_code", "IN"], ["sourceType", "aggregator"]], null)).toBe(false);
    for (const name of ["cursor", "company", "yearsBands", "workModel", "excludedSkills", "category", "datePosted"]) {
      expect(poolCityParamsAllowed([["location", "Bengaluru"], ["country_code", "IN"], [name, "x"]], null), `${name} was admitted`).toBe(false);
    }
  });

  it("refuses sort=newest, because it pages in the database and this branch is the ranked walk", () => {
    expect(poolCityParamsAllowed([["location", "Bengaluru"], ["country_code", "IN"], ["sort", "newest"]], "newest")).toBe(false);
    expect(poolCityParamsAllowed([["location", "Bengaluru"], ["country_code", "IN"], ["sort", "NEWEST"]], "NEWEST")).toBe(false);
    expect(poolCityParamsAllowed([["location", "Bengaluru"], ["country_code", "IN"], ["sort", ""]], "")).toBe(true);
    // `match` is what the page actually sends, and it is the ranked walk this branch serves.
    expect(poolCityParamsAllowed([["location", "Bengaluru"], ["country_code", "IN"], ["sort", "match"]], "match")).toBe(true);
  });
});

describe("step 2's ids travel in requests small enough for one URL", () => {
  it("splits 600 ids into 100-id requests and keeps every id exactly once, in order", () => {
    const ids = Array.from({ length: 600 }, (_, i) => `id-${i}`);
    const chunks = chunkIds(ids);
    expect(chunks.length).toBe(6);
    expect(chunks.every((c) => c.length === POOL_ID_FETCH_CHUNK)).toBe(true);
    expect(chunks.flat()).toEqual(ids);
  });

  it("handles the empty page and the remainder without inventing an empty request", () => {
    expect(chunkIds([])).toEqual([]);
    expect(chunkIds(Array.from({ length: 250 }, (_, i) => `id-${i}`)).map((c) => c.length)).toEqual([100, 100, 50]);
  });
});

describe("the page comes back in step 1's order, and short only where step 2 dropped a row", () => {
  it("restores the id read's order even though IN (...) has none of its own", () => {
    const ids = ["a", "b", "c"];
    const rows = [{ id: "c" }, { id: "a" }, { id: "b" }];
    expect(restoreServedOrder(ids, rows).map((r) => r.id)).toEqual(["a", "b", "c"]);
  });

  it("drops a row step 2 refused instead of promoting a later id into its place", () => {
    const ids = ["a", "b", "c", "d"];
    const rows = [{ id: "d" }, { id: "b" }, { id: "a" }];
    // `c` was dropped by the second read's own rules: the page is shorter, it is not filled from further down.
    expect(restoreServedOrder(ids, rows).map((r) => r.id)).toEqual(["a", "b", "d"]);
  });

  it("keeps the page the walk asked for, never the margin", () => {
    const ids = Array.from({ length: 600 }, (_, i) => `id-${i}`);
    const rows = ids.map((id) => ({ id }));
    expect(restoreServedOrder(ids, rows).length).toBe(POOL_ID_FETCH_SIZE);
  });

  it("does not throw on an empty second read, so an empty city is an empty page and not a 500", () => {
    expect(restoreServedOrder(["a"], [])).toEqual([]);
  });
});

describe("the card's labels survive a copy that drifted", () => {
  it("takes the job-function columns from the row, and from the copy only where the row has none", () => {
    const row = { id: "a", job_function_category: null };
    const filled = fillJobFunctionFallback(row, { job_function_category: "engineering", job_function_section: "backend" });
    expect(filled.job_function_category).toBe("engineering");
    expect(filled.job_function_section).toBe("backend");
    const kept = fillJobFunctionFallback({ job_function_category: "sales", job_function_section: "sdr" }, { job_function_category: "engineering" });
    expect(kept.job_function_category).toBe("sales");
    expect(kept.job_function_section).toBe("sdr");
  });
});

describe("the id read asks for the sort key, the join key and the two label columns, and nothing else", () => {
  it("names job_id, posted_at and both job-function columns, and asks for no embed", () => {
    for (const col of ["job_id", "posted_at", "job_function_category", "job_function_section"]) {
      expect(JOB_POOL_CITY_ID_SELECT, `the id read is missing ${col}`).toContain(col);
    }
    expect(JOB_POOL_CITY_ID_SELECT).not.toContain("jobs!inner");
    expect(JOB_POOL_CITY_ID_SELECT).not.toMatch(/\bstatus\b/);
  });

  it("carries a margin, because the second read is allowed to return fewer rows than the first asked for", () => {
    expect(POOL_ID_FETCH_MARGIN).toBeGreaterThan(0);
    expect(POOL_ID_FETCH_SIZE).toBe(500);
  });
});
