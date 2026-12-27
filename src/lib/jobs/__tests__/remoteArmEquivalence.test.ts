import { describe, expect, it } from "vitest";
import { SAVED_COUNTRY_REMOTE_BOOLEAN_CLAUSES, savedCountriesSplitArms } from "@/lib/countries";
import { assertRemoteArmEquality, remoteArmViolations, violatesRemoteArmEquality } from "../remoteArmEquivalence";

/**
 * The equivalence these tests pin is between the two clauses the feed can build, not between two copies of a
 * predicate written for the test: the clause strings come from lib/countries, and the evaluator refuses a clause it
 * does not know. A term added back to the arm therefore fails here instead of passing silently.
 */
type Row = { id: string; remote: boolean | null; remote_scope: string | null; remote_eligibility: string | null };

function matchesClause(row: Row, clause: string): boolean {
  switch (clause) {
    case "remote.eq.true":
      return row.remote === true;
    case "remote_scope.eq.worldwide":
      return row.remote_scope === "worldwide";
    case "remote_eligibility.eq.worldwide":
      return row.remote_eligibility === "worldwide";
    default:
      throw new Error(`unclassified clause in a remote-arm predicate: ${clause}`);
  }
}

function selectIds(rows: Row[], clauseList: string): string[] {
  const clauses = clauseList.split(",").map((c) => c.trim()).filter(Boolean);
  return rows.filter((row) => clauses.some((clause) => matchesClause(row, clause))).map((row) => row.id);
}

/** The active corpus's own shapes, from the 16 Dec counts: scope onsite/remote/hybrid, eligibility unknown/country_restricted/worldwide. */
const CORPUS_SHAPES: Row[] = [
  { id: "onsite", remote: false, remote_scope: "onsite", remote_eligibility: "unknown" },
  { id: "hybrid", remote: false, remote_scope: "hybrid", remote_eligibility: "unknown" },
  { id: "remote-restricted", remote: true, remote_scope: "remote", remote_eligibility: "country_restricted" },
  { id: "remote-worldwide-eligible", remote: true, remote_scope: "onsite", remote_eligibility: "worldwide" },
  { id: "remote-plain", remote: true, remote_scope: "remote", remote_eligibility: "unknown" },
  { id: "unknown-remote", remote: null, remote_scope: "onsite", remote_eligibility: "unknown" },
];

const ARM_CLAUSE = savedCountriesSplitArms(["IN"], true)!.remoteClause;
const HISTORICAL_OR = SAVED_COUNTRY_REMOTE_BOOLEAN_CLAUSES.join(",");

describe("the feed's remote arm", () => {
  it("is the single equality, not the three-term OR it replaced", () => {
    expect(ARM_CLAUSE).toBe("remote.eq.true");
    expect(ARM_CLAUSE).not.toContain("remote_scope");
    expect(ARM_CLAUSE).not.toContain("remote_eligibility");
  });

  it("returns the same ids in the same order as the historical OR on today's shapes", () => {
    const viaArm = selectIds(CORPUS_SHAPES, ARM_CLAUSE);
    const viaOr = selectIds(CORPUS_SHAPES, HISTORICAL_OR);
    expect(viaArm).toEqual(viaOr);
    // Both serve the remote rows and neither serves an on-site or a null-remote row.
    expect(viaArm).toEqual(["remote-restricted", "remote-worldwide-eligible", "remote-plain"]);
  });

  it("would drop a worldwide-scoped row whose remote is not true, which the OR form would have served", () => {
    const futureRow: Row = { id: "worldwide-not-remote", remote: false, remote_scope: "worldwide", remote_eligibility: "unknown" };
    // The row is exactly the difference between the two forms, which is why it is asserted rather than assumed.
    expect(selectIds([futureRow], HISTORICAL_OR)).toEqual(["worldwide-not-remote"]);
    expect(selectIds([futureRow], ARM_CLAUSE)).toEqual([]);
    expect(violatesRemoteArmEquality(futureRow)).toBe(true);
    expect(remoteArmViolations([futureRow])).toHaveLength(1);
    expect(() => assertRemoteArmEquality([futureRow])).toThrow(/would be dropped/);
  });

  it("counts an 'any' scope and a worldwide eligibility the same way, and only when remote is not true", () => {
    expect(violatesRemoteArmEquality({ remote: false, remote_scope: "any", remote_eligibility: null })).toBe(true);
    expect(violatesRemoteArmEquality({ remote: null, remote_scope: null, remote_eligibility: "worldwide" })).toBe(true);
    // Remote true is never a violation, whatever the other columns say: that is the row the arm serves.
    expect(violatesRemoteArmEquality({ remote: true, remote_scope: "worldwide", remote_eligibility: "worldwide" })).toBe(false);
    // And the corpus itself is clean.
    expect(remoteArmViolations(CORPUS_SHAPES)).toEqual([]);
    expect(() => assertRemoteArmEquality(CORPUS_SHAPES)).not.toThrow();
  });
});
