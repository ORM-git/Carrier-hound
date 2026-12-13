import { describe, expect, it } from "vitest";
import { LEGACY_SOURCE_TYPE_ALIASES, parseSourceTypeParam, SOURCE_TYPE_BUCKET, SOURCE_TYPE_VALUES, sourceTypesForBucket } from "@/lib/jobs/sourceTypeParam";

/**
 * The measured vocabulary. Every value `jobs.source_type` carried in active rows on 13 Dec 2026:
 *
 *   SELECT source_type, count(*) FROM jobs WHERE is_active GROUP BY 1 ORDER BY 2 DESC;
 *   ats 651,409 | arbeitnow 7,694 | direct 6,279 | workday 3,892 | greenhouse 3,610 | amazon 3,193
 *   ashby 2,138 | smartrecruiters 1,962 | feed 1,434 | jobspy 985 | lever 307 | microsoft 241
 *
 * Kept here rather than in production code so that adding a source is a deliberate edit to a test as well as to the
 * map: a new adapter that writes a new `source_type` fails this file instead of quietly joining the rows no chip
 * answers for. That was the defect - 17,967 active rows were unreachable from every chip.
 */
const MEASURED_SOURCE_TYPES = [
  "ats",
  "arbeitnow",
  "direct",
  "workday",
  "greenhouse",
  "amazon",
  "ashby",
  "smartrecruiters",
  "feed",
  "jobspy",
  "lever",
  "microsoft",
];

describe("SOURCE_TYPE_BUCKET: every stored source_type belongs to exactly one chip", () => {
  it("claims every value the database uses", () => {
    for (const sourceType of MEASURED_SOURCE_TYPES) {
      expect(SOURCE_TYPE_BUCKET[sourceType], `${sourceType} has no chip`).toBeTruthy();
    }
  });

  it("claims nothing twice: the three buckets partition the map", () => {
    const claimed = SOURCE_TYPE_VALUES.flatMap((bucket) => sourceTypesForBucket(bucket));
    expect(claimed.sort()).toEqual(Object.keys(SOURCE_TYPE_BUCKET).sort());
    expect(new Set(claimed).size).toBe(claimed.length);
  });

  it("puts each source where its own source_url says it belongs", () => {
    // Hosts sampled ten rows per bucket on 13 Dec 2026: boards.greenhouse.io, jobs.ashbyhq.com, apply.workable.com,
    // jobs.lever.co, jobs.smartrecruiters.com, *.myworkdayjobs.com, amazon.jobs, careers.microsoft.com are ATS boards;
    // careers.nebius.com, temporal.io, filevine.com are the company's own domain; arbeitnow/remoteOK/weworkremotely
    // are feeds.
    for (const sourceType of ["ats", "direct", "workday", "greenhouse", "amazon", "ashby", "smartrecruiters", "lever", "microsoft"]) {
      expect(SOURCE_TYPE_BUCKET[sourceType], sourceType).toBe("employer");
    }
    for (const sourceType of ["feed", "arbeitnow", "jobspy", "api", "aggregator"]) {
      expect(SOURCE_TYPE_BUCKET[sourceType], sourceType).toBe("aggregators");
    }
  });

  it("gives each chip a non-empty list, in a stable order for the query string", () => {
    for (const bucket of SOURCE_TYPE_VALUES) {
      const types = sourceTypesForBucket(bucket);
      expect(types.length, bucket).toBeGreaterThan(0);
      expect(types).toEqual([...types].sort());
    }
  });

  it("keeps the aggregator chip's jobspy rows in the map even though the surface hides them", () => {
    // VISIBLE_SOURCE_FILTER hides jobspy everywhere. Claiming it here keeps the vocabulary exhaustive, so the guard
    // above does not have to special-case a hidden source and the next hidden source does not become an orphan.
    expect(sourceTypesForBucket("aggregators")).toContain("jobspy");
  });
});

describe("the chips are two, and the old wire values still resolve", () => {
  it("offers Employer and Aggregators, and no Direct Portals", () => {
    expect([...SOURCE_TYPE_VALUES]).toEqual(["employer", "aggregators"]);
  });

  it("maps the three retired wire values onto the two chips", () => {
    // An old URL or a saved filter carries ats / direct / aggregator. Neither of the first two may 400, and neither may
    // silently mean something different from what it means now.
    expect(parseSourceTypeParam("ats")).toEqual({ kind: "ok", value: "employer" });
    expect(parseSourceTypeParam("direct")).toEqual({ kind: "ok", value: "employer" });
    expect(parseSourceTypeParam("aggregator")).toEqual({ kind: "ok", value: "aggregators" });
    expect(Object.keys(LEGACY_SOURCE_TYPE_ALIASES).sort()).toEqual(["aggregator", "ats", "direct"]);
  });

  it("still rejects a value that is neither a chip nor a retired one", () => {
    expect(parseSourceTypeParam("jobspy").kind).toBe("unknown");
    expect(parseSourceTypeParam("nonsense").kind).toBe("unknown");
  });
});
