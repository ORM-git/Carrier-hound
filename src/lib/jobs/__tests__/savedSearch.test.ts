// Saved searches (13 Dec): the stored document must be a faithful copy of the filter set, and a record that
// carries a filter this build cannot read must be reported, never quietly dropped. Both are asserted here
// against the pure module, and again through the real /jobs page in savedSearchPage.test.tsx.
import { describe, expect, it } from "vitest";
import {
  KNOWN_FILTER_KEYS,
  SAVED_SEARCH_NAME_MAX,
  SAVED_SEARCH_VERSION,
  hasAnySavedSearchFilter,
  isSameSavedSearchState,
  normalizeSavedSearchState,
  readSavedSearch,
  recordFromState,
  sanitizeSavedSearchName,
  savedSearchForCurrency,
  savedSearchNameTaken,
  unsupportedFilterLabel,
  type SavedSearchState,
} from "@/lib/jobs/savedSearch";

/** Every filter field at a value that is not its neutral default, so a dropped field is visible. */
const FULL: SavedSearchState = {
  search: "staff product manager",
  salaryCurrency: "INR",
  filters: {
    countryCode: "IN",
    location: "Bengaluru",
    category: "product",
    level: "senior,director",
    jobType: "full-time,contract",
    workModel: "remote",
    datePosted: "7d",
    experience: "mid",
    salaryMin: "2500000",
    sourceType: "direct",
    company: "fixturecorp",
    excludedTitles: ["intern", "sales"],
    includedCompanies: ["Acme"],
    excludedCompanies: ["Badcorp"],
    requiredYears: { mode: "range", min: 4, max: 8 },
    hidden: true,
    sort: "newest",
  },
};

/** The row a jsonb column hands back: the same document after a JSON round trip. */
const throughJson = (value: unknown) => JSON.parse(JSON.stringify(value));

describe("a saved filter set round-trips exactly", () => {
  it("every field of the filter set survives save and re-apply", () => {
    const parsed = readSavedSearch(throughJson(recordFromState(FULL)));

    expect(parsed.unsupportedKeys).toEqual([]);
    expect(parsed.state.search).toBe(FULL.search);
    expect(parsed.state.salaryCurrency).toBe("INR");
    // Field by field, so a failure names the field that was lost rather than only "objects differ".
    expect(parsed.state.filters.countryCode).toBe("IN");
    expect(parsed.state.filters.location).toBe("Bengaluru");
    expect(parsed.state.filters.category).toBe("product");
    expect(parsed.state.filters.level).toBe("senior,director");
    expect(parsed.state.filters.jobType).toBe("full-time,contract");
    expect(parsed.state.filters.workModel).toBe("remote");
    expect(parsed.state.filters.datePosted).toBe("7d");
    expect(parsed.state.filters.experience).toBe("mid");
    expect(parsed.state.filters.salaryMin).toBe("2500000");
    expect(parsed.state.filters.sourceType).toBe("direct");
    expect(parsed.state.filters.company).toBe("fixturecorp");
    expect(parsed.state.filters.excludedTitles).toEqual(["intern", "sales"]);
    expect(parsed.state.filters.includedCompanies).toEqual(["Acme"]);
    expect(parsed.state.filters.excludedCompanies).toEqual(["Badcorp"]);
    expect(parsed.state.filters.requiredYears).toEqual({ mode: "range", min: 4, max: 8 });
    expect(parsed.state.filters.hidden).toBe(true);
    expect(parsed.state.filters.sort).toBe("newest");
    // Deliberately NOT `expect(parsed.state).toEqual(normalizeSavedSearchState(FULL))`: both sides run
    // through the same normaliser, so that assertion passes even when a field is missing from the document
    // (both sides then default it). The field-by-field block above is the guard; do not replace it with a
    // whole-object comparison. The second test below covers the other half: the stored key set itself.
  });

  it("writes every known key, so an absent filter is stored as its neutral value rather than vanishing", () => {
    const record = recordFromState({ search: "", salaryCurrency: null, filters: {} });
    expect(Object.keys(record.filters).sort()).toEqual([...KNOWN_FILTER_KEYS].sort());
    expect(record.version).toBe(SAVED_SEARCH_VERSION);
    expect(readSavedSearch(record).state.filters.requiredYears).toEqual({ mode: "inherit" });
  });

  it("a salary box that hands a number through is stored as the same amount", () => {
    const record = recordFromState({ search: "", salaryCurrency: "USD", filters: { salaryMin: 120000 } as never });
    expect(record.filters.salaryMin).toBe("120000");
    expect(readSavedSearch(record).state.filters.salaryMin).toBe("120000");
  });

  it("two states are the same search only when every filter and the keyword match", () => {
    const base = normalizeSavedSearchState(FULL);
    expect(isSameSavedSearchState(base, normalizeSavedSearchState(FULL))).toBe(true);
    expect(isSameSavedSearchState(base, { ...base, search: "staff product manager " })).toBe(false);

    const mutations: Array<[string, Partial<SavedSearchState["filters"]>]> = [
      ["countryCode", { countryCode: "US" }],
      ["location", { location: "Pune" }],
      ["category", { category: "engineering" }],
      ["level", { level: "mid" }],
      ["jobType", { jobType: "full-time" }],
      ["workModel", { workModel: "hybrid" }],
      ["datePosted", { datePosted: "24h" }],
      ["experience", { experience: "senior" }],
      ["salaryMin", { salaryMin: "3000000" }],
      ["sourceType", { sourceType: "aggregator" }],
      ["company", { company: "othercorp" }],
      ["excludedTitles", { excludedTitles: ["intern"] }],
      ["includedCompanies", { includedCompanies: [] }],
      ["excludedCompanies", { excludedCompanies: [] }],
      ["requiredYears", { requiredYears: { mode: "any" } }],
      ["hidden", { hidden: false }],
      ["sort", { sort: "match" }],
    ];
    for (const [field, patch] of mutations) {
      const changed = normalizeSavedSearchState({ ...base, filters: { ...base.filters, ...patch } });
      expect(isSameSavedSearchState(base, changed), `changing ${field} must stop it matching the saved search`).toBe(false);
    }
  });
});

