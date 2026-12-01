import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ROW66_MATRIX, unionRetrieverResults, validateUnion, type RetrieverResult } from "../multiRetrieverUnion";

const r = (retrieverId: string, kind: RetrieverResult["kind"], ids: Array<[string, number]>, requested = 5): RetrieverResult =>
  ({ retrieverId, kind, results: ids.map(([canonicalJobId, score]) => ({ canonicalJobId, score })), budget: { requested, used: ids.length }, evidenceBasis: "fixture" });

const lexical = r("lex-fts", "lexical", [["j1", 0.9], ["j2", 0.7], ["j3", 0.4]]);
const preference = r("pref-onboarding", "preference", [["j2", 81], ["j4", 77], ["j1", 60]]);
const semantic = r("sem-fixture", "semantic", [["j5", 0.88], ["j3", 0.8]]);
const behavior = r("beh-fixture", "behavior", [["j9", 3]]);
const FIXTURES = [lexical, preference, semantic, behavior];

describe("dedupe with provenance", () => {
  it("merges overlapping retrievers by canonical job id and keeps every contributing hit", () => {
    const out = unionRetrieverResults(FIXTURES);
    expect(out.union.map((e) => e.canonicalJobId)).toEqual(["j1", "j2", "j5", "j3", "j4"]);
    expect(out.union.find((e) => e.canonicalJobId === "j1")).toEqual({
      canonicalJobId: "j1", bestRank: 1,
      provenance: [{ retrieverId: "lex-fts", kind: "lexical", rank: 1, score: 0.9 }, { retrieverId: "pref-onboarding", kind: "preference", rank: 3, score: 60 }],
    });
    expect(out.union.find((e) => e.canonicalJobId === "j3")!.provenance.map((p) => [p.retrieverId, p.rank])).toEqual([["lex-fts", 3], ["sem-fixture", 2]]);
    expect(validateUnion(out)).toEqual([]);
  });
  it("never merges on anything but the canonical id", () => {
    const out = unionRetrieverResults([r("a", "lexical", [["job-1", 1]]), r("b", "preference", [["JOB-1", 1]])]);
    expect(out.union.map((e) => e.canonicalJobId)).toEqual(["JOB-1", "job-1"]);
  });
});

describe("budget independence", () => {
  it("rejects an over-budget retriever without touching any other retriever's results or budget", () => {
    const greedy = r("greedy", "lexical", [["j1", 1], ["j6", 1], ["j7", 1]], 2);
    const out = unionRetrieverResults([greedy, preference]);
    expect(out.rejected).toEqual([{ retrieverId: "greedy", reason: "over budget: 3 results for a budget of 2" }]);
    expect(out.union.map((e) => e.canonicalJobId)).toEqual(["j2", "j4", "j1"]);
    expect(out.union.flatMap((e) => e.provenance.map((p) => p.retrieverId))).not.toContain("greedy");
    // the union is exactly what preference alone produces: greedy consumed none of its budget or slots
    expect(out.union).toEqual(unionRetrieverResults([preference]).union);
  });
  it("rejects a budget.used that misstates the results, duplicate ids, and non-fixture inputs", () => {
    const lying = { ...lexical, budget: { requested: 5, used: 1 } };
    const dup = r("dup", "lexical", [["j1", 1], ["j1", 0.5]]);
    const live = { ...preference, retrieverId: "live-pref", evidenceBasis: "live" as never };
    const reasons = unionRetrieverResults([lying, dup, live]).rejected.map((x) => x.reason);
    expect(reasons).toEqual(["duplicate canonicalJobId within one retriever", "budget.used (1) does not equal the 3 results returned", "only fixture inputs are accepted by this contract"]);
  });
  it("a retrieverId supplied twice rejects every copy (order-independent)", () => {
    const out = unionRetrieverResults([lexical, { ...lexical, results: [{ canonicalJobId: "j8", score: 1 }], budget: { requested: 5, used: 1 } }]);
    expect(out.union).toEqual([]);
    expect(out.rejected).toHaveLength(2);
  });
});

