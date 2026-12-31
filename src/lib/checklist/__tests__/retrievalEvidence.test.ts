import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as mod from "../retrievalEvidence";
import { coverageConfidence, ndcgAt10Evidence, planSnapshotDropBackfill, snapshotState, type TieredSnapshot } from "../retrievalEvidence";

const ref = { source: "fixture", sourceRowId: "r1", observedAt: "2026-11-30T00:00:00Z", mappingVersion: "m1" };
const required = ["skills", "location", "seniority", "salary"];

describe("row 59 coverage-aware confidence", () => {
  it("missing coverage lowers confidence and never changes the score", () => {
    const full = coverageConfidence({ score: 72, required, fields: Object.fromEntries(required.map((f) => [f, { state: "present", ref }])) });
    const partial = coverageConfidence({ score: 72, required, fields: { skills: { state: "present", ref }, salary: { state: "stale", ref } } });
    expect(full.state).toBe("present");
    expect(full.value).toMatchObject({ score: 72, confidence: 1 });
    expect(partial.value).toMatchObject({ score: 72, confidence: 0.25, claim: "data_completeness_not_probability" });
    expect(partial.value).toMatchObject({ coverage: { present: ["skills"], unknown: ["location", "seniority"], stale: ["salary"] } });
  });
  it("present without a complete source ref stays unknown; no required list is blocked", () => {
    const r = coverageConfidence({ score: null, required: ["skills"], fields: { skills: { state: "present" } } });
    expect(r.value).toMatchObject({ score: null, confidence: 0, coverage: { unknown: ["skills"] } });
    expect(coverageConfidence({ score: 50, required: [], fields: {} }).state).toBe("blocked");
  });
});

describe("row 62 NDCG@10", () => {
  // Hand calculation (gain 2^g-1, discount 1/log2(pos+1)): ranking d,c,b,a with grades 0,1,2,3
  //   DCG = 1/log2(3) + 3/log2(4) + 7/log2(5) = 0.630930 + 1.5 + 3.014736 = 5.145666
  //   IDCG = 7 + 3/log2(3) + 1/log2(4) = 9.392789 -> NDCG = 0.547831
  const labels = { a: { relevance: 3, eligibility: "eligible" }, b: { relevance: 2, eligibility: "eligible" }, c: { relevance: 1, eligibility: "eligible" }, d: { relevance: 0, eligibility: "eligible" } } as const;
  const base = { ranked: ["d", "c", "b", "a"], scores: [4, 3, 2, 1], pool: ["a", "b", "c", "d"] };

  it("matches the hand-computed value", () => {
    const r = ndcgAt10Evidence({ ...base, judgments: { setId: "j1", source: "owner_judged", labels } });
    expect(r.value!.ndcgAt10).toBeCloseTo(5.145666 / 9.392789, 6);
    expect(r.value).toMatchObject({ k: 10, claim: "measured_on_supplied_set" });
    expect(ndcgAt10Evidence({ ...base, ranked: ["a", "b", "c", "d"], judgments: { setId: "j1", source: "owner_judged", labels } }).value!.ndcgAt10).toBe(1);
  });
  it("no judgments is blocked with the owner-gate reason", () => {
    for (const judgments of [undefined, null, { setId: "j", source: "owner_judged" as const, labels: {} }]) {
      const r = ndcgAt10Evidence({ ...base, judgments });
      expect(r.state).toBe("blocked");
      expect(r.reason).toMatch(/owner-gated/);
      expect(r.value!.ndcgAt10).toBeNull();
    }
  });
  it("negative control: synthetic/fixture/unknown sources never count as measured quality", () => {
    for (const source of ["synthetic", "fixture"] as const)
      expect(ndcgAt10Evidence({ ...base, judgments: { setId: "s", source, labels } }).value).toMatchObject({ claim: "harness_only" });
    const marketing = ndcgAt10Evidence({ ...base, judgments: { setId: "m", source: "marketing_copy" as never, labels } });
    expect(marketing.state).toBe("blocked");
  });
});

const snap = { snapshotId: "s1", inputsHash: "h1", computedAt: "2026-11-30T00:00:00Z", retrieverVersions: { lexical: "v1", pref: "v2" }, rowCount: 50, contractVersion: "c1" };
const policy = { now: "2026-11-30T06:00:00Z", maxAgeMs: 86_400_000, currentInputsHash: "h1", currentRetrieverVersions: { pref: "v2", lexical: "v1" } };

