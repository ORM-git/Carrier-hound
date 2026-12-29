import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  KNOWN_FILTER_PARAMS,
  RECOMMENDED_ONLY_FILTER_PARAMS,
  SEARCH_FILTER_PARAMS,
  unhonouredLevelValue,
  unknownFilterParam,
} from "@/lib/jobs/filterParamGuard";

describe("an unknown filter parameter is refused, not ignored", () => {
  it("catches the spelling the live feed accepted and ignored", () => {
    // Measured 29 Dec 2026: search?minSalary=2000000 answered the same 50 ids as no filter at all, because the
    // route reads salaryMin/salary_min and `minSalary` is the recommended feed's saved floor.
    expect(unknownFilterParam(new URLSearchParams("minSalary=2000000"), SEARCH_FILTER_PARAMS)).toBe("minSalary");
    // The same name is known to the recommended feed, which does read it.
    expect(unknownFilterParam(new URLSearchParams("minSalary=2000000"))).toBeNull();
  });

  it("lets every parameter the routes read through", () => {
    const params = new URLSearchParams(
      "q=x&page=1&pageSize=25&category=marketing&jobFunctionCategory=Marketing&remoteOnly=true" +
        "&country_code=IN&countryCode=IN&level=Senior&experience=3-5&datePosted=3d&salaryMin=2000000" +
        "&salaryMinCurrency=INR&workModel=remote&jobType=full-time&sortBy=match&cursor=abc&diag=1",
    );
    expect(unknownFilterParam(params, SEARCH_FILTER_PARAMS)).toBeNull();
  });

  it("never refuses analytics or framework parameters", () => {
    const params = new URLSearchParams("utm_source=x&utm_campaign=y&fbclid=z&_rsc=abc&q=x");
    expect(unknownFilterParam(params, SEARCH_FILTER_PARAMS)).toBeNull();
  });
});

describe("a level the route cannot name is refused, not silently dropped", () => {
  it("names the value it cannot honour", () => {
    // "mid" is a real alias (LEVEL_ALIASES), so it is honoured and must not be refused - the measured oddity for
    // level=mid was a weak title-based clause, not a dropped filter. These are the values that name no level at all.
    expect(unhonouredLevelValue("intermediate")).toBe("intermediate");
    expect(unhonouredLevelValue("seniority 3")).toBe("seniority 3");
  });

  it("accepts every value the control can send, and the no-filter values", () => {
    for (const value of ["Senior", "Mid Level", "mid", "Entry Level", "Junior", "Lead", "Executive", "Director"]) {
      expect(unhonouredLevelValue(value)).toBeNull();
    }
    expect(unhonouredLevelValue("all")).toBeNull();
    expect(unhonouredLevelValue("any")).toBeNull();
    expect(unhonouredLevelValue("")).toBeNull();
    expect(unhonouredLevelValue(null)).toBeNull();
  });
});

describe("the client cannot send a parameter the routes would refuse", () => {
  // The guard is only safe if its list matches what the request builders send. This reads the builders' own
  // `set("name"` calls and the shared helpers' parameter constants, so a new client parameter fails here instead of
  // 400ing a live page.
  const sources = [
    join(process.cwd(), "src/lib/jobs/service.ts"),
    join(process.cwd(), "src/lib/preferences/feedConstraints.ts"),
    join(process.cwd(), "src/lib/preferences/advancedFilters.ts"),
  ];
  const emitted = new Set<string>();
  for (const file of sources) {
    const text = readFileSync(file, "utf8");
    for (const m of text.matchAll(/\.(?:set|append)\((?:"([A-Za-z_]+)"|([A-Z_]+))/g)) {
      if (m[1]) emitted.add(m[1]);
    }
  }
  const declared = new Set<string>(KNOWN_FILTER_PARAMS);
  const constants: Record<string, string[]> = {
    PARAM: ["excludeTitle", "includeCompany", "excludeCompany"],
    YEARS_PARAM: ["yearsMin", "yearsMax"],
    EXCLUDED_SKILLS_PARAM: ["excludedSkills"],
    INDUSTRY_INCLUDE_PARAM: ["industriesInclude"],
    INDUSTRY_EXCLUDE_PARAM: ["industriesExclude"],
    COMPANY_TYPE_INCLUDE_PARAM: ["companyTypesInclude"],
    COMPANY_TYPE_EXCLUDE_PARAM: ["companyTypesExclude"],
  };
  for (const names of Object.values(constants)) for (const name of names) declared.add(name);

  it("every emitted parameter is known", () => {
    const refused = [...emitted].filter(
      (name) =>
        !declared.has(name) &&
        !["page", "pageSize", "cursor", "limit", "sort", "sortBy", "date", "diag", "id", "ids", "q", "search", "tab"].includes(name),
    );
    expect(refused).toEqual([]);
  });

  it("search and the feed differ only by the feed's saved-preference spellings", () => {
    expect(SEARCH_FILTER_PARAMS).toEqual(
      KNOWN_FILTER_PARAMS.filter((name) => !RECOMMENDED_ONLY_FILTER_PARAMS.includes(name)),
    );
  });
});
