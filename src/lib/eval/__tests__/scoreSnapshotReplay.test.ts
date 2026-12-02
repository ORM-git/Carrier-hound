import { readFileSync } from "fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PRODUCTION_ROUTE, RETENTION_DAYS, SAMPLE_RATE, afterAccountDeletion, capture, captureOne, compareCaptures, main, productionToDriftSet, profileFingerprint, replay, retained, sampledForCapture, toDriftSet, toProductionSnapshot, type Capture } from "../../../../scripts/score-snapshot-capture";
import { driftReport } from "../../../../scripts/score-drift-metrics";

// Durable score snapshot prototype (docs/proposed/score_snapshot_format.md): capture from fixture runs, replay across
// time through the row 43 same-score invariants. Offline fixtures only.
const DIR = "scripts/fixtures/score_snapshots";
const read = (f: string) => JSON.parse(readFileSync(f, "utf8"));
const inputs = read("scripts/fixtures/score_drift/inputs.json");
const baseline: Capture = read(`${DIR}/capture-baseline.json`);
const current: Capture = read(`${DIR}/capture-current.json`);

// Replays run "later": a wall clock years after capture. Anything that read the clock instead of the stored
// reference instant would stop reproducing.
beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.parse("2032-03-01T00:00:00Z"));
});
afterAll(() => vi.useRealTimers());

describe("capture", () => {
  it("re-capturing the fixture inputs reproduces the committed captures (no hand-typed snapshot values)", () => {
    const [b, c] = capture(inputs);
    expect(b).toEqual(baseline);
    expect(c).toEqual(current);
  });

  it("records carry only the documented fields", () => {
    for (const r of [...baseline.records, ...current.records])
      expect(Object.keys(r).sort()).toEqual(["explanation", "jobId", "profileFingerprint", "recencyPoints", "referenceInstant", "schemaVersion", "score", "scoreInputs", "scoreRevision", "scorerVersion", "tier"]);
  });

  it("Free records never store paid inputs", () => {
    for (const r of baseline.records.filter((x) => x.tier === "f"))
      for (const paid of ["description", "skills", "salary_text", "salary_min", "salary_max", "currency", "salary_period"]) expect(r.scoreInputs).not.toHaveProperty(paid);
  });

  it("profile fingerprint ignores key order and changes with any answer", () => {
    expect(profileFingerprint({ roles: ["A"], minSalary: 1 })).toBe(profileFingerprint({ minSalary: 1, roles: ["A"] }));
    expect(profileFingerprint({ roles: ["A"], minSalary: 1 })).not.toBe(profileFingerprint({ roles: ["A"], minSalary: 2 }));
  });
});

describe("replay: every stored record reproduces later, from its own inputs and instant", () => {
  it.each([["baseline", baseline], ["current", current]] as const)("%s capture is fully reproducible", (_n, cap) => {
    const results = cap.records.map((r) => replay(r, cap.profiles));
    expect(results.filter((r) => r.status !== "reproducible")).toEqual([]);
  });

  it("card row and detail row capture the same record (row 43 invariant on snapshots)", () => {
    const job = inputs.jobs.frontendRemoteUS, now = Date.parse("2026-11-20T20:00:00Z");
    const a = Object.values(inputs.profiles)[0] as any;
    const lean = Object.fromEntries(Object.entries(job).filter(([k]) => !["description", "skills", "salary_text", "salary_min", "salary_max", "currency", "salary_period"].includes(k)));
    expect(captureOne(lean, a, "f", now)).toEqual(captureOne({ ...job, company: "X", apply_url: "https://example.test" }, a, "f", now));
    expect(captureOne(job, a, "p", now)).toEqual(captureOne({ ...job, logo_url: "x.png" }, a, "p", now));
  });

  it("negative controls: a tampered score, revision or explanation is not reproducible; missing pieces are incomplete", () => {
    const r = baseline.records[0];
    expect(replay({ ...r, score: (r.score ?? 0) + 1 }, baseline.profiles)).toMatchObject({ status: "not_reproducible", diff: ["score"] });
    expect(replay({ ...r, scoreRevision: "1.p.deadbeef" }, baseline.profiles).diff).toEqual(["scoreRevision"]);
    expect(replay({ ...r, explanation: { ...r.explanation, reasons: ["invented"] } }, baseline.profiles).diff).toEqual(["explanation"]);
    expect(replay({ ...r, scorerVersion: 99 }, baseline.profiles).diff).toEqual(["scorerVersion"]);
    expect(replay(r, {}).status).toBe("incomplete");
    expect(replay({ ...r, referenceInstant: "not a date" }, baseline.profiles).status).toBe("incomplete");
    expect(replay({ ...r, schemaVersion: "v0" }, baseline.profiles).status).toBe("incomplete");
    expect(replay(r, { [r.profileFingerprint]: { roles: ["Other"] } }).status).toBe("incomplete");
  });
});