describe("a saved search carrying a filter this build cannot read is not silently dropped", () => {
  const stored = throughJson({
    ...recordFromState(FULL),
    filters: {
      ...recordFromState(FULL).filters,
      visaSponsorship: "required",
      seniorityBand: { min: 3, max: 5 },
    },
  });

  it("names the keys it could not read and still applies the ones it can", () => {
    const parsed = readSavedSearch(stored);
    expect(parsed.unsupportedKeys).toEqual(["visaSponsorship", "seniorityBand"]);
    expect(parsed.state.filters.category).toBe("product");
    expect(parsed.state.filters.excludedTitles).toEqual(["intern", "sales"]);
  });

  it("keeps those keys verbatim when the record is written again", () => {
    const parsed = readSavedSearch(stored);
    const resaved = recordFromState(parsed.state, parsed.unsupportedFilters);
    expect(resaved.filters.visaSponsorship).toBe("required");
    expect(resaved.filters.seniorityBand).toEqual({ min: 3, max: 5 });
    // A known key always wins over a stored duplicate of itself.
    expect(resaved.filters.category).toBe("product");
  });

  it("reports a known key whose stored value has the wrong type instead of reading it as its default", () => {
    const parsed = readSavedSearch({ version: 1, search: "", filters: { level: ["senior"], category: "product" } });
    expect(parsed.unsupportedKeys).toContain("level");
    expect(parsed.state.filters.level).toBe("");
    expect(parsed.unsupportedFilters.level).toEqual(["senior"]);
    expect(parsed.state.filters.category).toBe("product");
  });

  it("a document that is not an object reads as the neutral state and claims nothing", () => {
    expect(readSavedSearch(null).unsupportedKeys).toEqual([]);
    expect(readSavedSearch("nonsense").state.filters.requiredYears).toEqual({ mode: "inherit" });
    expect(readSavedSearch({ filters: { sort: "oldest" } }).unsupportedKeys).toEqual(["sort"]);
  });

  it("reports a document whose filters are not an object instead of reading it as no filters", () => {
    const parsed = readSavedSearch({ version: 1, search: "x", filters: "country=IN" });
    expect(parsed.unsupportedKeys).toEqual(["filters"]);
    expect(parsed.unsupportedFilters.filters).toBe("country=IN");
  });

  it("labels an unsupported key for the reader", () => {
    expect(unsupportedFilterLabel("visaSponsorship")).toBe("visa sponsorship");
    expect(unsupportedFilterLabel("min_salary")).toBe("min salary");
  });
});

