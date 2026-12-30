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
import { explicitCountryConstraint, explicitCountryExclusion } from "@/lib/countries";
import { workModelExclusionClause, workModelOrClause } from "@/lib/jobs/jobFilters";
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

/**
 * The two dimensions whose complement is not built by `negateClause` at the call site.
 *
 * The country rung takes its exclusion from countries.ts and the work-model rung from jobFilters.ts, so a cell that
 * only exercises `negateClause` cannot see whether those two callers asked for the NULL arms at all. Each row below is
 * evaluated against the production clause pair, which is the only pair the feed ever runs.
 *
 * Country is the dimension this matters for: `jobs.country_code` is nullable (no NOT NULL, no default), and
 * `country_code.not.in.(...)` is UNKNOWN on a NULL exactly as the positive in-list is - so without the arm the row is
 * in neither set. Work model is the same defect one level in: its or-list reads `remote` and `remote_scope`, both
 * nullable, and the `is.null` leaves inside it must keep their own complements (see the leaf cell below).
 */
type ProductionPair = {
  dimension: string;
  strict: string;
  complement: string | null;
  rows: Array<{ label: string; row: Record<string, any> }>;
};

const PRODUCTION: ProductionPair[] = [
  {
    dimension: "work_model",
    strict: workModelOrClause("remote") as string,
    complement: workModelExclusionClause(false, "remote"),
    rows: [
      { label: "a remote row", row: { id: "w1", remote: true, location: "Remote - US", remote_scope: "remote" } },
      { label: "an on-site row", row: { id: "w2", remote: false, location: "New York", remote_scope: "onsite" } },
      { label: "a NULL remote flag", row: { id: "w3", remote: null, location: "New York", remote_scope: null } },
    ],
  },
];

describe("the complements the two hand-written dimensions actually ship", () => {
  for (const c of PRODUCTION) {
    describe(c.dimension, () => {
      it("composes a complement at all", () => {
        expect(c.complement, `${c.dimension}: no complement means the rung reads as it did before`).not.toBeNull();
      });
      for (const { label, row } of c.rows) {
        it(`${label} lands in exactly one of strict and its rung`, () => {
          const strict = served(c.strict, row);
          const rung = served(c.complement as string, row);
          expect(strict && rung, `${c.dimension} / ${label}: served twice - once by the strict read and once by the rung`).toBe(false);
          expect(strict || rung, `${c.dimension} / ${label}: served by neither - in the strict set nor in the rung`).toBe(true);
        });
      }
    });
  }
});

describe("a leaf that already asks `is null`", () => {
  it("gets no NULL arm, because the arm makes the complement a tautology", () => {
    // The work-model clause carries two of these leaves. Their complement is `not.is.null`, which is already complete;
    // OR-ing `is.null` back in admits EVERY row, so the rung would re-serve rows the strict read already served - the
    // mirror of the stranding bug, and invisible to a union check.
    const strict = "and(location.is.null,remote_scope.neq.hybrid)";
    const complement = negateClause(strict, () => true);
    const row = { location: null, remote_scope: "onsite" };
    expect(served(strict, row), "fixture: the strict clause does not serve the row").toBe(true);
    expect(served(complement as string, row), "the row is in both sets: the rung re-serves a strict row").toBe(false);
  });
});

/**
 * Country, evaluated against the PRODUCTION strict pair rather than a typed one.
 *
 * The first version of this cell typed the strict half as `country_code.in.(IN,XX)`. The production clause for an
 * explicit pick also carries the 29 Dec remote arm - `and(remote.eq.true, or(country_code.is.null,
 * country_code.in.(XX)))` - because a remote row that names no country is remote anywhere and belongs in every country
 * search. Typing the clause by hand hid that arm, and with it the fact that a NULL-country REMOTE row was already in
 * the strict set: a NULL arm on the complement then serves it twice instead of rescuing it.
 *
 * So the strict half comes from `explicitCountryConstraint`, and the rung half is the complement AND the rung's own
 * `worldwideOnly` scope (route.ts: `remote.eq.true` and `or(remote_scope.eq.worldwide, remote_eligibility.eq.worldwide)`),
 * because a row outside that scope is not a row this rung can serve at all - the honest claim is about the rung's reach,
 * not about the corpus.
 */
