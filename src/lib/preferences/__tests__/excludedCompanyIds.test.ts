import { describe, expect, it } from "vitest";
import {
  EXCLUDED_COMPANY_IDS_PARAM,
  applyExcludedCompanyIds,
  excludedCompanyIdsExpression,
  parseExcludedCompanyIds,
} from "@/lib/preferences/feedConstraints";

// A saved exclusion by name stops matching the day the company renames itself. The API therefore also accepts ids.
// These are the two properties that matter: a malformed list can never widen the feed, and a row with no company
// (NULL company_id) is KEPT - a bare NOT IN against NULL would drop every row without a company.
const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const params = (raw: string | null) => {
  const p = new URLSearchParams();
  if (raw !== null) p.set(EXCLUDED_COMPANY_IDS_PARAM, raw);
  return p;
};

describe("exclude companies by id", () => {
  it("absent means no filter", () => {
    expect(parseExcludedCompanyIds(params(null))).toEqual({ ok: true, ids: [] });
  });

  it("accepts a strict JSON array of uuids, de-duplicated and lowercased", () => {
    expect(parseExcludedCompanyIds(params(JSON.stringify([A, B.toUpperCase(), A])))).toEqual({ ok: true, ids: [A, B] });
  });

  it("rejects anything else: not a 400-shaped widening", () => {
    for (const bad of [JSON.stringify("abc"), JSON.stringify([1]), JSON.stringify(["not-a-uuid"]), "not-json", JSON.stringify(Array(51).fill(A))]) {
      expect(parseExcludedCompanyIds(params(bad))).toEqual({ ok: false });
    }
  });

  it("the expression keeps rows with no company and drops only the listed ids", () => {
    expect(excludedCompanyIdsExpression([A, B])).toBe(`company_id.is.null,company_id.not.in.(${A},${B})`);
    expect(excludedCompanyIdsExpression([])).toBeNull();
  });

  it("applies through the query's or(), and does nothing for an empty list", () => {
    const calls: string[] = [];
    const q = { or: (e: string) => (calls.push(e), q) };
    applyExcludedCompanyIds(q, [A]);
    expect(calls).toEqual([`company_id.is.null,company_id.not.in.(${A})`]);
    applyExcludedCompanyIds(q, []);
    expect(calls.length).toBe(1);
  });
});
