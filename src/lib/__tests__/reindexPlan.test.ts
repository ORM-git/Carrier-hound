/**
 * The weekly index maintenance rebuilds one index per run with REINDEX INDEX CONCURRENTLY. This is the half that can be
 * checked without a database: which index a run picks, and the statement it issues.
 *
 * The failure this exists for: the old loop rebuilt every index above the threshold inside one statement and the role's
 * statement timeout cancelled it every week, so the set was never maintained at all. A plan that picks the largest
 * index every week would fail the same way one index at a time - the largest rebuilt forever, the other twenty-two never
 * touched - which is why least-recently-rebuilt leads and size only breaks the tie.
 */
import { describe, expect, it } from "vitest";
import { planReindex, reindexStatement, type ReindexCandidate } from "@/lib/maintenance/reindexPlan";

const index = (name: string, sizeMb: number, table = "jobs"): ReindexCandidate => ({
  schema_name: "public",
  table_name: table,
  index_name: name,
  size_bytes: sizeMb * 1024 * 1024,
});

const at = (iso: string) => ({ last_reindexed_at: iso });

describe("a run plans the index that has waited longest", () => {
  it("puts a never-rebuilt index ahead of one rebuilt last week, whatever their sizes", () => {
    const planned = planReindex(
      [index("jobs_feed_covering_idx", 281), index("jobs_never_rebuilt_idx", 60)],
      [{ index_name: "jobs_feed_covering_idx", ...at("2026-12-21T19:30:00Z") }],
      { limit: 1 }
    );
    expect(planned.map((c) => c.index_name)).toEqual(["jobs_never_rebuilt_idx"]);
  });

  it("takes the oldest rebuild next, not the largest index", () => {
    const planned = planReindex(
      [index("jobs_big_idx", 281), index("jobs_small_idx", 51)],
      [
        { index_name: "jobs_big_idx", ...at("2026-12-21T19:30:00Z") },
        { index_name: "jobs_small_idx", ...at("2026-11-16T19:30:00Z") },
      ],
      { limit: 1 }
    );
    expect(planned.map((c) => c.index_name)).toEqual(["jobs_small_idx"]);
  });

  it("breaks a tie on the larger index, then on the name, so two runs with one input plan one index", () => {
    const history = [{ index_name: "jobs_b_idx", ...at("2026-12-21T19:30:00Z") }, { index_name: "jobs_a_idx", ...at("2026-12-21T19:30:00Z") }];
    expect(planReindex([index("jobs_b_idx", 60), index("jobs_a_idx", 80)], history, { limit: 1 })[0].index_name).toBe("jobs_a_idx");
    const sameSize = planReindex([index("jobs_b_idx", 60), index("jobs_a_idx", 60)], history, { limit: 1 });
    expect(sameSize[0].index_name).toBe("jobs_a_idx");
    expect(planReindex([index("jobs_b_idx", 60), index("jobs_a_idx", 60)], history, { limit: 1 })).toEqual(sameSize);
  });

  it("never plans two indexes on one table in the same run, because the second would queue behind the first", () => {
    const planned = planReindex(
      [index("jobs_one_idx", 90), index("jobs_two_idx", 80), index("companies_one_idx", 70, "companies")],
      [],
      { limit: 3 }
    );
    expect(planned.map((c) => c.index_name)).toEqual(["jobs_one_idx", "companies_one_idx"]);
  });

  it("reads the newest history row per index, whichever order the rows arrive in", () => {
    // The log is append-only and a caller may hand rows newest-first. Taking the last row read would make the oldest
    // rebuild look like the most recent, and the index that waited longest would never be planned.
    const rows = [
      { index_name: "jobs_old_idx", ...at("2026-12-21T19:30:00Z") },
      { index_name: "jobs_old_idx", ...at("2026-10-05T19:30:00Z") },
      { index_name: "jobs_new_idx", ...at("2026-12-14T19:30:00Z") },
    ];
    expect(planReindex([index("jobs_old_idx", 90), index("jobs_new_idx", 60)], rows, { limit: 1 })[0].index_name).toBe(
      "jobs_new_idx"
    );
  });

  it("plans nothing when the limit is zero, and ignores history rows it cannot read", () => {
    expect(planReindex([index("jobs_a_idx", 90)], [], { limit: 0 })).toEqual([]);
    const planned = planReindex([index("jobs_a_idx", 90)], [{ index_name: "jobs_a_idx", last_reindexed_at: "not a date" }], { limit: 1 });
    expect(planned.map((c) => c.index_name)).toEqual(["jobs_a_idx"]);
  });
});

describe("the statement it issues", () => {
  it("is CONCURRENTLY, schema-qualified and quoted, and is one statement", () => {
    expect(reindexStatement(index("jobs_feed_covering_idx", 281))).toBe(
      'REINDEX INDEX CONCURRENTLY "public"."jobs_feed_covering_idx"'
    );
    expect(reindexStatement(index("jobs_feed_covering_idx", 281))).not.toContain(";");
  });

  it("quotes an identifier that would otherwise end the quoting", () => {
    expect(reindexStatement(index('odd"name', 51))).toBe('REINDEX INDEX CONCURRENTLY "public"."odd""name"');
  });
});
