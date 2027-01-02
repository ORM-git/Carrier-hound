import { describe, expect, it } from "vitest";
import {
  COUNTRY_REMOTE_ANYWHERE_CODE,
  SAVED_COUNTRY_REMOTE_BOOLEAN_CLAUSES,
  savedCountriesEligibilityArms,
  savedCountriesOrClause,
  savedCountriesSplitArms,
} from "@/lib/countries";
import { mergePoolArms } from "@/lib/jobs/poolArms";

/**
 * Row 490: the feed can read the saved-countries superset as one or() clause, or as two arms - a country arm and a
 * sentinel arm - merged in the caller. The arms exist because the single clause seq-scans, and the split is only
 * allowed to change speed, never rows or their order.
 *
 * What this pins, and why it is not the same as the tests beside it: remoteArmEquivalence proves the remote clause
 * matches the historical three-term OR, poolArms tests mergePoolArms against synthetic lists, and countryFilter pins
 * the clause strings. None of them compares the merged arms against the single clause over one corpus. This does,
 * which is the check that can settle the row without a cold pool read.
 *
 * The clause strings come from lib/countries and the evaluator below refuses a term it does not know, so a term added
 * to either side fails here rather than passing silently.
 */
type Row = {
  id: string;
  country_code: string | null;
  posted_at: string | null;
  remote: boolean | null;
  remote_scope: string | null;
  remote_eligibility: string | null;
};

