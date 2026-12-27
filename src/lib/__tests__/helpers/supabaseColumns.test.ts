/**
 * Row 242 (20 Dec 2026): a test double that answers any query cannot fail, so the code it guards is unguarded. The
 * fake client used by the onboarding and resume suites returned data for any `.select()`, so a column the real schema
 * does not have read exactly like one that does - which is how the wrong-column select behind row 144 stayed green
 * from the day it was written until it was found by hand.
 *
 * These cells are the guard's own proof. The suites that adopt it inherit the check; this file is what says the check
 * actually rejects something, so the guard cannot become the next thing that cannot fail.
 */
import { describe, expect, it } from "vitest";
import { columnsInSelect, selectColumnsError, TABLE_COLUMNS } from "@/lib/__tests__/helpers/supabaseColumns";

describe("the column guard a fake client checks its selects against", () => {
  it("rejects a column the table does not have, and names it", () => {
    const error = selectColumnsError("onboarding_resume_profiles", "parse_status, profile, updated_at");
    expect(error).not.toBeNull();
    expect(error?.code).toBe("42703");
    expect(error?.message).toContain("onboarding_resume_profiles.updated_at");
  });

  it("accepts a select of columns the table has", () => {
    expect(selectColumnsError("onboarding_resume_profiles", "parse_status, profile, parsed_at")).toBeNull();
    expect(selectColumnsError("candidate_profiles", "confirmed_at, updated_at")).toBeNull();
    expect(selectColumnsError("onboarding_resume_uploads", "storage_path")).toBeNull();
  });

  it("knows the difference between the two tables' timestamps", () => {
    // The pair that caused the bug: parsed_at exists only on the parse row, updated_at only on the candidate row.
    expect(selectColumnsError("onboarding_resume_profiles", "parsed_at")).toBeNull();
    expect(selectColumnsError("onboarding_resume_profiles", "updated_at")).not.toBeNull();
    expect(selectColumnsError("candidate_profiles", "parsed_at")).not.toBeNull();
  });

  it("allows a star, an embedded resource and a cast, which name no plain column", () => {
    expect(selectColumnsError("candidate_profiles", "*")).toBeNull();
    expect(selectColumnsError("candidate_profiles", "skills, companies(name)")).toBeNull();
    expect(selectColumnsError("candidate_profiles", "name::text")).toBeNull();
  });

  it("says nothing about a table it does not know, so an unrelated fake is not made to fail", () => {
    expect(selectColumnsError("jobs", "not_a_column")).toBeNull();
  });

  it("splits a select list the way PostgREST reads it", () => {
    expect(columnsInSelect("a, b ,c")).toEqual(["a", "b", "c"]);
    expect(columnsInSelect("*")).toEqual([]);
    expect(columnsInSelect("skills, companies(name)")).toEqual(["skills"]);
  });

  it("carries the column set of every table whose readers are faked", () => {
    expect(Object.keys(TABLE_COLUMNS).sort()).toEqual([
      "candidate_profiles",
      "onboarding_resume_profiles",
      "onboarding_resume_uploads",
    ]);
  });
});
