import { readFileSync } from "fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { capture, captureOne, compareCaptures, main, profileFingerprint, replay, toDriftSet, type Capture } from "../../../../scripts/score-snapshot-capture";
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