describe("a salary floor saved under a different profile currency is left out, not re-read", () => {
  it("leaves the floor out when the currency changed, and says so", () => {
    const saved = savedSearchForCurrency(FULL, "USD"); // FULL's floor was typed in INR
    expect(saved.currencyLeftOut).toBe(true);
    expect(saved.state.filters.salaryMin).toBe("");
    // Everything else still applies.
    expect(saved.state.filters.category).toBe("product");
    expect(saved.state.filters.excludedTitles).toEqual(["intern", "sales"]);
  });

  it("keeps the floor when the currency is unchanged or unset on both sides", () => {
    expect(savedSearchForCurrency(FULL, "INR")).toEqual({
      state: normalizeSavedSearchState(FULL),
      currencyLeftOut: false,
    });
    expect(savedSearchForCurrency(FULL, "inr").currencyLeftOut).toBe(false);
    const noCurrency = { ...FULL, salaryCurrency: null };
    expect(savedSearchForCurrency(noCurrency, null).currencyLeftOut).toBe(false);
  });

  it("has nothing to leave out when there is no salary floor", () => {
    const noFloor = { ...FULL, filters: { ...FULL.filters, salaryMin: "" } };
    const result = savedSearchForCurrency(noFloor, "USD");
    expect(result.currencyLeftOut).toBe(false);
    expect(result.state.filters.salaryMin).toBe("");
  });
});

describe("a saved-search name is unique regardless of case and spacing", () => {
  const rows = [{ name: "Remote India" }];
  it("matches the table's (user_id, lower(btrim(name))) rule", () => {
    expect(savedSearchNameTaken(rows, "Remote India")).toBe(true);
    expect(savedSearchNameTaken(rows, "  remote   india ")).toBe(true);
    expect(savedSearchNameTaken(rows, "REMOTE INDIA")).toBe(true);
  });
  it("does not match a different name, and an empty name never matches", () => {
    expect(savedSearchNameTaken(rows, "Remote India 2")).toBe(false);
    expect(savedSearchNameTaken(rows, "   ")).toBe(false);
    expect(savedSearchNameTaken([], "Remote India")).toBe(false);
  });
});

describe("what counts as something worth saving", () => {
  it("a keyword or any real filter counts; sort order and the hidden toggle do not", () => {
    const neutral = normalizeSavedSearchState({ search: "", salaryCurrency: null, filters: {} });
    expect(hasAnySavedSearchFilter(neutral)).toBe(false);
    expect(hasAnySavedSearchFilter({ ...neutral, search: "designer" })).toBe(true);
    expect(hasAnySavedSearchFilter({ ...neutral, filters: { ...neutral.filters, sort: "newest", hidden: true } })).toBe(false);
    expect(hasAnySavedSearchFilter({ ...neutral, filters: { ...neutral.filters, countryCode: "IN" } })).toBe(true);
    expect(hasAnySavedSearchFilter({ ...neutral, filters: { ...neutral.filters, excludedTitles: ["intern"] } })).toBe(true);
    expect(hasAnySavedSearchFilter({ ...neutral, filters: { ...neutral.filters, requiredYears: { mode: "any" } } })).toBe(true);
  });

  it("a name is trimmed, collapsed and capped", () => {
    expect(sanitizeSavedSearchName("  Remote   India  ")).toBe("Remote India");
    expect(sanitizeSavedSearchName("x".repeat(SAVED_SEARCH_NAME_MAX + 10))).toHaveLength(SAVED_SEARCH_NAME_MAX);
    expect(sanitizeSavedSearchName(42)).toBe("");
    expect(sanitizeSavedSearchName("   ")).toBe("");
  });
});
