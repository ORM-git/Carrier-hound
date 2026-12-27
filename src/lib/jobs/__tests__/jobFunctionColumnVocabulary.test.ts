/**
 * The picker's vocabulary must have a column meaning for every value it can submit.
 *
 * The failure this test exists for is a filter that reports itself as applied and returns nothing (live, 27 Dec 2026:
 * `jobFunctionSection=Design & UX` answered a 200 with zero rows while the pill path answered 25). That looks like
 * "no jobs match", not a bug, so nothing else in CI would have caught it. Here, a picker value with no entry in the
 * tables is a red test, and a mapping that points at a value the column does not hold is a red test too.
 *
 * The target values come from data/job-function-column-vocabulary.json, captured from public.job_function_tags on
 * 27 Dec 2026, so the check is offline and still exact about what production holds.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { EXTRA_CATEGORY_VALUES, JOB_FUNCTION_PANES, JOB_FUNCTION_VALUE_LABELS } from "../jobFunctions";
import {
  CATEGORY_COLUMN_SECTION,
  CATEGORY_COLUMN_VALUES,
  NO_COLUMN_EQUIVALENT,
  SECTION_COLUMN_VALUES,
  SECTION_FALLBACK_CATEGORY,
  columnCategoriesFor,
  columnSectionFor,
  columnSectionForCategoryValue,
} from "../jobFunctionColumnVocabulary";

// Read from disk rather than importing the JSON: the test runs from the repo root, and a JSON import carries a
// module path and a resolveJsonModule assumption the CI type check does not need to be asked about.
const vocabulary = JSON.parse(
  readFileSync(path.resolve(process.cwd(), "data/job-function-column-vocabulary.json"), "utf8"),
) as { captured: string; categories: string[]; sections: string[] };

const columnCategories = new Set(vocabulary.categories);
const columnSections = new Set(vocabulary.sections);
const pickerCategoryValues = Array.from(new Set([...Object.keys(JOB_FUNCTION_VALUE_LABELS), ...EXTRA_CATEGORY_VALUES]));
const pickerSectionNames = Array.from(new Set(JOB_FUNCTION_PANES.flatMap((p) => p.groups.map((g) => g.title))));

describe("job function vocabulary: picker names have a column meaning", () => {
  it("has a non-empty captured column vocabulary to check against", () => {
    expect(columnCategories.size).toBeGreaterThan(10);
    expect(columnSections.size).toBeGreaterThan(50);
    expect(vocabulary.captured).toBe("2026-12-27");
  });

  it("every category value the picker can submit is mapped, or named as having no column equivalent", () => {
    const unmapped = pickerCategoryValues.filter(
      (value) => !CATEGORY_COLUMN_VALUES[value] && !NO_COLUMN_EQUIVALENT[value] && !CATEGORY_COLUMN_SECTION[value],
    );
    expect(unmapped, "picker category values with no column meaning - add them to CATEGORY_COLUMN_VALUES or NO_COLUMN_EQUIVALENT").toEqual([]);
  });

  it("every picker subgroup is mapped, or named as having no column equivalent", () => {
    const unmapped = pickerSectionNames.filter(
      (name) => !SECTION_COLUMN_VALUES[name] && !SECTION_FALLBACK_CATEGORY[name] && !NO_COLUMN_EQUIVALENT[name],
    );
    expect(unmapped, "picker subgroup names with no column meaning - add them to SECTION_COLUMN_VALUES").toEqual([]);
  });

  it("no value is both mapped and declared unmappable", () => {
    const both = Object.keys(NO_COLUMN_EQUIVALENT).filter(
      (value) => CATEGORY_COLUMN_VALUES[value] || SECTION_COLUMN_VALUES[value] || SECTION_FALLBACK_CATEGORY[value],
    );
    expect(both).toEqual([]);
  });

  it("every category mapping points at a category the column holds", () => {
    const bad = Object.entries(CATEGORY_COLUMN_VALUES).flatMap(([value, targets]) =>
      targets.filter((t) => !columnCategories.has(t)).map((t) => `${value} -> ${t}`),
    );
    expect(bad).toEqual([]);
  });

  it("every section mapping points at a section the column holds", () => {
    const bad = Object.entries(SECTION_COLUMN_VALUES)
      .filter(([, v]) => v.section !== null && !columnSections.has(v.section as string))
      .map(([k, v]) => `${k} -> ${v.section}`);
    expect(bad).toEqual([]);
  });

  it("every implied section and every fallback category exists in the column", () => {
    const badSection = Object.entries(CATEGORY_COLUMN_SECTION)
      .filter(([, v]) => v.section !== null && !columnSections.has(v.section as string))
      .map(([k, v]) => `${k} -> ${v.section}`);
    const badCategory = Object.entries(SECTION_FALLBACK_CATEGORY)
      .filter(([, c]) => !columnCategories.has(c))
      .map(([k, c]) => `${k} -> ${c}`);
    expect([...badSection, ...badCategory]).toEqual([]);
  });

  it("every category mapping has a section decision beside it, so a pick cannot be silently over-broadened", () => {
    const missing = Object.keys(CATEGORY_COLUMN_VALUES).filter((value) => !(value in CATEGORY_COLUMN_SECTION));
    expect(missing).toEqual([]);
  });

  it("resolves the live cases the bug report names", () => {
    expect(columnCategoriesFor("design")).toEqual(["Creative & Design"]);
    expect(columnSectionFor("Design & UX")).toBe("UI/UX Design");
    expect(columnSectionFor("Clinical & Practice Operations")).toBe("Clinical & Regulatory");
    expect(columnSectionFor("AI & Data Science")).toBe("Machine Learning & AI");
    expect(columnSectionForCategoryValue("ai")).toBe("Machine Learning & AI");
    expect(columnCategoriesFor("operations")).toEqual(["Production/Manufacturing", "Logistics/Supply Chain"]);
  });
});
