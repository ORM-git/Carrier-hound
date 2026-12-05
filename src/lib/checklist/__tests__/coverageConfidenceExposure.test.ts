import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
// The test (not the module) imports the real #785 function to prove the fixtures match it.
import { computeRankingInputCoverage, RANKING_INPUT_CONFIDENCE_BANDS, type RecommendedRankingJobInput } from "@/lib/matcher/scoring";
import type { CandidateProfile } from "@/lib/resume/types";
import {
  bandFor, COVERAGE_BANDS, decodePayload, DEFAULT_SURFACING, encodePayload, LABEL, ROW59_MATRIX, toExposurePayload, visibleFields,
} from "../coverageConfidenceExposure";

const NOW = Date.parse("2026-11-26T00:00:00.000Z");
const job = (o: Partial<RecommendedRankingJobInput> = {}): RecommendedRankingJobInput => ({
  id: "j1", title: "Backend Engineer", company: "Acme", location: "Bengaluru, India", country: "IN", remote: false, category: "engineering",
  skills: ["Node.js", "PostgreSQL"], salary: "₹30L - ₹40L /yr", postedAt: new Date(NOW).toISOString(), ...o,
});
const cand: CandidateProfile = {
  name: "T", email: "t@example.com", phone: "", location: "India", headline: "Backend Engineer", summary: "", skills: ["Node.js", "PostgreSQL", "TypeScript"],
  experience: [], education: [], certifications: [], confirmedAt: "2026-11-01T00:00:00.000Z", updatedAt: "2026-11-01T00:00:00.000Z",
};
const IN = { preferredCountryCode: "IN" };

// [fixture, report, documented ratio, documented band] - must equal the doc's band table
const FIXTURES = [
  ["all inputs present", computeRankingInputCoverage(job(), cand, IN, NOW), 1, "high"],
  ["no posted date (high edge)", computeRankingInputCoverage(job({ postedAt: null }), cand, IN, NOW), 0.8, "high"],
  ["no date, no salary", computeRankingInputCoverage(job({ postedAt: null, salary: "" }), cand, IN, NOW), 0.65, "medium"],
  ["resume only (medium edge)", computeRankingInputCoverage(job({ postedAt: null, salary: "" }), cand, null, NOW), 0.45, "medium"],
  ["no resume (just below medium)", computeRankingInputCoverage(job({ salary: "" }), null, IN, NOW), 0.4, "low"],
  ["nothing", computeRankingInputCoverage(job({ postedAt: null, salary: "" }), null, null, NOW), 0, "low"],
  ["absent job skills", computeRankingInputCoverage(job({ skills: [], description: "" }), cand, IN, NOW), 1, "high"],
] as const;

describe("payload schema", () => {
  it("round-trips, matches the #785 outputs exactly and always carries the label", () => {
    for (const [name, report] of FIXTURES) {
      const p = toExposurePayload("j1", report);
      expect(p.coverageRatio, name).toBe(report.coverageRatio);
      expect(p.inputConfidence, name).toBe(report.inputConfidence);
      expect(p.label).toBe("coverage_derived_not_calibrated");
      const back = decodePayload(encodePayload(p));
      expect(back).toMatchObject({ state: "present", payload: p, label: "coverage_derived_not_calibrated" });
    }
  });
  it("a missing label, bad shape or band/ratio mismatch is never present", () => {
    const p = toExposurePayload("j1", FIXTURES[2][1]);
    expect(decodePayload(JSON.stringify({ ...p, label: undefined }))).toMatchObject({ state: "unknown", reason: expect.stringMatching(/label/) });
    expect(() => encodePayload({ ...p, label: "calibrated" as never })).toThrow(/label/);
    expect(decodePayload(JSON.stringify({ ...p, coverageRatio: 0.65001 })).state).toBe("unknown");
    expect(decodePayload(JSON.stringify({ ...p, inputConfidence: "high" })).state).toBe("conflicting");
    expect(decodePayload("nope").state).toBe("unknown");
  });
});

