import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyBuildResult, buildDecision, CONTRACT_VERSION, decodeSnapshot, encodeSnapshot, freshnessState, ROW68_MATRIX, serveDecision,
  UNDECIDED_POLICY, ROW71_SETTLED_POLICY_ID, type RankedSnapshot, type SnapshotKeyParts, type StoreState,
} from "../rankedSnapshotLifecycle";

const key: SnapshotKeyParts = { userId: "u1", profileVersion: "pv1", filterSignature: "f-remote", poolVersion: "wave-42", scoreRevision: "v9.p", salaryAudience: "pro" };
const snap: RankedSnapshot = {
  contractVersion: CONTRACT_VERSION, snapshotId: "s1", key, rowCount: 3, builtAt: "2026-12-01T09:00:00Z",
  jobs: [{ canonicalJobId: "j3", score: 91, scoreRevision: "v9.p" }, { canonicalJobId: "j1", score: 84, scoreRevision: "v9.p" }, { canonicalJobId: "j2", score: 70, scoreRevision: "v9.p" }],
  sourceWindow: { from: "2026-11-01T00:00:00Z", to: "2026-12-01T08:55:00Z" },
  continuationPolicy: UNDECIDED_POLICY,
};
const policy = { freshForSeconds: 600, servableStaleForSeconds: 1800 };
const raw = encodeSnapshot(snap);
afterEach(() => vi.useRealTimers());

describe("schema", () => {
  it("round-trips", () => {
    expect(decodeSnapshot(raw)).toMatchObject({ state: "present", snapshot: snap });
  });
  it.each([
    ["not JSON", "{oops"], ["partial (rowCount mismatch)", JSON.stringify({ ...snap, rowCount: 5 })],
    ["missing key part", JSON.stringify({ ...snap, key: { ...key, salaryAudience: "" } })],
    ["job under another revision", JSON.stringify({ ...snap, jobs: [...snap.jobs.slice(0, 2), { canonicalJobId: "j2", score: 70, scoreRevision: "v8.p" }] })],
    ["bad source window", JSON.stringify({ ...snap, sourceWindow: { from: "2026-12-02T00:00:00Z", to: "2026-12-01T00:00:00Z" } })],
  ])("a broken value (%s) is unknown and never served", (_, value) => {
    expect(decodeSnapshot(value).state).toBe("unknown");
    expect(serveDecision(value, key, "2026-12-01T09:01:00Z", policy).serveAs).toBe("not_served");
  });
  it("a foreign contractVersion is stale and never served", () => {
    const foreign = JSON.stringify({ ...snap, contractVersion: "ranked-snapshot-lifecycle-v0" });
    expect(decodeSnapshot(foreign).state).toBe("stale");
    expect(serveDecision(foreign, key, "2026-12-01T09:01:00Z", policy)).toMatchObject({ serveAs: "not_served", reason: expect.stringMatching(/^stale: foreign/) });
  });
  it("encode refuses invalid snapshots", () => {
    expect(() => encodeSnapshot({ ...snap, rowCount: 2 })).toThrow(/partial snapshot/);
  });
});