describe("declared merge rule is deterministic", () => {
  const permutations = <T,>(xs: T[]): T[][] => (xs.length <= 1 ? [xs] : xs.flatMap((x, i) => permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p])));
  it("same fixtures give the same union across repeated runs and every retriever input order", () => {
    const expected = JSON.stringify(unionRetrieverResults(FIXTURES));
    for (const p of permutations(FIXTURES)) expect(JSON.stringify(unionRetrieverResults(p))).toBe(expected);
    for (let i = 0; i < 5; i++) expect(JSON.stringify(unionRetrieverResults(FIXTURES))).toBe(expected);
  });
  it("ties on bestRank break by retriever count, then canonical id", () => {
    const out = unionRetrieverResults([r("a", "lexical", [["z", 1], ["y", 1]]), r("b", "preference", [["x", 1], ["y", 1]])]);
    // bestRank: z=1, x=1, y=2 -> z/x tie on rank and count (1 each) -> id order x, z; then y
    expect(out.union.map((e) => [e.canonicalJobId, e.bestRank, e.provenance.length])).toEqual([["x", 1, 1], ["z", 1, 1], ["y", 2, 2]]);
  });
});

describe("absent kinds", () => {
  it("a kind with no retriever, or no results, is flagged absent, never treated as empty", () => {
    const out = unionRetrieverResults([lexical, r("pref-empty", "preference", [])]);
    expect(out.kinds.lexical.status).toBe("present");
    expect(out.kinds.preference).toMatchObject({ status: "absent", reason: "accepted retriever(s) returned no results" });
    expect(out.kinds.semantic).toMatchObject({ status: "absent", reason: "no retriever of this kind supplied" });
    expect(unionRetrieverResults([{ ...semantic, budget: { requested: 1, used: 2 } }]).kinds.semantic).toMatchObject({ status: "absent", reason: "every retriever of this kind was rejected" });
  });
  it("a schema-valid behavior fixture is schema proof only: absent in product and excluded from the union", () => {
    const out = unionRetrieverResults(FIXTURES);
    expect(out.rejected).toEqual([]);
    expect(out.kinds.behavior).toMatchObject({ status: "absent_in_product", retrievers: ["beh-fixture"] });
    expect(out.kinds.behavior.reason).toMatch(/schema proof only/);
    expect(out.union.map((e) => e.canonicalJobId)).not.toContain("j9");
    expect(out.kinds.semantic).toMatchObject({ status: "present", productStatus: "absent_in_product" });
  });
});

describe("negative controls", () => {
  // Scoped to this row's module: other checklist modules on main (e.g. scoreConsistency.ts) read the scorer by design.
  const FORBIDDEN = /from ["'][^"']*(jobs\/recommendations|app\/api|\/route|lib\/cache\/|matcher\/scoring|matcher\/scoreCache|redis|axios|node-fetch|undici|openai|@supabase)["']/;
  it("the row 66 module imports no recommendations, route, cache, scoring or network/client library", () => {
    expect(readFileSync(join(__dirname, "..", "multiRetrieverUnion.ts"), "utf8")).not.toMatch(FORBIDDEN);
  });
  it("the import guard still catches a forbidden import (self-check)", () => {
    expect('import { reconcileFeedWithDetail } from "@/lib/matcher/scoreCache";').toMatch(FORBIDDEN);
    expect('import { getRedis } from "@/lib/cache/redis";').toMatch(FORBIDDEN);
  });
  it("every output is contract_only, fixture-derived and claims no recall, quality or activation", () => {
    const outs = [unionRetrieverResults(FIXTURES), unionRetrieverResults([]), ROW66_MATRIX];
    for (const o of outs) {
      expect(o).toMatchObject({ claim: "contract_only", evidenceBasis: "fixture-derived" });
    }
    for (const o of outs.slice(0, 2)) expect(JSON.stringify(o)).not.toMatch(/\brecall\b|quality|relevan|activat|\blive\b|better|improve/i);
  });
  it("matrix names the owner gates without closing row 66", () => {
    expect(ROW66_MATRIX.closeout).toBe("Partial");
    const gates = ROW66_MATRIX.ownerGates.join(" | ");
    for (const g of ["real lexical and preference retriever", "route wiring", "semantic provider choice and cost", "behavior events and consent", "live recall"]) expect(gates).toContain(g);
  });
});

describe("mutation check", () => {
  it("dropping provenance from union entries is caught", () => {
    const out = unionRetrieverResults(FIXTURES);
    const stripped = { ...out, union: out.union.map(({ provenance: _p, ...e }) => ({ ...e, provenance: [] })) };
    expect(validateUnion(stripped)).toHaveLength(out.union.length);
    expect(validateUnion(stripped)[0]).toMatch(/no provenance/);
  });
});
