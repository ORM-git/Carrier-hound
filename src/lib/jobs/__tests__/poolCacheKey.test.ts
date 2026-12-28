/**
 * The pool cache name must ignore cache-busters by SHAPE, not by one hard-coded name (26 Dec 2026).
 *
 * The defect this pins: the filter named `cb` alone, and the probes in this repo bust a cache with `_cb`, so every
 * cache-busted read rebuilt the pool. Measured on the live endpoint, one vantage, interleaved in the same run:
 * plain p50 0.598s, `&cb=<unique>` 0.602s, `&_cb=<unique>` 1.209s. The "slow population" in 1,240 guest requests was
 * the cache miss the instrument had asked for.
 *
 * The other half of the pin matters just as much: a real filter MUST still change the name. A rule broad enough to
 * swallow `category` or `country` would serve one reader another reader's pool.
 */
import { describe, expect, it } from "vitest";
import { isNonShapingPoolParam, poolParamsSignature } from "../poolCacheKey";

const sig = (pairs: Array<[string, string]>) => poolParamsSignature(pairs);

describe("cache-busters do not shape the pool cache name", () => {
  it("`_cb` and `cb` produce the same name as no buster at all", () => {
    const plain = sig([["page", "1"], ["pageSize", "25"]]);
    expect(sig([["page", "1"], ["pageSize", "25"], ["_cb", "1798249107012808597"]])).toBe(plain);
    expect(sig([["page", "1"], ["pageSize", "25"], ["cb", "1798249107012808597"]])).toBe(plain);
  });

  it("the other buster shapes do too, including a bare underscore prefix", () => {
    const plain = sig([["pageSize", "25"]]);
    for (const name of ["_t", "_", "_cachebust", "cachebuster", "cache_buster", "cachebust", "nocache", "bust"]) {
      expect(sig([["pageSize", "25"], [name, "x"]]), name).toBe(plain);
    }
  });

  it("two different busters produce one name, which is the whole point", () => {
    expect(sig([["pageSize", "25"], ["_cb", "1"]])).toBe(sig([["pageSize", "25"], ["_cb", "2"]]));
  });
});

describe("a real filter still shapes the name", () => {
  it("a filter the route reads changes it, and two values of it differ", () => {
    const a = sig([["pageSize", "25"], ["category", "engineering"]]);
    const b = sig([["pageSize", "25"], ["category", "marketing"]]);
    expect(a).not.toBe(sig([["pageSize", "25"]]));
    expect(a).not.toBe(b);
  });

  it("every filter name the route reads is kept", () => {
    // The guard against an over-broad rule: these are the pool-shaping parameters, and none may be dropped.
    const shaping = ["category", "country_code", "countryCode", "location", "jobType", "level", "experience", "workModel",
      "datePosted", "salaryMin", "salaryMinCurrency", "sourceType", "company", "q", "search", "remoteOnly", "eligibility",
      "yearsBands", "jobFunctionCategory", "jobFunctionSection", "jobFunctionPill", "excludedSkills", "industriesInclude"];
    for (const name of shaping) {
      expect(isNonShapingPoolParam(name), name).toBe(false);
      expect(sig([[name, "x"]]), name).not.toBe("");
    }
  });

  it("paging and the cursor do not shape it (they select a page, not a pool)", () => {
    const plain = sig([["category", "engineering"]]);
    expect(sig([["category", "engineering"], ["page", "3"]])).toBe(plain);
    expect(sig([["category", "engineering"], ["pageSize", "50"]])).toBe(plain);
    expect(sig([["category", "engineering"], ["cursor", "abc"]])).toBe(plain);
  });

  it("order of parameters does not matter, so two spellings of one request share an entry", () => {
    // The literal is the assertion: comparing two sig() calls to each other asserts equality, not the name, and a
    // function that returned a constant passed that comparison (28 Dec).
    expect(sig([["category", "engineering"], ["country_code", "IN"]]), "one spelling").toBe("category=engineering&country_code=IN");
    expect(sig([["country_code", "IN"], ["category", "engineering"]]), "the other spelling").toBe("category=engineering&country_code=IN");
  });
});
