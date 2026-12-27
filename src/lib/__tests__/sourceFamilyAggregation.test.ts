import { describe, expect, it } from "vitest";
import { aggregateRunsByFamily, familyOfKey, NON_SOURCE_KEY_NAMES } from "../observability/sourceFamilyAggregation";
import { evaluateSourceFreshness, isInFlightRun, type IngestRunSnapshot } from "../observability/sourceHealth";

const NOW = "2026-12-16T09:40:00.000Z";
const at = (hoursAgo: number) => new Date(Date.parse(NOW) - hoursAgo * 3600_000).toISOString();
const row = (status: string, hoursAgo: number, counts: Record<string, unknown>): IngestRunSnapshot => ({
  started_at: at(hoursAgo),
  finished_at: at(hoursAgo),
  status,
  per_source_counts: counts,
});
const policy = (families: string[]) => ({ expectedSources: families, sourceStaleAfterHours: 24 });

describe("which key belongs to which family", () => {
  const families = ["greenhouse", "greenhouse-board", "ashby", "arbeitnow", "workday"];

  it("maps both separators to one family, so a writer that changes spelling does not split a board", () => {
    expect(familyOfKey("ashby-openai", families)).toBe("ashby");
    expect(familyOfKey("ashby:openai", families)).toBe("ashby");
  });

  it("gives a dash-containing family its own boards rather than the shorter prefix", () => {
    expect(familyOfKey("greenhouse-figma", families)).toBe("greenhouse");
    expect(familyOfKey("greenhouse-board-acme", families)).toBe("greenhouse-board");
    expect(familyOfKey("greenhouse-board", families)).toBe("greenhouse-board");
  });

  it("matches a bare family key exactly", () => {
    expect(familyOfKey("arbeitnow", families)).toBe("arbeitnow");
    expect(familyOfKey("arbeitnow-x", families)).toBe("arbeitnow");
    expect(familyOfKey("amazon", families)).toBeNull();
  });

  it("excludes metadata by name, whatever its shape", () => {
    for (const name of NON_SOURCE_KEY_NAMES) {
      expect(familyOfKey(name, families)).toBeNull();
      expect(familyOfKey(name.toUpperCase(), families)).toBeNull();
    }
    // A family whose name merely looks like a metadata key is still a family if it is configured as one.
    expect(familyOfKey("coverage", ["coverage"])).toBeNull();
  });

  // 21 Dec: every run wrote `per_source_counts.summary`, so the drift check reported ["summary"] as an unknown
  // source family on every read. A warning that is always there is the same as no warning.
  it("never treats the run's own summary as a source family", () => {
    expect(familyOfKey("summary", ["summary"])).toBeNull();
    const { unknownKeys } = aggregateRunsByFamily(
      [row("success", 1, { "greenhouse-a": 1, summary: { failed: 0, warnings: 0, blocked: 27 } })],
      families
    );
    expect(unknownKeys).toEqual([]);
  });

  it("returns null for a key that names no configured family", () => {
    expect(familyOfKey("newvendor-acme", families)).toBeNull();
  });
});

describe("aggregating runs to families without changing what a row can prove", () => {
  const families = ["greenhouse", "greenhouse-board", "ashby", "arbeitnow"];

  it("sums a family's boards and keeps coverage out of the totals", () => {
    const { runs, boardKeysByFamily } = aggregateRunsByFamily(
      [row("success", 1, { "greenhouse-a": 3, "greenhouse:b": 4, coverage: { cycle_id: "c", shard_id: 0 } })],
      families
    );
    expect(runs[0].per_source_counts).toEqual({ greenhouse: 7, coverage: { cycle_id: "c", shard_id: 0 } });
    expect(boardKeysByFamily).toEqual({ greenhouse: 2 });
  });

  it("keeps a family absent from a row that had none of its keys", () => {
    const { runs } = aggregateRunsByFamily([row("success", 1, { "ashby-x": 1 })], families);
    expect(runs[0].per_source_counts).toEqual({ ashby: 1 });
  });

  it("reports unknown keys instead of guessing them into a family", () => {
    const { runs, unknownKeys } = aggregateRunsByFamily(
      [row("success", 1, { "greenhouse-a": 1, "newvendor-acme": 9, coverage: {} })],
      families
    );
    expect(unknownKeys).toEqual(["newvendor-acme"]);
    expect(runs[0].per_source_counts).toEqual({ greenhouse: 1, coverage: {} });
  });

  it("turns a hole in a family's counts into ambiguity, not into a smaller total", () => {
    const { runs } = aggregateRunsByFamily(
      [row("success", 1, { "greenhouse-a": 3, "greenhouse-b": null, "greenhouse-c": -1 })],
      families
    );
    expect(runs[0].per_source_counts).toEqual({ greenhouse: null });
  });

  it("leaves a row with only metadata unjudgeable for every family, as it was before", () => {
    const { runs } = aggregateRunsByFamily([row("success", 1, { coverage: { cycle_id: "c" } })], families);
    const f = evaluateSourceFreshness(runs, policy(families), NOW);
    expect(f.status).toBe("insufficient_evidence");
    expect(f.neverSeenSources).toEqual([]);
  });

  it("carries coverage through so an in-flight row is still recognised as in flight", () => {
    // The row is not evidence either way: dropping coverage in the rewrite would turn it into a blind completed row,
    // and the CLI's in-progress branch reads this flag to say so instead of judging freshness from nothing.
    const { runs } = aggregateRunsByFamily(
      [row("running", 0.5, { coverage: { cycle_id: "c", shard_id: 1, in_flight: true } })],
      families
    );
    expect(isInFlightRun(runs[0])).toBe(true);
  });
});