describe("row 68 snapshot staleness", () => {
  it("is computed only from supplied hashes, versions and timestamps", () => {
    expect(snapshotState(snap, policy).state).toBe("present");
    expect(snapshotState(snap, { ...policy, currentInputsHash: "h2" })).toMatchObject({ state: "stale", reason: expect.stringMatching(/inputsHash/) });
    expect(snapshotState(snap, { ...policy, currentRetrieverVersions: { lexical: "v9", pref: "v2" } }).state).toBe("stale");
    expect(snapshotState(snap, { ...policy, now: "2026-12-02T00:00:00Z" })).toMatchObject({ state: "stale", reason: "older than maxAgeMs" });
    expect(snapshotState(snap, { ...policy, now: "2026-11-29T00:00:00Z" }).state).toBe("conflicting");
  });
  it("missing policy is blocked, incomplete record is unknown", () => {
    expect(snapshotState(snap, null).state).toBe("blocked");
    expect(snapshotState(snap, { ...policy, now: "" }).state).toBe("blocked");
    expect(snapshotState({ ...snap, inputsHash: "" }, policy)).toMatchObject({ state: "unknown", reason: expect.stringMatching(/inputsHash/) });
  });
});

describe("row 71 dry-run plan", () => {
  const t = (o: Partial<TieredSnapshot>): TieredSnapshot => ({ ...snap, tier: "exact", remainingRows: 5, ...o });
  it("is DRY_RUN_ONLY and names every snapshot with an action and reason", () => {
    const plan = planSnapshotDropBackfill(
      [t({ snapshotId: "keep" }), t({ snapshotId: "old", inputsHash: "h0" }), t({ snapshotId: "next", remainingRows: 0 }),
       t({ snapshotId: "last", tier: "nearby", remainingRows: 0 }), t({ snapshotId: "bad", computedAt: "x" }), t({ snapshotId: "rogue", tier: "relaxed", remainingRows: 0 })],
      { ...policy, tiers: ["exact", "nearby"] });
    expect(plan.mode).toBe("DRY_RUN_ONLY");
    expect(plan.actions.map((a) => [a.snapshotId, a.action])).toEqual([
      ["keep", "would_continue"], ["old", "would_drop_and_backfill"], ["next", "would_continue_next_tier"],
      ["last", "exhausted"], ["bad", "hold"], ["rogue", "hold"],
    ]);
    expect(plan.actions.every((a) => a.reason.length > 0)).toBe(true);
    expect(plan.actions[2]).toMatchObject({ nextTier: "nearby" });
  });
});

describe("owner-gated rows and staged proposals", () => {
  const root = join(__dirname, "../../../..");
  const doc = readFileSync(join(root, "docs/proposed/retrieval_evidence_schema.md"), "utf8");

  it("rows 61/65/67 artifacts exist and name their owner gates", () => {
    for (const row of ["61", "65", "67"]) expect(doc).toMatch(new RegExp(`## Owner decision — Row ${row}[^\\n]*\\n+- \\*\\*Owner gate:\\*\\*`));
  });
  it("the module exposes no vector, behavioral, threshold or calibration capability", () => {
    expect(Object.keys(mod).filter((k) => /vector|embed|behav|event|threshold|calibrat/i.test(k))).toEqual([]);
  });
  it("rows 63/64 carry no proposal here (search_vector exists; evidence in #980); no migration file added", () => {
    expect(doc).toMatch(/## Rows 63 \/ 64 — no proposal here/);
    expect(doc).toContain("#980");
    expect(doc).not.toMatch(/ALTER TABLE|CREATE INDEX|ADD COLUMN search_tsv/);
    // Named exceptions, each with its reason. The cell's job is that rows 63/64 added no full-text migration - not that
    // the word "trigram" never appears in a filename.
    const onMain = [
      "20261106k_autocomplete_pg_trgm.sql", // autocomplete trigram index, predates this bundle
      // The feed pool's location trigram index (30 Dec 2026): a GIN on public.job_pool(location) for the no-city arm of
      // the place filter. Unrelated to rows 63/64 - it does not touch jobs.search_vector and adds no column to jobs.
      "20261230h_job_pool_location_trgm.sql",
    ];
    for (const dir of ["supabase/migrations", "docs/proposed/executable"])
      expect(readdirSync(join(root, dir)).filter((f) => /fts|trgm|tsv|lexical|row6[34]/i.test(f) && !onMain.includes(f))).toEqual([]);
  });
});