describe("build triggers", () => {
  it("each trigger produces the documented decision", () => {
    expect(buildDecision({ type: "profile_change", profileVersion: "pv2" })).toMatchObject({ decision: "rebuild_required", keyPart: "profileVersion", previous: "not_servable" });
    expect(buildDecision({ type: "ingestion_wave", poolVersion: "wave-43" })).toMatchObject({ decision: "rebuild_required", keyPart: "poolVersion", previous: "servable_labeled_stale" });
    expect(buildDecision({ type: "score_revision_bump", scoreRevision: "v10.p" })).toMatchObject({ decision: "rebuild_required", keyPart: "scoreRevision", previous: "not_servable" });
    expect(buildDecision({ type: "scheduled" })).toMatchObject({ decision: "owner_gated", previous: "unchanged" });
    expect(buildDecision({ type: "ingestion_wave", poolVersion: "" }).decision).toBe("unknown");
    expect(buildDecision({ type: "nope" } as never).decision).toBe("unknown");
  });
  it("serving follows the trigger rules after the key changes", () => {
    const t = "2026-12-01T09:01:00Z";
    expect(serveDecision(raw, { ...key, profileVersion: "pv2" }, t, policy)).toMatchObject({ serveAs: "not_served", changed: ["profileVersion"] });
    expect(serveDecision(raw, { ...key, scoreRevision: "v10.p" }, t, policy)).toMatchObject({ serveAs: "not_served", changed: ["scoreRevision"] });
    expect(serveDecision(raw, { ...key, poolVersion: "wave-43" }, t, policy)).toMatchObject({ serveAs: "labeled_stale", changed: ["poolVersion"] });
    expect(serveDecision(raw, { ...key, poolVersion: "wave-43" }, "2026-12-01T09:40:00Z", policy).serveAs).toBe("not_served");
  });
  it("a failed or partial build preserves the previous state", () => {
    const prev: StoreState = { current: raw, lastBuild: { status: "succeeded", at: "2026-12-01T09:00:00Z", reason: "snapshot s1 built" } };
    const failed = applyBuildResult(prev, { status: "failed", at: "2026-12-01T10:00:00Z", reason: "worker timeout" });
    expect(failed.current).toBe(raw);
    expect(failed.lastBuild).toEqual({ status: "failed", at: "2026-12-01T10:00:00Z", reason: "worker timeout" });
    const partial = applyBuildResult(prev, { status: "succeeded", at: "2026-12-01T10:00:00Z", snapshot: { ...snap, snapshotId: "s2", rowCount: 9 } });
    expect(partial.current).toBe(raw);
    expect(partial.lastBuild).toMatchObject({ status: "failed", reason: expect.stringMatching(/partial snapshot/) });
    const ok = applyBuildResult(prev, { status: "succeeded", at: "2026-12-01T10:00:00Z", snapshot: { ...snap, snapshotId: "s2", builtAt: "2026-12-01T10:00:00Z" } });
    expect(decodeSnapshot(ok.current).snapshot!.snapshotId).toBe("s2");
    expect(applyBuildResult({ current: null, lastBuild: null }, { status: "failed", at: "x" } as never)).toMatchObject({ current: null, lastBuild: { reason: "build failed without a reason" } });
  });
});

describe("freshness on the fixture clock", () => {
  it.each([
    ["2026-12-01T09:00:00Z", "fresh", "current"], ["2026-12-01T09:09:59Z", "fresh", "current"],
    ["2026-12-01T09:10:00Z", "stale_servable", "labeled_stale"], ["2026-12-01T09:39:59Z", "stale_servable", "labeled_stale"],
    ["2026-12-01T09:40:00Z", "expired", "not_served"], ["2026-12-02T09:00:00Z", "expired", "not_served"],
  ] as const)("at %s the snapshot is %s and served as %s", (now, freshness, serveAs) => {
    expect(freshnessState(snap, now, policy).state).toBe(freshness);
    expect(serveDecision(raw, key, now, policy).serveAs).toBe(serveAs);
  });
  it("an expired snapshot is never served as current; a stale one is always labeled", () => {
    for (let m = 0; m <= 120; m++) {
      const now = new Date(Date.parse(snap.builtAt) + m * 60_000).toISOString();
      const d = serveDecision(raw, key, now, policy);
      const f = freshnessState(snap, now, policy).state;
      if (f === "expired") expect(d.serveAs).toBe("not_served");
      if (f === "stale_servable") expect(d.serveAs).toBe("labeled_stale");
      if (d.serveAs === "current") expect(f).toBe("fresh");
    }
  });
  it("wall time changes nothing", () => {
    const before = serveDecision(raw, key, "2026-12-01T09:05:00Z", policy);
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2031-01-01T00:00:00Z"));
    expect(serveDecision(raw, key, "2026-12-01T09:05:00Z", policy)).toEqual(before);
    expect(before.serveAs).toBe("current");
    expect(freshnessState(snap, "", policy).state).toBe("blocked");
    expect(freshnessState(snap, "2026-12-01T08:00:00Z", policy).state).toBe("conflicting");
  });
});

describe("policy slot", () => {
  it("stays undecided in every output, and a filled slot is rejected", () => {
    const outs = ["2026-12-01T09:05:00Z", "2026-12-01T09:20:00Z", "2026-12-01T12:00:00Z"].map((t) => serveDecision(raw, key, t, policy));
    for (const o of outs) expect(o.continuationPolicy).toEqual({ slot: "row71_tier_continuation", status: "undecided", decidedBy: null });
    expect(decodeSnapshot(raw).snapshot!.continuationPolicy.status).toBe("undecided");
    const filled = JSON.stringify({ ...snap, continuationPolicy: { slot: "row71_tier_continuation", status: "decided", decidedBy: "fixture" } });
    expect(decodeSnapshot(filled)).toMatchObject({ state: "unknown", reason: expect.stringMatching(/must be undecided or decided by owner-2026-12-01-row49-row50/) });
  });
});