/** Comma-split that respects the in-list's own parentheses: "a,b,(c,d)" is three terms, not four. */
function splitClauses(clauseList: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let current = "";
  for (const ch of clauseList) {
    if (ch === "(") depth += 1;
    if (ch === ")") depth -= 1;
    if (ch === "," && depth === 0) {
      if (current.trim()) out.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  if (current.trim()) out.push(current.trim());
  return out;
}

function matches(row: Row, clause: string): boolean {
  const inList = /^country_code\.in\.\((.*)\)$/.exec(clause);
  if (inList) {
    const codes = inList[1].split(",").map((code) => code.trim().toUpperCase());
    return row.country_code !== null && codes.includes(row.country_code.trim().toUpperCase());
  }
  switch (clause) {
    case "remote.eq.true":
      return row.remote === true;
    case "remote_scope.eq.worldwide":
      return row.remote_scope === "worldwide";
    case "remote_eligibility.eq.worldwide":
      return row.remote_eligibility === "worldwide";
    default:
      throw new Error(`unclassified clause in a saved-countries predicate: ${clause}`);
  }
}

function selectByClause(rows: Row[], clauseList: string | null): Row[] {
  if (!clauseList) return [];
  const clauses = splitClauses(clauseList);
  return rows.filter((row) => clauses.some((clause) => matches(row, clause)));
}

/** Each arm is read with its own ORDER BY ... LIMIT, so the merge sees ordered arms. Same order mergePoolArms uses. */
function orderLikeThePool(rows: Row[]): Row[] {
  return rows.slice().sort((a, b) => {
    const ap = a.posted_at ?? null;
    const bp = b.posted_at ?? null;
    if (ap !== bp) {
      if (ap === null) return 1;
      if (bp === null) return -1;
      return ap > bp ? -1 : 1;
    }
    return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
  });
}

function armRows(rows: Row[], codes: string[]): Row[] {
  const wanted = new Set(codes.map((code) => code.trim().toUpperCase()));
  return rows.filter((row) => row.country_code !== null && wanted.has(row.country_code.trim().toUpperCase()));
}

/**
 * The corpus carries every shape the two halves can disagree on: a saved country, an unsaved country, the
 * remote-anywhere sentinel, a NULL country that is remote, and a NULL country that is not - plus two rows that
 * satisfy both a country arm and the remote clause, which is the overlap the merge has to dedupe.
 */
const CORPUS: Row[] = [
  { id: "in-a", country_code: "IN", posted_at: "2027-01-01T10:00:00.000Z", remote: false, remote_scope: "onsite", remote_eligibility: "unknown" },
  { id: "in-b", country_code: "in", posted_at: "2027-01-01T09:00:00.000Z", remote: false, remote_scope: "hybrid", remote_eligibility: "unknown" },
  { id: "in-remote", country_code: "IN", posted_at: "2027-01-01T08:00:00.000Z", remote: true, remote_scope: "remote", remote_eligibility: "unknown" },
  { id: "us-a", country_code: "US", posted_at: "2027-01-01T07:00:00.000Z", remote: false, remote_scope: "onsite", remote_eligibility: "unknown" },
  { id: "xx-a", country_code: COUNTRY_REMOTE_ANYWHERE_CODE, posted_at: "2027-01-01T06:00:00.000Z", remote: true, remote_scope: "remote", remote_eligibility: "unknown" },
  { id: "null-remote", country_code: null, posted_at: "2027-01-01T05:00:00.000Z", remote: true, remote_scope: "onsite", remote_eligibility: "worldwide" },
  { id: "null-worldwide-eligible", country_code: null, posted_at: "2027-01-01T04:00:00.000Z", remote: true, remote_scope: "onsite", remote_eligibility: "worldwide" },
  { id: "null-onsite", country_code: null, posted_at: "2027-01-01T03:00:00.000Z", remote: false, remote_scope: "onsite", remote_eligibility: "unknown" },
  { id: "no-date-in", country_code: "IN", posted_at: null, remote: false, remote_scope: "onsite", remote_eligibility: "unknown" },
];


/**
 * The feed reads THREE arms, not two: the codes half, the sentinels half, and the remote arm the split carries
 * (splitArms.remoteClause, "remote.eq.true"). The remote arm is what serves a remote row whose country is NULL or
 * not saved - the case the single clause covers through its remote terms. Two arms alone drop those rows, which is
 * what the first run of this test showed.
 */
function threeArms(rows: Row[], codes: string[], arms: { codes: string[]; sentinels: string[] }): Row[][] {
  const split = savedCountriesSplitArms(codes, true);
  if (!split) throw new Error("the equality rule should apply to this corpus");
  return [
    orderLikeThePool(armRows(rows, arms.codes)),
    orderLikeThePool(armRows(rows, arms.sentinels)),
    orderLikeThePool(selectByClause(rows, split.remoteClause)),
  ];
}

describe("the saved-countries split arms", () => {
  it("merge to the same ordered ids as the single clause, for one saved country", () => {
    const codes = ["IN"];
    const single = orderLikeThePool(selectByClause(CORPUS, savedCountriesOrClause(codes, true))).map((row) => row.id);

    const arms = savedCountriesEligibilityArms(codes, ["IN"], true);
    expect(arms).not.toBeNull();
    const merged = mergePoolArms(threeArms(CORPUS, codes, arms!), 1000).map((row) => row.id);

    expect(merged).toEqual(single);
  });

  it("merge to the same ordered ids when the sentinel half holds a second saved country", () => {
    const codes = ["IN", "US"];
    const single = orderLikeThePool(selectByClause(CORPUS, savedCountriesOrClause(codes, true))).map((row) => row.id);

    // US is a safe code but not an eligibility code here, so it belongs to the sentinel half with the remote sentinel.
    const arms = savedCountriesEligibilityArms(codes, ["IN"], true);
    expect(arms).not.toBeNull();
    expect(arms!.codes).toEqual(["IN"]);
    expect(arms!.sentinels).toEqual(["US", COUNTRY_REMOTE_ANYWHERE_CODE]);

    const merged = mergePoolArms(threeArms(CORPUS, codes, arms!), 1000).map((row) => row.id);

    expect(merged).toEqual(single);
  });

  it("does not lose or duplicate the row that satisfies both halves", () => {
    const arms = savedCountriesEligibilityArms(["IN"], ["IN"], true)!;
    const merged = mergePoolArms(threeArms(CORPUS, ["IN"], arms), 1000);
    const ids = merged.map((row) => row.id);
    expect(new Set(ids).size).toBe(ids.length);
    // "in-remote" is a saved country and a remote row, so both reads return it; the merge must keep it once.
    expect(ids.filter((id) => id === "in-remote")).toHaveLength(1);
  });

  it("is null when the equality rule does not apply, so the caller keeps the single clause", () => {
    expect(savedCountriesEligibilityArms(["FR"], ["FR"], true)).toBeNull();
    expect(savedCountriesEligibilityArms(["IN"], ["IN"], false)).toBeNull();
  });

  it("keeps the remote clause the single clause carries, term for term", () => {
    const clause = savedCountriesOrClause(["IN"], true)!;
    for (const term of SAVED_COUNTRY_REMOTE_BOOLEAN_CLAUSES) {
      expect(splitClauses(clause)).toContain(term);
    }
  });
});