describe("cross-time comparison of two captures (the revision cases)", () => {
  const cmp = compareCaptures(baseline, current);

  it("every score change under a new revision names its stored cause: salary_period and/or the recency tier", () => {
    expect(cmp.invalidated.length).toBe(4);
    for (const i of cmp.invalidated) expect(i.causes.length).toBeGreaterThan(0);
    expect(cmp.invalidated.some((i: any) => i.causes.includes("salary_period"))).toBe(true);
    expect(cmp.invalidated.every((i: any) => i.causes.includes("recencyPoints"))).toBe(true);
    expect(cmp.unchanged).toBe(16);
    expect(cmp.overInvalidated).toBe(2);
  });

  it("same revision, changed score is a violation, and the stored inputs name the unhashed cause (country)", () => {
    expect(cmp.violations.map((v: any) => [v.jobId, v.tier, v.cause, v.unhashedCauses])).toEqual([
      ["j-bc", "p", "unhashed_input", ["country"]],
      ["j-bc", "f", "unhashed_input", ["country"]],
    ]);
  });

  it("a scorer version change is counted apart, never as a violation", () => {
    const bumped = { ...current, records: current.records.map((r) => ({ ...r, scorerVersion: 2 })) };
    expect(compareCaptures(baseline, bumped)).toMatchObject({ scorerVersionChanged: current.records.length, violations: [], unchanged: 0 });
  });

  it("a capture compared with itself is all unchanged; dropped records are counted", () => {
    expect(compareCaptures(baseline, baseline)).toMatchObject({ unchanged: baseline.records.length, violations: [], invalidated: [] });
    expect(compareCaptures(baseline, { ...current, records: current.records.slice(2) })).toMatchObject({ beforeOnly: 2 });
  });

  it("captures feed the #1038 drift metrics unchanged: same counters as the drift fixtures", () => {
    const r = driftReport(toDriftSet(baseline), toDriftSet(current), 0);
    expect(r.versionCounters).toMatchObject({ revisionSameScoreSame: 16, revisionSameScoreChanged: 2, revisionChangedScoreChanged: 4, revisionChangedScoreSame: 2 });
  });
});

describe("owner decisions of 2 Dec: production projection, 1% sampling, 30-day retention, account cascade", () => {
  const prod = baseline.records.map((r, i) => toProductionSnapshot(r, `user-${i % 3}`));

  it("the production record holds only derived data: no raw answers, inputs, explanation or response fields", () => {
    for (const p of prod) expect(Object.keys(p).sort()).toEqual(["capturedAt", "jobId", "profileFingerprint", "score", "scoreRevision", "scorerVersion", "tier", "userId"]);
    const text = JSON.stringify(prod);
    for (const a of Object.values(baseline.profiles)) for (const role of a.roles ?? []) expect(text).not.toContain(role);
    expect(text).not.toMatch(/scoreInputs|breakdown|reasons|description|salary/);
  });

  it("captures only the main jobs feed route (owner: /api/jobs/recommended; search later)", () => {
    expect(PRODUCTION_ROUTE).toBe("/api/jobs/recommended");
  });

  it("sampling is 1% and deterministic per user/job/day", () => {
    let hit = 0;
    for (let i = 0; i < 100000; i++) if (sampledForCapture(`u${i % 997}`, `j${i}`, "2026-12-02")) hit++;
    expect(SAMPLE_RATE).toBe(0.01);
    expect(hit / 100000).toBeGreaterThan(0.008);
    expect(hit / 100000).toBeLessThan(0.012);
    expect(sampledForCapture("u1", "j7", "2026-12-02")).toBe(sampledForCapture("u1", "j7", "2026-12-02"));
  });

  it("retention keeps exactly 30 days; older or unparseable rows are dropped", () => {
    const at = Date.parse(prod[0].capturedAt);
    const day = 86400e3;
    expect(RETENTION_DAYS).toBe(30);
    expect(retained(prod, at + 30 * day).length).toBe(prod.length);
    expect(retained(prod, at + 30 * day + 1).length).toBe(0);
    expect(retained([{ ...prod[0], capturedAt: "?" }], at)).toEqual([]);
  });

  it("deleting an account removes that user's snapshots and only those", () => {
    const left = afterAccountDeletion(prod, "user-1");
    expect(left.some((r) => r.userId === "user-1")).toBe(false);
    expect(left.length).toBe(prod.filter((r) => r.userId !== "user-1").length);
  });

  it("with revision, version and tier, production rows alone tell real invalidations from row 43 violations", () => {
    const after = current.records.map((r, i) => toProductionSnapshot(r, `user-${i % 3}`));
    const r = driftReport(productionToDriftSet(prod, "prod-before"), productionToDriftSet(after, "prod-after"), 0);
    // Same counters as the full fixture captures: 6 moved scores split into 4 invalidations and 2 country violations.
    expect(r.versionCounters).toMatchObject({ scorerVersionMismatch: false, revisionTierNotRecordTier: 0, revisionSameScoreSame: 16, revisionSameScoreChanged: 2, revisionChangedScoreChanged: 4, revisionChangedScoreSame: 2 });
    expect(r.invariantViolations.map((v) => v.jobKey)).toEqual(["j-bc", "j-bc"]);
    expect(r.featureShift).toEqual([]); // no breakdown in production rows, by decision
  });
});

describe("CLI and offline boundary", () => {
  it("replay and compare read fixture files", () => {
    expect(JSON.parse(main(["replay", "--capture", `${DIR}/capture-current.json`])).reproducible).toBe(current.records.length);
    expect(JSON.parse(main(["compare", "--before", `${DIR}/capture-baseline.json`, "--after", `${DIR}/capture-current.json`])).violations.length).toBe(2);
    expect(() => main(["store"])).toThrow(/usage/);
  });

  it("the prototype imports no network, database, queue or env client", () => {
    const src = readFileSync("scripts/score-snapshot-capture.ts", "utf8");
    const imports = src.split(/\r?\n/).filter((l) => /^import /.test(l)).map((l) => l.match(/from "([^"]+)"/)?.[1]);
    expect(imports).toEqual(["node:fs", "node:path", "../src/lib/matcher/scoring", "../src/lib/jobs/recommendations", "../src/lib/jobs/displayScore", "./score-drift-metrics"]);
    expect(src).not.toMatch(/fetch\(|process\.env/);
  });
});
