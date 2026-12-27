/**
 * A row with a NULL in the column a rung relaxes was served by nobody.
 *
 * The ladder's rungs are "matches the relaxed filter AND does not match the strict one", and the complement is produced
 * generically by negateClause. In SQL, `col NOT ILIKE x` is UNKNOWN when the column is NULL, so a row whose job_type,
 * category, experience or job_function column is NULL failed the strict read AND failed its complement - in neither set,
 * in every rung at once, invisible to every reader whatever they filtered on. The date dimension already wrote its own
 * NULL-aware complement by hand; this is the same rule applied to every leaf.
 *
 * What is asserted here, per dimension and not once: the strict set and its complement rung together cover every row,
 * and each row lands in EXACTLY ONE of the two. "In neither" and "in both" are different bugs - a union check catches
 * only the first - so each row is asserted against both sets separately.
 *
 * Location is deliberately absent: it is not a ladder dimension. The place rung clears the location filter rather than
 * negating a strict location clause (StrictDimension in the recommended route has no "location"), so a NULL location is
 * already served by that rung and no complement can strand it.
 */
import { describe, expect, it } from "vitest";
import { negateClause } from "@/lib/jobs/clauseNegation";
import { matchesPostgrestOr } from "@/lib/jobs/__tests__/postgrestLogicTree";

/** How the route asks a read: the clause (or its complement) as the argument of `.or()`. */
const served = (clause: string, row: Record<string, any>) => matchesPostgrestOr(clause, row) === true;

type Case = {
  dimension: string;
  /** The strict clause the route builds for this dimension, in one of its real shapes. */
  strict: string;
  rows: Array<{ label: string; row: Record<string, any> }>;
};

const CASES: Case[] = [
  {
    dimension: "job_type",
    strict: "job_type.in.(full-time,contract)",
    rows: [
      { label: "the value the reader asked for", row: { id: "a", job_type: "full-time" } },
      { label: "another value", row: { id: "b", job_type: "internship" } },
      // The bug: not served by strict, and not served by the bare complement either.
      { label: "a NULL job_type", row: { id: "c", job_type: null } },
    ],
  },
  {
    dimension: "category",
    strict: "category.ilike.%engineer%,title.ilike.%engineer%",
    rows: [
      { label: "a matching category", row: { id: "d", category: "engineering", title: "Designer" } },
      { label: "a matching title only", row: { id: "e", category: "sales", title: "Engineer" } },
      { label: "neither", row: { id: "f", category: "sales", title: "Account Executive" } },
      { label: "a NULL category with a matching title", row: { id: "g", category: null, title: "Engineer" } },
      // Both nullable columns NULL: the shape the bug stranded.
      { label: "a NULL category and a NULL title", row: { id: "h", category: null, title: null } },
    ],
  },
  {
    dimension: "seniority",
    strict: "or(experience.ilike.%senior%,title.ilike.%senior%)",
    rows: [
      { label: "a matching experience", row: { id: "i", experience: "Senior", title: "Designer" } },
      { label: "a matching title", row: { id: "j", experience: "Junior", title: "Senior Engineer" } },
      { label: "neither", row: { id: "k", experience: "Junior", title: "Designer" } },
      { label: "a NULL experience", row: { id: "l", experience: null, title: "Designer" } },
      { label: "a NULL experience and a NULL title", row: { id: "m", experience: null, title: null } },
    ],
  },
  {
    dimension: "job_function",
    strict: "and(job_function_section.in.(engineering),job_function_category.in.(engineering))",
    rows: [
      { label: "both columns matching", row: { id: "n", job_function_section: "engineering", job_function_category: "engineering" } },
      { label: "one column matching", row: { id: "o", job_function_section: "engineering", job_function_category: "sales" } },
      { label: "neither matching", row: { id: "p", job_function_section: "sales", job_function_category: "sales" } },
      { label: "a NULL section", row: { id: "q", job_function_section: null, job_function_category: "sales" } },
      { label: "both columns NULL", row: { id: "r", job_function_section: null, job_function_category: null } },
    ],
  },
];

describe("a rung's complement covers the rows its strict clause does not serve", () => {
  for (const c of CASES) {
    describe(c.dimension, () => {
      const complement = negateClause(c.strict, () => true);

      it("composes a complement at all", () => {
        expect(complement, `${c.dimension}: no complement means the rung reads as it did before`).not.toBeNull();
      });

      for (const { label, row } of c.rows) {
        it(`${label} lands in exactly one of strict and its rung`, () => {
          const strict = served(c.strict, row);
          const rung = served(complement as string, row);
          // Two separate assertions on purpose: a union check passes while a row is in both sets.
          expect(strict && rung, `${c.dimension} / ${label}: served twice - once by the strict read and once by the rung`).toBe(false);
          expect(strict || rung, `${c.dimension} / ${label}: served by neither - in the strict set nor in the rung`).toBe(true);
        });
      }

      it("puts a row the strict read does not serve, with a NULL in the relaxed column, in the rung", () => {
        // Only the rows the strict read does not serve: a NULL category with a matching title is served by strict
        // (the title bridge admits it), so it belongs to the strict set and not here - the bug is the other shape.
        const stranded = c.rows.filter((r) => Object.values(r.row).some((v) => v === null) && !served(c.strict, r.row));
        expect(stranded.length, `${c.dimension}: no NULL row this clause does not serve, so the case is not exercised`).toBeGreaterThan(0);
        for (const r of stranded) {
          expect(served(complement as string, r.row), `${c.dimension} / ${r.label}: the NULL row is in neither set`).toBe(true);
        }
      });
    });
  }

  it("leaves a complement without NULL arms exactly as it was", () => {
    // No nullable column named: the bare `not` complement, which is what the country and work-model dimensions' own
    // hand-written exclusions and every caller that does not pass a predicate still get.
    expect(negateClause("job_type.in.(full-time,contract)")).toBe("job_type.not.in.(full-time,contract)");
  });
});
