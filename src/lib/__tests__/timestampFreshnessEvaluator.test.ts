/** Fixture tests for scripts/analysis/timestamp-freshness-evaluator.ts (row 38). Synthetic corpus, injected "now". */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { evaluateTimestamps, VIOLATIONS, type Params, type TsRow } from "../../../scripts/analysis/timestamp-freshness-evaluator";

const ROOT = path.join(__dirname, "../../..");
const rows: Array<TsRow & { fixture_expect: string[] }> = JSON.parse(fs.readFileSync(path.join(ROOT, "scripts/analysis/fixtures/timestamp-corpus.json"), "utf8")).rows;
const P: Params = { now: "2026-12-03T00:00:00Z", staleAfterHours: 72, stampToleranceSeconds: 5 };
const e = evaluateTimestamps(rows, P);
const kinds = (id: string) => e.rows.find((r) => r.id === id)!.violations.map((v) => v.kind).sort();

describe("row 38 timestamp evaluator", () => {
  it("each corpus row gets exactly its labelled violations (clean rows none)", () => {
    expect(e.status).toBe("ok");
    for (const r of rows) expect(kinds(r.id), r.id).toEqual([...r.fixture_expect].sort());
  });

  it("every violation class is covered by the corpus, counts are stable", () => {
    for (const k of VIOLATIONS) expect(e.counts[k], k).toBeGreaterThan(0);
    expect(e.counts).toEqual({
      unparseable_timestamp: 1, future_timestamp: 1, missing_first_seen: 1, last_seen_before_first_seen: 1, posted_after_first_seen: 1,
      created_after_last_seen: 2, suspected_stamped_posted_at: 1, missing_last_seen_while_listed: 1, stale_but_listed: 2, expired_but_listed: 1,
    });
    expect(e.clean).toBe(4);
  });

  it("staleness depends only on the injected now", () => {
    expect(kinds("v-stale")).toEqual(["stale_but_listed"]);
    expect(evaluateTimestamps(rows, { ...P, now: "2026-11-30T00:00:00Z" }).rows.find((r) => r.id === "v-stale")!.violations).toEqual([]);
    expect(kinds("clean-1")).toEqual([]);
    expect(evaluateTimestamps([rows[0]], { ...P, now: "2026-12-09T00:00:00Z" }).counts.stale_but_listed).toBe(1);
  });

  it("delisted rows are never stale or expired-but-listed", () => {
    expect(kinds("clean-expired-delisted")).toEqual([]);
  });
});

describe("honesty rule and no wall clock", () => {
  it("missing now or thresholds is refused, never defaulted", () => {
    for (const bad of [null, {}, { ...P, now: undefined }, { ...P, now: "soon" }, { ...P, staleAfterHours: 0 }, { ...P, stampToleranceSeconds: undefined }])
      expect(evaluateTimestamps(rows, bad).status).toBe("invalid");
    expect(evaluateTimestamps("rows", P).status).toBe("invalid");
  });

  it("a missing timestamp is reported, not filled from another field", () => {
    expect(kinds("v-missing-first-seen")).toEqual(["missing_first_seen"]); // created_at is present but not used as first_seen
    expect(kinds("clean-no-posted")).toEqual([]); // null posted_at is honest (#761), not a violation
    const r = evaluateTimestamps([{ id: "x", is_active: true, status: "active" }], P);
    expect(r.rows[0].violations.map((v) => v.kind).sort()).toEqual(["missing_first_seen", "missing_last_seen_while_listed"]);
  });

  it("the evaluator source never reads the wall clock", () => {
    const src = fs.readFileSync(path.join(ROOT, "scripts/analysis/timestamp-freshness-evaluator.ts"), "utf8");
    expect(src).not.toMatch(/Date\.now\(|new Date\(\s*\)/);
  });
});
