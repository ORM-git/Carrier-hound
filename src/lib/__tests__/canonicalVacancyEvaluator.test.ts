/** Fixture tests for scripts/analysis/canonical-vacancy-evaluator.ts (row 20). Synthetic corpus only: no network, no DB. */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_POLICY, evaluate, keyOf, type CorpusRow } from "../../../scripts/analysis/canonical-vacancy-evaluator";

const corpus = JSON.parse(fs.readFileSync(path.join(__dirname, "../../../scripts/analysis/fixtures/canonical-vacancy-corpus.json"), "utf8"));
const rows: Array<CorpusRow & { fixture_group: string }> = corpus.rows;
const e = evaluate(rows, DEFAULT_POLICY);
const groupOf = (id: string) => e.groups.find((g) => g.members.includes(id));

describe("row 20 canonical vacancy evaluator", () => {
  it("corpus totals are stable", () => {
    expect(e.status).toBe("ok");
    expect(e.summary).toEqual({
      rows: 19, excluded: 3, exactDuplicates: 1, groups: 10, multiMemberGroups: 4, largestGroup: 3,
      risks: { key_match_below_threshold: 3, borderline_merge: 0, transitive_chain: 0, description_unstated: 1 },
    });
  });

  it("every known-duplicate set merges into exactly one group", () => {
    const sets = new Map<string, string[]>();
    for (const r of rows) if (r.fixture_group.startsWith("dup-") && !e.exactDuplicates.some((d) => d.id === r.id))
      sets.set(r.fixture_group, [...(sets.get(r.fixture_group) ?? []), r.id]);
    expect(sets.size).toBe(4);
    for (const ids of Array.from(sets.values())) expect(groupOf(ids[0])!.members.sort()).toEqual(ids.sort());
  });

  it("near-miss rows (different employer, different role, other country, other title) never join another set", () => {
    for (const r of rows.filter((x) => x.fixture_group.startsWith("near-"))) expect(groupOf(r.id)!.members).toEqual([r.id]);
    expect(e.risks).toContainEqual(expect.objectContaining({ kind: "key_match_below_threshold", ids: ["a1", "n2"] }));
  });

  it("the same (source, source_job_id) twice is an exact duplicate, not a second member", () => {
    expect(e.exactDuplicates).toEqual([{ id: "a1-again", of: "a1" }]);
  });

  it("canonical id is order-independent and changes with the bucket", () => {
    const shuffled = evaluate([...rows].reverse(), DEFAULT_POLICY);
    expect(shuffled.groups.map((g) => g.canonicalVacancyId).sort()).toEqual(e.groups.map((g) => g.canonicalVacancyId).sort());
    expect(groupOf("a1")!.canonicalVacancyId).not.toBe(groupOf("n3")!.canonicalVacancyId);
    expect(groupOf("a1")!.canonicalVacancyId).toMatch(/^cv1:[0-9a-f]{64}$/);
  });

  it("employer aliases come only from policy; none means name-only matching", () => {
    const a = { id: "p1", source: "s", source_job_id: "1", title: "Analyst", company: "MAP", country_code: "IN", description: "Analyse delivery routes and build weekly reports for the operations team." };
    const b = { ...a, id: "p2", source_job_id: "2", company: "Map Technologies" };
    expect(evaluate([a, b], DEFAULT_POLICY).summary.groups).toBe(2);
    const aliased = evaluate([a, b], { ...DEFAULT_POLICY, employerAliases: { map: "Map Technologies" } });
    expect(aliased.groups.map((g) => g.members)).toEqual([["p1", "p2"]]);
  });
});

describe("honesty rule: unstated fields are never guessed", () => {
  it("no country is parsed from location text; the row is excluded with a reason", () => {
    expect(keyOf({ id: "x", source: "s", source_job_id: "1", title: "T", company: "C", location: "Berlin, Germany" }, DEFAULT_POLICY)).toEqual({ reason: "location_bucket_unstated" });
    expect(e.excluded).toEqual([{ id: "x1", reason: "location_bucket_unstated" }, { id: "x2", reason: "missing_employer" }, { id: "x3", reason: "missing_title" }]);
  });

  it("remote counts as a bucket only when the source states remote=true and no country", () => {
    const base = { id: "x", source: "s", source_job_id: "1", title: "T", company: "C" };
    expect(keyOf({ ...base, remote: true }, DEFAULT_POLICY)).toMatchObject({ bucket: "remote" });
    expect(keyOf({ ...base, remote: null }, DEFAULT_POLICY)).toEqual({ reason: "location_bucket_unstated" });
    expect(keyOf({ ...base, remote: true, country_code: "FR" }, DEFAULT_POLICY)).toMatchObject({ bucket: "FR" });
  });

  it("group fields echo source values only", () => {
    for (const g of e.groups) {
      const src = rows.filter((r) => g.members.includes(r.id));
      expect(g.locations.every((l) => src.some((r) => r.location === l))).toBe(true);
      expect(g.sources.sort()).toEqual(Array.from(new Set(src.map((r) => r.source))).sort());
    }
  });

  it("a missing or fabricated-default policy is refused, not filled in", () => {
    for (const bad of [null, {}, { ...DEFAULT_POLICY, similarityThreshold: undefined }, { ...DEFAULT_POLICY, similarityThreshold: 0 }, { ...DEFAULT_POLICY, employerAliases: undefined }])
      expect(evaluate(rows, bad).status).toBe("invalid");
    expect(evaluate("rows", DEFAULT_POLICY).status).toBe("invalid");
  });

  it("a missing description never merges, it is reported as a risk", () => {
    expect(groupOf("h1")!.members).toEqual(["h1"]);
    expect(groupOf("h2")!.members).toEqual(["h2"]);
    expect(e.risks).toContainEqual({ kind: "description_unstated", ids: ["h1", "h2"], similarity: null });
  });
});
