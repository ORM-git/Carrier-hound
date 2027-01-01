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
import { feedPoolCacheName, isNonShapingPoolParam, poolParamsSignature } from "../poolCacheKey";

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

describe("the reader's plan shapes the pool cache name (30 Dec 2026)", () => {
  const base = {
    targetTable: "jobs",
    poolRowCount: 600,
    paramsSignature: "search=data%20engineer",
    answersHash: "abc123",
    countryEqualityFlag: "",
    tierContinuationOn: false,
    isEligibilityActive: true,
    needsSkillsForExclusion: false,
  };

  // The defect this pins: the free-text search branch inside buildPoolQuery reads isPro - Pro matches
  // title + company (+ description), Free matches title only - so the two plans build DIFFERENT pool SQL.
  // A name without the plan served the second reader the first reader's pool: a Free reader got company and
  // description matches (the unmasking the paid-only rule exists to prevent), and a Pro reader silently lost them.
  it("the same search with Pro and Free produces two different names", () => {
    expect(feedPoolCacheName({ ...base, isPro: true })).not.toBe(feedPoolCacheName({ ...base, isPro: false }));
  });

  it("the plan is a whole part of the name, not a prefix of another part", () => {
    const pro = feedPoolCacheName({ ...base, isPro: true });
    const free = feedPoolCacheName({ ...base, isPro: false });
    expect(pro.split(":").includes("pro")).toBe(true);
    expect(free.split(":").includes("free")).toBe(true);
  });

  it("everything else unchanged still yields the same name", () => {
    expect(feedPoolCacheName({ ...base, isPro: true })).toBe(feedPoolCacheName({ ...base, isPro: true }));
  });

  // A signed-out request and a signed-in Free reader with nothing saved send the same params and the same empty answers,
  // and since 1 Jan 2027 only the first is read under a default country. One name would serve either one the other's pool.
  it("the signed-out default country is its own name, and every other name is what it was", () => {
    const free = { ...base, isPro: false };
    expect(feedPoolCacheName({ ...free, guestCountry: "IN" })).not.toBe(feedPoolCacheName(free));
    expect(feedPoolCacheName({ ...free, guestCountry: "" })).toBe(feedPoolCacheName(free));
  });
});
