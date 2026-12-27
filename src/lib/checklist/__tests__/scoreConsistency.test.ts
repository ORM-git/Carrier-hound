import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CONSISTENCY_BOUNDARY, reconciliationPath, SCORE_CONSISTENCY_MATRIX, surfaceConsistency, type SurfaceScore } from "../scoreConsistency";

const ref = (id: string) => ({ source: "fixture", sourceRowId: id, observedAt: "2026-12-01T09:00:00Z", mappingVersion: "m1" });
const card: SurfaceScore = { surface: "card", jobId: "j1", score: 72, scoreRevision: "v9.p.abc", referenceInstant: "2026-12-01T09:00:00Z", ref: ref("card-1") };
const detail: SurfaceScore = { ...card, surface: "detail", ref: ref("detail-1") };

describe("row 43 card/detail consistency", () => {
  it("same computed score passes with one revision and one instant", () => {
    const r = surfaceConsistency(card, detail);
    expect(r).toMatchObject({ state: "present", phase: "consistent", divergedFields: [] });
  });
  it.each([
    ["score", { score: 71 }],
    ["scoreRevision", { scoreRevision: "v9.p.def" }],
    ["referenceInstant", { referenceInstant: "2026-12-01T09:00:01Z" }],
  ] as const)("a %s divergence is conflicting and names both records", (field, change) => {
    const r = surfaceConsistency(card, { ...detail, ...change });
    expect(r).toMatchObject({ state: "conflicting", phase: "diverged", divergedFields: [field] });
    expect(r.evidence.map((e) => e.ref.sourceRowId)).toEqual(["card-1", "detail-1"]);
    expect(r.reason).toContain(field);
  });
  it("incomplete records or different jobs are unknown, not consistent", () => {
    expect(surfaceConsistency({ ...card, referenceInstant: null }, detail).state).toBe("unknown");
    expect(surfaceConsistency(card, { ...detail, ref: { ...detail.ref, mappingVersion: "" } }).state).toBe("unknown");
    expect(surfaceConsistency(card, { ...detail, jobId: "j2" }).state).toBe("unknown");
  });
});

describe("row 43 #812 changed-revision path", () => {
  const staleFeed: SurfaceScore = { ...card, surface: "feed", score: 88, scoreRevision: "v9.p.old", referenceInstant: "2026-12-01T08:00:00Z" };
  it("reconciles to the fresh detail score and reports feed_stale_kept, not consistent", () => {
    const r = reconciliationPath(staleFeed, detail);
    expect(r).toMatchObject({ state: "stale", phase: "feed_stale_kept", reconciled: { feedScoreKept: 88, reconciledScore: 72, scoreRevision: "v9.p.abc" } });
    expect(r.state).not.toBe("present");
  });
  it("a detail that is not newer than the feed is conflicting, not a refresh", () => {
    expect(reconciliationPath({ ...staleFeed, referenceInstant: "2026-12-01T10:00:00Z" }, detail)).toMatchObject({ state: "conflicting", phase: "diverged" });
  });
  it("same revision falls through to plain consistency", () => {
    expect(reconciliationPath({ ...card, surface: "feed" }, detail).phase).toBe("consistent");
  });
});

describe("row 12 consistency-vs-calibration boundary", () => {
  const all = [
    surfaceConsistency(card, detail), surfaceConsistency(card, { ...detail, score: 1 }), surfaceConsistency({ ...card, score: null }, detail),
    reconciliationPath({ ...card, surface: "feed", scoreRevision: "old", referenceInstant: "2026-12-01T08:00:00Z" }, detail),
  ];
  it("every result carries consistency_only with a no-calibration reason", () => {
    for (const r of all) {
      expect(r.boundary.label).toBe("consistency_only");
      expect(r.boundary.reason).toMatch(/not evidence of score accuracy or calibrated recommendation quality/);
      expect(r.boundary.reason).toContain("row 61");
    }
  });
  it("negative control: matching numbers, marketing copy or fixture scores never become calibrated or live proof", () => {
    const matching = surfaceConsistency(card, detail);
    const marketing = surfaceConsistency({ ...card, ref: { ...card.ref, source: "marketing_copy" } }, { ...detail, ref: { ...detail.ref, source: "marketing_copy" } });
    for (const r of [matching, marketing]) {
      expect(r.boundary).toBe(CONSISTENCY_BOUNDARY);
      expect(JSON.stringify(r)).not.toMatch(/calibrated"|measured_on|live_verified|production_verified/);
    }
  });
});

describe("verification matrix", () => {
  const byRow = Object.fromEntries(SCORE_CONSISTENCY_MATRIX.map((m) => [m.row, m]));
  it("names the live trigger and judged-data gates without closing either row", () => {
    expect(byRow["43"].liveGate).toMatch(/live trigger/);
    expect(byRow["12"].judgedDataGate).toMatch(/row 61/);
    for (const m of SCORE_CONSISTENCY_MATRIX) {
      expect(["Partial", "Blocked"]).toContain(m.closeout);
      expect(m.ownerGates.length).toBeGreaterThan(0);
    }
  });
  it("the docs file records both rows and links the row 61 decision", () => {
    const doc = readFileSync(join(__dirname, "../../../../docs/proposed/score_consistency_schema.md"), "utf8");
    expect(doc).toMatch(/Row 43/);
    expect(doc).toMatch(/Row 12/);
    expect(doc).toContain("retrieval_evidence_schema.md");
  });
});