describe("what the aggregated verdict says about a family", () => {
  const families = ["greenhouse", "ashby", "arbeitnow"];

  it("a family whose boards all returned zero is fresh: alive, nothing new", () => {
    const { runs } = aggregateRunsByFamily([row("success", 2, { "greenhouse-a": 0, "greenhouse-b": 0 })], families);
    const f = evaluateSourceFreshness(runs, policy(families), NOW);
    expect(f.staleSources).toEqual([]);
    expect(f.neverSeenSources).toEqual(["ashby", "arbeitnow"]);
    expect(f.status).toBe("degraded");
  });

  it("a family absent from every row is never seen, which is not the same as zero", () => {
    const only = aggregateRunsByFamily([row("success", 2, { "greenhouse-a": 5 })], families);
    const onlyFreshness = evaluateSourceFreshness(only.runs, policy(["greenhouse"]), NOW);
    expect(onlyFreshness.status).toBe("healthy");
    expect(onlyFreshness.neverSeenSources).toEqual([]);

    const missing = evaluateSourceFreshness(only.runs, policy(["ashby"]), NOW);
    expect(missing.neverSeenSources).toEqual(["ashby"]);
    expect(missing.status).toBe("degraded");
  });

  it("a family whose only evidence is an old success is stale", () => {
    const { runs } = aggregateRunsByFamily([row("success", 60, { "ashby-x": 4 })], families);
    const f = evaluateSourceFreshness(runs, policy(["ashby"]), NOW);
    expect(f.staleSources.map((s) => s.source)).toEqual(["ashby"]);
  });

  it("a newer row that could not prove success is insufficient evidence, never fresh", () => {
    // The evaluator's own rule: an ambiguous row after the last success leaves the question open. It must not read
    // fresh, and it is not stale either - the two are different reports and the exit code differs (2 vs 1).
    const { runs } = aggregateRunsByFamily(
      [row("warning", 1, { "ashby-x": 0 }), row("success", 60, { "ashby-x": 4 })],
      families
    );
    const f = evaluateSourceFreshness(runs, policy(["ashby"]), NOW);
    expect(f.staleSources).toEqual([]);
    expect(f.insufficientEvidenceSources).toEqual(["ashby"]);
    expect(f.status).toBe("insufficient_evidence");
  });

  it("a separator change between runs still reads as one fresh family", () => {
    const { runs } = aggregateRunsByFamily(
      [row("success", 20, { "ashby:openai": 2 }), row("success", 1, { "ashby-openai": 3 })],
      families
    );
    const f = evaluateSourceFreshness(runs, policy(["ashby"]), NOW);
    expect(f.status).toBe("healthy");
  });
});

describe("which rows can prove a visit", () => {
  const families = ["ashby"];
  const warningOnly = (policy: any) =>
    evaluateSourceFreshness(
      [{ started_at: at(1), finished_at: at(1), status: "warning", per_source_counts: { ashby: 0 } }],
      { expectedSources: families, sourceStaleAfterHours: 24, ...policy },
      NOW
    );

  it("a warning row proves a visit only when the policy says so", () => {
    expect(warningOnly({}).status).toBe("insufficient_evidence");
    const optedIn = warningOnly({ visitEvidence: "success_or_warning" });
    expect(optedIn.status).toBe("healthy");
    expect(optedIn.insufficientEvidenceSources).toEqual([]);
  });

  it("success-only stays available as the strict mode", () => {
    expect(warningOnly({ visitEvidence: "success_only" }).status).toBe("insufficient_evidence");
  });

  it("a failed or interrupted row never proves a visit, whatever the mode", () => {
    for (const status of ["failed", "interrupted"]) {
      for (const visitEvidence of ["success_only", "success_or_warning"] as const) {
        const f = evaluateSourceFreshness(
          [{ started_at: at(1), finished_at: at(1), status, per_source_counts: { ashby: 4 } }],
          { expectedSources: families, sourceStaleAfterHours: 24, visitEvidence },
          NOW
        );
        expect(f.status, `${status} under ${visitEvidence}`).toBe("insufficient_evidence");
      }
    }
  });
});
