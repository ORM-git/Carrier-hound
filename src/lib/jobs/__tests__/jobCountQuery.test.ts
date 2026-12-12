import { describe, expect, it } from "vitest";
import { applyGlobeCountFilters, parseCountParams, sanitizeCountValue } from "../jobCountQuery";

/** Records the filters in the order they are applied, so the drawer's query can be compared exactly. */
function recorder() {
  const calls: string[] = [];
  const builder = {
    or(filter: string) {
      calls.push(`or:${filter}`);
      return builder;
    },
    eq(column: string, value: unknown) {
      calls.push(`eq:${column}=${String(value)}`);
      return builder;
    },
    ilike(column: string, pattern: string) {
      calls.push(`ilike:${column}=${pattern}`);
      return builder;
    },
  };
  return { builder, calls };
}

describe("globe count filters", () => {
  it("applies the base predicate before anything else", () => {
    const { builder, calls } = recorder();
    applyGlobeCountFilters(builder, { city: "London" });
    expect(calls[0]).toBe("or:source_type.is.null,source_type.neq.jobspy");
    expect(calls[1]).toBe("eq:status=active");
  });

  it("matches the drawer for a city", () => {
    const { builder, calls } = recorder();
    applyGlobeCountFilters(builder, { city: "London" });
    expect(calls).toEqual([
      "or:source_type.is.null,source_type.neq.jobspy",
      "eq:status=active",
      "ilike:location=%London%",
    ]);
  });

  it("matches the drawer for the worldwide-remote drawer", () => {
    const { builder, calls } = recorder();
    applyGlobeCountFilters(builder, { worldwide: true });
    expect(calls[2]).toBe("or:remote_scope.eq.worldwide,location.ilike.%remote%");
  });

  it("applies country, category, remote, internship and verified in the drawer's order", () => {
    const { builder, calls } = recorder();
    applyGlobeCountFilters(builder, {
      city: "London",
      country: "GB",
      category: "ai",
      remote: true,
      internship: true,
      verified: true,
    });
    expect(calls.slice(2)).toEqual([
      "ilike:location=%London%",
      "eq:country_code=GB",
      "or:category.ilike.%ai%,title.ilike.%ai%",
      "or:remote_scope.eq.worldwide,remote_scope.eq.remote,location.ilike.%remote%",
      "or:job_type.eq.internship,title.ilike.%internship%,title.ilike.%internships%,title.ilike.% intern %,title.ilike.intern %,title.ilike.% intern,title.ilike.%-intern%,title.ilike.%(intern)%,title.ilike.%co-op%,title.ilike.%coop%",
      "eq:verified=true",
    ]);
  });

  it("sanitises a category so a filter value cannot add a PostgREST branch", () => {
    const { builder, calls } = recorder();
    applyGlobeCountFilters(builder, { city: "London", category: "ai),category.neq.engineering" });
    const clause = calls.find((c) => c.startsWith("or:category.ilike.")) as string;
    // One comma means one ilike branch: a comma or a paren in the value would have added a second branch.
    expect(clause.slice(3).split(",")).toHaveLength(2);
    expect(clause).not.toContain(")");
  });
});

describe("parseCountParams", () => {
  it("refuses a request with no scope rather than counting the world", () => {
    expect(parseCountParams(new URLSearchParams(""))).toBeNull();
  });

  it("reads the worldwide flag", () => {
    expect(parseCountParams(new URLSearchParams("worldwide=1"))).toEqual({ worldwide: true });
  });

  it("uppercases a two-letter country and drops anything else", () => {
    expect(parseCountParams(new URLSearchParams("city=London&country=gb"))?.country).toBe("GB");
    expect(parseCountParams(new URLSearchParams("city=London&country=United Kingdom"))?.country).toBeUndefined();
  });

  it("drops the all sentinel and treats flags as strict 1", () => {
    const p = parseCountParams(new URLSearchParams("city=London&category=all&remote=true&verified=0"));
    expect(p).toEqual({ city: "London" });
  });
});

describe("sanitizeCountValue", () => {
  it("removes the characters PostgREST filter syntax uses", () => {
    expect(sanitizeCountValue("new york")).toBe("new york");
    expect(sanitizeCountValue("a,b(c)%_*")).toBe("a b c");
  });
});