describe("policy slot validator: owner-settled id (row 71, 1 Dec)", () => {
  const slot = (status: string, decidedBy: unknown, s = "row71_tier_continuation") => JSON.stringify({ ...snap, continuationPolicy: { slot: s, status, decidedBy } });
  it("accepts the owner-settled policy id owner-2026-12-01-row49-row50", () => {
    expect(ROW71_SETTLED_POLICY_ID).toBe("owner-2026-12-01-row49-row50");
    const d = decodeSnapshot(slot("decided", "owner-2026-12-01-row49-row50"));
    expect(d.state).toBe("present");
    expect(d.snapshot!.continuationPolicy).toEqual({ slot: "row71_tier_continuation", status: "decided", decidedBy: "owner-2026-12-01-row49-row50" });
    expect(encodeSnapshot({ ...snap, continuationPolicy: { slot: "row71_tier_continuation", status: "decided", decidedBy: ROW71_SETTLED_POLICY_ID } })).toContain(ROW71_SETTLED_POLICY_ID);
  });
  it.each([
    ["a different owner id", "decided", "owner-2026-12-02-row49-row50"], ["a prefix of the id", "decided", "owner-2026-12-01-row49"],
    ["the id with whitespace", "decided", " owner-2026-12-01-row49-row50"], ["the id in another case", "decided", "OWNER-2026-12-01-ROW49-ROW50"],
    ["an empty id", "decided", ""], ["a null id while decided", "decided", null], ["an undecided slot carrying the id", "undecided", "owner-2026-12-01-row49-row50"],
    ["an unknown status", "pending", "owner-2026-12-01-row49-row50"], ["a non-string id", "decided", 49],
  ])("rejects %s", (_, status, decidedBy) => {
    expect(decodeSnapshot(slot(status as string, decidedBy))).toMatchObject({ state: "unknown", reason: expect.stringMatching(/continuationPolicy/) });
  });
  it("rejects the settled id under another slot name", () => {
    expect(decodeSnapshot(slot("decided", "owner-2026-12-01-row49-row50", "row72_other")).state).toBe("unknown");
  });
  it("a snapshot carrying the settled id is servable; serving itself is unchanged", () => {
    const decided = slot("decided", "owner-2026-12-01-row49-row50");
    expect(serveDecision(decided, key, "2026-12-01T09:05:00Z", policy).serveAs).toBe("current");
  });
});

describe("negative controls and matrix", () => {
  it("the module imports nothing: no recommendations, route, cache, scoring or network/client library, no clock", () => {
    // scoped to this bundle: #976's scoreConsistency.ts deliberately imports scoreCache read-only
    const src = readFileSync(join(__dirname, "../rankedSnapshotLifecycle.ts"), "utf8");
    expect(src).not.toMatch(/^import |require\(/m);
    expect(src).not.toMatch(/Date\.now|new Date\(\)|process\.env|fetch\(/);
  });
  it("no output claims live activation, hit rate or latency", () => {
    const outs = [decodeSnapshot(raw), serveDecision(raw, key, "2026-12-01T09:05:00Z", policy), buildDecision({ type: "scheduled" }), freshnessState(snap, "2026-12-01T09:05:00Z", policy),
      applyBuildResult({ current: null, lastBuild: null }, { status: "failed", at: "2026-12-01T10:00:00Z", reason: "worker timeout" })];
    for (const o of outs) {
      expect(o).toMatchObject({ claim: "contract_only", evidenceBasis: "fixture-derived" });
      expect(JSON.stringify(o)).not.toMatch(/activat|hit.?rate|latency|\blive\b/i);
    }
  });
  it("matrix names the owner gates without closing row 68", () => {
    expect(ROW68_MATRIX.closeout).toBe("Partial");
    const gates = ROW68_MATRIX.ownerGates.join(" | ");
    for (const g of ["queue and worker", "storage", "route wiring", "activation", "live hit and latency", "row 71 continuation policy"]) expect(gates).toContain(g);
  });
});

describe("negative control: no network primitive in the changed module (AST)", () => {
  it("rankedSnapshotLifecycle.ts makes no network call and imports nothing", async () => {
    const ts = await import("typescript");
    const file = join(__dirname, "..", "rankedSnapshotLifecycle.ts");
    const sf = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
    const hits: string[] = [];
    const visit = (n: import("typescript").Node) => {
      if ((ts.isCallExpression(n) || ts.isNewExpression(n)) && ts.isIdentifier(n.expression) && ["fetch", "XMLHttpRequest", "WebSocket", "EventSource"].includes(n.expression.text)) hits.push(n.expression.text);
      if (ts.isImportDeclaration(n)) hits.push(`import ${(n.moduleSpecifier as import("typescript").StringLiteral).text}`);
      ts.forEachChild(n, visit);
    };
    visit(sf);
    expect(hits).toEqual([]);
  });
});
