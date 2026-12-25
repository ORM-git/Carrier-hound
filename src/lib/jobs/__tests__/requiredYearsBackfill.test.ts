/**
 * The backfill's per-row decisions: which source may answer, what provenance may be written, and where the two
 * sources disagree.
 *
 * These are the rules that keep the pass from writing a number it cannot support, so they are tested here rather than
 * exercised only through a database run.
 */
import { describe, it, expect } from "vitest";
import {
  answerFor,
  conflictsOnYears,
  disagreement,
  foreignProvenance,
  jsonbBounds,
  textBounds,
} from "../requiredYearsBackfill";

const contract = (years: { min?: number | null; max?: number | null }, extra: Record<string, unknown> = {}) => ({
  contractVersion: "seniority-experience-v1",
  level: { value: "senior", evidence: { provenance: "title_keyword", signal: "title:senior" } },
  years: { min: years.min ?? null, max: years.max ?? null, evidence: [] },
  unknown: [],
  conflicts: [],
  ...extra,
});

describe("jsonbBounds", () => {
  it("reads the pair the ingest already wrote", () => {
    expect(jsonbBounds({ seniority_experience: contract({ min: 3, max: 5 }) })).toEqual({ min: 3, max: 5 });
  });

  it("answers null when the contract states nothing", () => {
    expect(jsonbBounds({ seniority_experience: contract({}) })).toBeNull();
  });

  it("answers null for a pair the contract called contradictory", () => {
    const contradictory = contract({}, { conflicts: [{ field: "years", reason: "min > max", min: 8, max: 3 }] });
    expect(conflictsOnYears(contradictory as never)).toBe(true);
    expect(jsonbBounds({ seniority_experience: contradictory })).toBeNull();
  });

  it("answers null for a contract of another version", () => {
    expect(jsonbBounds({ seniority_experience: { ...contract({ min: 2 }), contractVersion: "seniority-experience-v0" } })).toBeNull();
  });

  it("answers null when there is no contract at all", () => {
    expect(jsonbBounds({ seniority_experience: null })).toBeNull();
    expect(jsonbBounds({})).toBeNull();
  });
});

describe("textBounds", () => {
  it("reads an explicit statement from the body", () => {
    expect(textBounds({ description: "2-4 years of experience with React" })).toEqual({ min: 2, max: 4 });
  });

  it("answers null for a body that states nothing", () => {
    expect(textBounds({ description: "We are a fast-growing team building developer tools." })).toBeNull();
    expect(textBounds({ description: null })).toBeNull();
  });
});

describe("provenance", () => {
  it("refuses a row whose bound came from somewhere else", () => {
    expect(foreignProvenance({ experience_years_source: "ats" }, "jsonb")).toBe(true);
    expect(foreignProvenance({ experience_years_source: "ats" }, "text")).toBe(true);
    expect(foreignProvenance({ experience_years_source: "ats" }, "compare")).toBe(true);
  });

  it("allows its own provenance and an empty one", () => {
    expect(foreignProvenance({ experience_years_source: "seniority_experience" }, "jsonb")).toBe(false);
    expect(foreignProvenance({ experience_years_source: "seniority_experience" }, "text")).toBe(true);
    expect(foreignProvenance({ experience_years_source: null }, "text")).toBe(false);
  });
});

describe("answerFor", () => {
  const row = { id: "a", description: "3+ years of experience", seniority_experience: contract({ min: 5 }), experience_years_source: null };

  it("jsonb mode writes the contract's value and stamps it as such", () => {
    expect(answerFor(row, "jsonb")).toEqual({ bounds: { min: 5, max: null }, source: "seniority_experience" });
  });

  it("text mode writes the body's value and stamps it as such", () => {
    expect(answerFor(row, "text")).toEqual({ bounds: { min: 3, max: null }, source: "description" });
  });

  it("compare prefers the contract-tested extractor", () => {
    expect(answerFor(row, "compare")).toEqual({ bounds: { min: 3, max: null }, source: "description" });
  });

  it("writes nothing when neither source states years", () => {
    const silent = { id: "b", description: "A great place to work.", seniority_experience: contract({}), experience_years_source: null };
    expect(answerFor(silent, "jsonb")).toBeNull();
    expect(answerFor(silent, "text")).toBeNull();
    expect(answerFor(silent, "compare")).toBeNull();
  });
});

describe("disagreement", () => {
  it("counts the four outcomes the compare wave reports", () => {
    expect(disagreement({ description: "3+ years of experience", seniority_experience: contract({ min: 5 }) })).toBe("disagree");
    expect(disagreement({ description: "3+ years of experience", seniority_experience: contract({ min: 3 }) })).toBe("agree");
    expect(disagreement({ description: "No requirement stated.", seniority_experience: contract({ min: 5 }) })).toBe("only_jsonb");
    expect(disagreement({ description: "3+ years of experience", seniority_experience: contract({}) })).toBe("only_text");
    expect(disagreement({ description: "Nothing here.", seniority_experience: contract({}) })).toBe("neither");
  });
});
