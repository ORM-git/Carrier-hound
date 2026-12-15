// Verification matrix. Fixture evidence only; nothing here is live evidence.
import { readFileSync } from "fs";
import { describe, expect, it } from "vitest";
import { CHECKLIST_ROWS } from "@/lib/checklist/checklistRows";
import { buildMatrix, capacityPlanReady, CONTRACT_VERSION, evaluateRow, ROW48_CAPACITY_PLAN, ROW83_PREFLIGHT, speedEvidence, type RowEvidence } from "@/lib/checklist/verificationMatrix";

const row = (id: string) => CHECKLIST_ROWS.find((r) => r.id === id)!;
const live = (rowId: string, passed = true, gateResolvedBy: string | null = null): RowEvidence => ({ rowId, kind: "live", pointer: "fixture:live-shape", passed, gateResolvedBy });

describe("checklist verification matrix", () => {
  it("1. rows with open owner gates stay Blocked or Decision, never Built", () => {
    for (const r of CHECKLIST_ROWS.filter((x) => x.closeout === "Blocked" || x.closeout === "Decision"))
      expect(evaluateRow(r, [live(r.id)]).closeout).not.toBe("Built");
  });

  it("2. synthetic fixtures are labelled and cannot satisfy live evidence", () => {
    const r = evaluateRow(row("63"), [{ rowId: "63", kind: "synthetic_fixture", pointer: "PR #935 tests", passed: true, gateResolvedBy: "owner" }]);
    expect(r).toMatchObject({ closeout: "Partial", reason: "no live evidence", counted: [] });
    expect(r.ignored[0].kind).toBe("synthetic_fixture");
  });

  it("3. row 83 preflight lists exact read-only queries and criteria and performs no DB call", () => {
    const sql = readFileSync(ROW83_PREFLIGHT.sqlFile, "utf8");
    expect(sql).toMatch(/BEGIN TRANSACTION READ ONLY;[\s\S]*ROLLBACK;\s*$/);
    for (const s of ["supabase_migrations.schema_migrations", "jobs_source_source_job_id_unique", "pg_indexes", "pg_total_relation_size", "EXPLAIN (ANALYZE, BUFFERS)"]) expect(sql).toContain(s);
    expect(sql.replace(/--.*$/gm, "")).not.toMatch(/\b(INSERT|UPDATE|DELETE|CREATE|DROP|ALTER|TRUNCATE|GRANT)\b/i);
    expect(ROW83_PREFLIGHT.criteria.length).toBeGreaterThanOrEqual(4);
    const src = readFileSync("src/lib/checklist/verificationMatrix.ts", "utf8");
    expect(src).not.toMatch(/supabase-js|from "pg"|createClient|fetch\(/);
  });

  it("4. row 48 capacity plan has environment, dataset, concurrency, p50/p95, error budget, cost and rollback", () => {
    for (const k of ["environment", "dataset", "concurrency", "latencyTargetsMs", "errorBudget", "cost", "rollback", "claimRule"]) expect(ROW48_CAPACITY_PLAN).toHaveProperty(k);
    expect(capacityPlanReady(ROW48_CAPACITY_PLAN)).toEqual({ status: "Decision", missing: ["p50 target", "p95 target", "error budget", "cost cap"] });
  });

  it("5. the matrix covers all 86 row ids exactly once", () => {
    const m = buildMatrix();
    expect(m.contractVersion).toBe(CONTRACT_VERSION);
    expect(m.rows.map((r) => r.id)).toEqual(Array.from({ length: 86 }, (_, i) => String(i + 1).padStart(2, "0")));
    for (const r of m.rows) expect(["Built", "Partial", "Blocked", "Decision", "Out of scope"]).toContain(r.closeout);
  });

  it("6. Built rows without failing evidence stay Built; only failing live evidence reopens one", () => {
    const built = CHECKLIST_ROWS.filter((r) => r.recordedStatus === "Built");
    expect(built.map((r) => r.id)).toEqual(["06", "08", "10", "14", "17", "18", "22", "23", "32", "40", "41", "42", "54", "55", "56", "57", "58", "60", "72", "76", "77", "79", "85"]);
    for (const r of built) expect(evaluateRow(r, [{ rowId: r.id, kind: "docs_claim", pointer: "x", passed: false }]).closeout).toBe("Built");
    expect(evaluateRow(row("85"), [live("85", false)]).closeout).toBe("Partial");
  });

  it("7. rows 33/36/49/50/53 require an owner decision or dependency resolution", () => {
    for (const id of ["33", "36", "49", "50"]) expect(row(id)).toMatchObject({ closeout: "Decision", gate: expect.any(String) });
    expect(row("53")).toMatchObject({ closeout: "Blocked", gate: expect.stringContaining("dependency") });
    expect(evaluateRow(row("53"), [live("53")]).closeout).toBe("Blocked"); // live data alone does not resolve the gate
    expect(evaluateRow(row("53"), [live("53", true, "owner licensing approval")]).closeout).toBe("Built");
  });

  it("8. rows 51/52 are not build tasks", () => {
    expect([row("51").buildTask, row("52").buildTask]).toEqual([false, false]);
    expect(row("52").closeout).toBe("Out of scope");
    expect(evaluateRow(row("51"), [live("51")]).closeout).toBe("Decision");
    // A resolved owner decision turns a row into scoped work, never straight into Built.
    expect(evaluateRow(row("49"), [live("49", true, "owner said yes")]).closeout).toBe("Decision");
  });

  it("row 04: speed evidence must name what it measured", () => {
    expect(speedEvidence({ measure: "network_ttfb", environment: "prod browser", samples: 5 })).toEqual({ status: "present", measure: "network_ttfb", provesIndexOrCacheDesign: false });
    expect(speedEvidence({ measure: "server time", environment: "pdf", samples: 3 }).status).toBe("unknown");
  });

  it("rows 01-03 keep their evidence boundary", () => {
    expect(row("01")).toMatchObject({ recordedStatus: "Caveat", closeout: "Partial" });
    expect(row("02")).toMatchObject({ closeout: "Blocked", gate: expect.stringContaining("option counts are not coverage") });
    expect(row("03")).toMatchObject({ closeout: "Out of scope", buildTask: false });
  });
});

describe("9. negative controls", () => {
  it("a docs claim, migration filename, dropdown count or passing fixture never counts as live evidence", () => {
    const fake: RowEvidence[] = (["docs_claim", "migration_file", "dropdown_count", "synthetic_fixture", "contract_test", "screenshot"] as const)
      .map((kind) => ({ rowId: "13", kind, pointer: kind, passed: true, gateResolvedBy: "owner" }));
    const r = evaluateRow(row("13"), fake);
    expect(r.closeout).toBe("Partial");
    expect(r.counted).toEqual([]);
    expect(r.ignored).toHaveLength(6);
  });
});