describe("country: the production pair, with the rung's own scope", () => {
  const constraint = explicitCountryConstraint(["IN"], "India", true);
  const strictExpr = constraint.kind === "or" ? constraint.expr : `country_code.eq.${constraint.code}`;
  const complement = explicitCountryExclusion(["IN"], "India", true);
  const RUNG_SCOPE = "and(remote.eq.true,or(remote_scope.eq.worldwide,remote_eligibility.eq.worldwide))";
  const inScope = (row: Record<string, any>) => served(RUNG_SCOPE, row);
  const rows = [
    { label: "the reader's own country, not worldwide", row: { id: "s1", country_code: "IN", remote: true, remote_scope: "remote", remote_eligibility: "country" } },
    { label: "another country, worldwide", row: { id: "s2", country_code: "DE", remote: true, remote_scope: "worldwide", remote_eligibility: "worldwide" } },
    // The row the typed clause could not see: no country, but remote, so the strict remote arm already serves it.
    { label: "a NULL country_code that is remote", row: { id: "s3", country_code: null, remote: true, remote_scope: "worldwide", remote_eligibility: "worldwide" } },
    // No country and not remote: outside this rung's reach by construction, so it is not a coverage failure here.
    { label: "a NULL country_code that is on site", row: { id: "s4", country_code: null, remote: false, remote_scope: "onsite", remote_eligibility: "country" } },
  ];

  it("composes both halves at all", () => {
    expect(complement, "no complement means the rung reads as it did before").not.toBeNull();
    expect(strictExpr).toContain("remote.eq.true");
  });

  for (const { label, row } of rows) {
    it(`${label} is served by the strict read or by the rung, never by both`, () => {
      const strict = served(strictExpr, row);
      const rung = served(`and(${complement},${RUNG_SCOPE})`, row);
      expect(strict && rung, `country / ${label}: served twice - the strict read already had it and the rung adds it again`).toBe(false);
      if (inScope(row)) {
        expect(strict || rung, `country / ${label}: inside the rung's reach and served by neither`).toBe(true);
      }
    });
  }

  it("the NULL-country row the rung can reach is already strict-served, so no arm is owed on this rung", () => {
    // The measurement that settles where the arm belongs: the remote NULL-country row is in the strict set, and the
    // on-site one cannot pass the rung's `remote.eq.true` scope. An arm here can only double-serve.
    const remote = rows.find((r) => r.label === "a NULL country_code that is remote")!.row;
    expect(served(strictExpr, remote), "the strict remote arm does not serve a remote row with no country").toBe(true);
    const onsite = rows.find((r) => r.label === "a NULL country_code that is on site")!.row;
    expect(inScope(onsite), "an on-site row is inside the worldwide rung's scope").toBe(false);
  });
});

describe("country: the one branch that keeps the arm", () => {
  it("admits a NULL country_code where the strict read is a bare equality", () => {
    // The fallback branch of explicitCountryConstraint: the pick resolves to no country name, so the strict read is
    // `country_code.eq.<RAW>` and carries no remote arm. Here a remote row with no country is in neither set without
    // the arm, and the rung's `remote.eq.true` scope admits it - so this is the branch the arm belongs on, and the only
    // one. Every other branch complements a clause that already serves that row.
    const constraint = explicitCountryConstraint(["ZZ"], "Atlantis", true);
    expect(constraint.kind, "fixture: this pick must resolve to the equality form").toBe("eq");
    const strict = `country_code.eq.${(constraint as { code: string }).code}`;
    const complement = explicitCountryExclusion(["ZZ"], "Atlantis", true);
    expect(complement, "the equality fallback lost its NULL arm").toContain("country_code.is.null");
    for (const { label, row } of [
      { label: "the picked code", row: { country_code: "ATLANTIS" } },
      { label: "another code", row: { country_code: "DE" } },
      { label: "no country at all", row: { country_code: null } },
    ]) {
      const s = served(strict, row);
      const g = served(complement as string, row);
      expect(s && g, `country fallback / ${label}: served twice`).toBe(false);
      expect(s || g, `country fallback / ${label}: served by neither`).toBe(true);
    }
  });
});
