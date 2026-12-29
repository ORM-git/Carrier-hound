import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  KNOWN_FILTER_PARAMS,
  RECOMMENDED_FILTER_PARAMS,
  RECOMMENDED_ONLY_FILTER_PARAMS,
  RETIRED_FILTER_PARAMS,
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

  it("never refuses the address-bar spellings the page writes itself", () => {
    // The phone filter sheet writes /jobs?remote=true&workModel=remote, and the sort and experience controls write
    // `sort` and `years`. The API ignores these by design; a guard that refused them would 400 a live page the moment
    // it forwarded its own URL.
    const params = new URLSearchParams("remote=true&workModel=remote&sort=newest&years=3-5&tab=recommended");
    expect(unknownFilterParam(params, SEARCH_FILTER_PARAMS)).toBeNull();
  });

  it("never refuses analytics or framework parameters", () => {
    const params = new URLSearchParams("utm_source=x&utm_campaign=y&fbclid=z&_rsc=abc&q=x");
    expect(unknownFilterParam(params, SEARCH_FILTER_PARAMS)).toBeNull();
  });
});

describe("an analytics identifier is not a filter, and never a refusal", () => {
  // Every name added 29 Dec 2026 to NON_FILTER_EXACT, one cell each so a regression names the name rather than the
  // list. Both routes are covered by asking both parameter lists: the routes call this one function, each with its own.
  const ANALYTICS = [
    "mc_cid",
    "mc_eid",
    "mkt_tok",
    "igshid",
    "igsh",
    "twclid",
    "ttclid",
    "gbraid",
    "wbraid",
    "yclid",
    "s_kwcid",
    "_ga",
    "_gl",
    "irclickid",
    "epik",
    "oly_enc_id",
    "wickedid",
  ];

  it.each(ANALYTICS)("lets %s through on both routes, ignored", (name) => {
    expect(unknownFilterParam(new URLSearchParams(`${name}=tracker`), SEARCH_FILTER_PARAMS)).toBeNull();
    expect(unknownFilterParam(new URLSearchParams(`${name}=tracker`), RECOMMENDED_FILTER_PARAMS)).toBeNull();
  });

  it("still refuses a name that is not analytics, on both routes", () => {
    // The control for the cells above: without it this describe would pass for a guard that refuses nothing.
    expect(unknownFilterParam(new URLSearchParams("locaton=1"), SEARCH_FILTER_PARAMS)).toBe("locaton");
    expect(unknownFilterParam(new URLSearchParams("locaton=1"), RECOMMENDED_FILTER_PARAMS)).toBe("locaton");
    // And that refusal is a 400 rather than an ignored name: both routes branch on this function's return value.
    for (const file of ["src/app/api/jobs/recommended/route.ts", "src/app/api/jobs/search/route.ts"]) {
      const route = readFileSync(join(process.cwd(), file), "utf8");
      expect(route).toContain("unknownFilterParam(searchParams");
      expect(route).toContain('code: "UNKNOWN_FILTER_PARAM"');
    }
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

describe("a name the routes stopped honouring is ignored, not refused", () => {
  it("lets a retired name through, so an old bookmark answers a page", () => {
    // scoreDebug is the only name either route has stopped reading (audit 29 Dec 2026, see RETIRED_FILTER_PARAMS).
    // It is ignored by the feed and still honoured by the debug gate, so a 400 here would break an operator's own
    // link for a parameter that costs nothing to ignore.
    expect(RETIRED_FILTER_PARAMS.map((r) => r.name)).toContain("scoreDebug");
    expect(unknownFilterParam(new URLSearchParams("scoreDebug=1"), SEARCH_FILTER_PARAMS)).toBeNull();
    expect(unknownFilterParam(new URLSearchParams("scoreDebug=1"))).toBeNull();
    // And the route really does not read it: the read lives in the gate, so the feed ignores the name rather than
    // honouring it behind this list's back.
    const route = readFileSync(join(process.cwd(), "src/app/api/jobs/recommended/route.ts"), "utf8");
    expect(route).not.toContain('searchParams.get("scoreDebug")');
  });
});

describe("the /jobs address bar cannot write a name the guard would refuse", () => {
  it("every parameter the page writes into its own URL is allowed", () => {
    // The second surface. The builder test above reads what the request builders send to a route; this reads what the
    // page writes into the reader's address bar, which a forwarding caller would hand to a route unchanged. A name
    // added to the writer without a home in one of the lists fails here instead of 400ing a shared link.
    const page = readFileSync(join(process.cwd(), "src/app/jobs/page.tsx"), "utf8");
    const written = new Set<string>();
    for (const m of page.matchAll(/syncParam\("([A-Za-z_]+)"/g)) written.add(m[1]);
    expect(written.size).toBeGreaterThan(10);
    const refused = [...written].filter(
      (name) => unknownFilterParam(new URLSearchParams(`${name}=x`), RECOMMENDED_FILTER_PARAMS) !== null
        && unknownFilterParam(new URLSearchParams(`${name}=x`), SEARCH_FILTER_PARAMS) !== null,
    );
    expect(refused).toEqual([]);
  });
});