describe("band fixtures", () => {
  it.each(FIXTURES.map((f) => [f[0], f[1], f[2], f[3]]))("%s -> documented ratio and band", (_, report, ratio, band) => {
    expect(report.coverageRatio).toBe(ratio);
    expect(report.inputConfidence).toBe(band);
    expect(bandFor(report.coverageRatio)).toBe(band);
  });
  it("absent skills: fit still counts as real data (value 62), so coverage stays high", () => {
    const r = FIXTURES[6][1];
    expect(r.factors.fitScore).toEqual({ value: 62, status: "used-real-data" });
  });
  it("the module's band copy equals the real constants", () => {
    expect(COVERAGE_BANDS).toEqual(RANKING_INPUT_CONFIDENCE_BANDS);
    expect([bandFor(0.7999), bandFor(0.8), bandFor(0.4499), bandFor(0.45), bandFor(0)]).toEqual(["medium", "high", "low", "medium", "low"]);
  });
});

describe("surfacing rules", () => {
  const p = toExposurePayload("j1", FIXTURES[2][1]);
  const enabled = { status: "owner_enabled" as const, decisionId: "owner-fixture-decision" };
  it("defaults to not surfaced for every audience", () => {
    expect(DEFAULT_SURFACING).toEqual({ status: "not_surfaced" });
    for (const a of ["visitor", "free", "pro"] as const) expect(visibleFields(p, a)).toMatchObject({ surfaced: false, shown: {} });
    expect(visibleFields(p, "pro", { status: "owner_enabled", decisionId: "" }).surfaced).toBe(false);
  });
  it("once enabled: visitor masked; Free and Pro see ratio, band and label only", () => {
    expect(visibleFields(p, "visitor", enabled)).toMatchObject({ surfaced: false, shown: {} });
    for (const a of ["free", "pro"] as const)
      expect(visibleFields(p, a, enabled).shown).toEqual({ coverageRatio: 0.65, inputConfidence: "medium", label: LABEL });
    expect(JSON.stringify(visibleFields(p, "pro", enabled).shown)).not.toMatch(/factors|fitScore/);
  });
});

describe("negative controls", () => {
  const moduleSrc = readFileSync(join(__dirname, "../coverageConfidenceExposure.ts"), "utf8");
  const doc = readFileSync(join(__dirname, "../../../../docs/proposed/coverage_confidence_schema.md"), "utf8");
  it("the module imports nothing", () => {
    expect(moduleSrc).not.toMatch(/^import |require\(/m);
  });
  it("no module or doc string claims calibration, accuracy or live measurement outside the one honesty block", () => {
    const honesty = /<!-- HONESTY:BEGIN -->[\s\S]*?<!-- HONESTY:END -->/;
    expect(doc).toMatch(honesty);
    // Negations, the label and the named owner gates are allowed; any other use is a claim.
    const allowed = [/not[_ ]calibrated/gi, /calibration from measured data/gi, /\bcalibrated\b(?= against judged or measured data)/gi, ...ROW59_MATRIX.ownerGates.map((g) => new RegExp(g.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"))];
    const strip = (s: string) => allowed.reduce((t, re) => t.replace(re, ""), s);
    const BANNED = /calibrat|accura|probabilit|\bquality\b|precision|measured|verified live|live measure/i;
    expect(strip(doc.replace(honesty, ""))).not.toMatch(BANNED);
    expect(strip(moduleSrc)).not.toMatch(BANNED);
  });
  it("matrix names the owner gates without closing row 59", () => {
    expect(ROW59_MATRIX.closeout).toBe("Partial");
    const gates = ROW59_MATRIX.ownerGates.join(" | ");
    for (const g of ["wiring", "calibration from measured data", "live equivalence"]) expect(gates).toContain(g);
    expect(ROW59_MATRIX).toMatchObject({ claim: "contract_only", evidenceBasis: "fixture-derived" });
  });
});
