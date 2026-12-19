import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { withLockedFields, lockLocationSalaryEnabled } from "../lockedFields";

const job = { id: "j1", location: "Berlin, Germany", salary: "$100k", salary_display: "$100k", salary_original: "$100k", country: "DE", remote: true, remoteScope: "eu" };

describe("withLockedFields", () => {
  it("flag off: the same object, any audience", () => {
    expect(withLockedFields(job, false, false)).toBe(job);
    expect(withLockedFields(job, false, true)).toBe(job);
  });
  it("flag on, non-paid: no real location or salary in the JSON, country/remote untouched", () => {
    const out = withLockedFields(job, true, false);
    const json = JSON.stringify(out);
    expect(json).not.toContain("Berlin");
    expect(json).not.toContain("100k");
    expect(out).toMatchObject({ location: "", salary: "", salary_display: null, salary_original: null, comp_masked: true, country: "DE", remote: true, remoteScope: "eu" });
  });
  it("flag on, Pro: real values, comp_masked false", () => {
    expect(withLockedFields(job, true, true)).toEqual({ ...job, comp_masked: false });
  });
  it("flag is strict true", () => {
    expect(lockLocationSalaryEnabled("true")).toBe(true);
    for (const v of [undefined, null, "", "1", "TRUE", "false"]) expect(lockLocationSalaryEnabled(v as any)).toBe(false);
  });
});

describe("route wiring pins", () => {
  const search = readFileSync("src/app/api/jobs/search/route.ts", "utf8");
  const rec = readFileSync("src/app/api/jobs/recommended/route.ts", "utf8");
  it("search: single, Pro list and guest/Free list all go through withLockedFields", () => {
    expect(search.match(/withLockedFields\(/g)!.length).toBe(3);
  });
  it("recommended: every row builder goes through withLockedFields", () => {
    // Three sites, named so the number can be checked rather than trusted:
    //   route.ts  the Pro row mapping
    //   route.ts  the non-Pro row mapping
    //   src/lib/jobs/deadlineFallback.ts  the deadline fallback, which built its rows directly until 19 Dec and
    //                                     served a guest the real city on the one answer a slow request gets. It
    //                                     moved out of the route on 19 Dec (a route file may export only its
    //                                     handlers), so the guard follows the call rather than counting one less.
    // A count alone only fails when the total changes, so a fourth row builder added without the lock would keep
    // this at the same number and pass. If you add one, add it here with its line, and raise the number.
    expect(rec.match(/withLockedFields\(/g)!.length).toBe(2);
    const fallback = readFileSync("src/lib/jobs/deadlineFallback.ts", "utf8");
    expect(fallback.match(/withLockedFields\(/g)!.length).toBe(1);
  });
  it("netlify twin: single, Pro list and guest/Free list go through withLockedFields, flag read from process.env", () => {
    const n = readFileSync("netlify/functions/jobs-search.ts", "utf8");
    expect(n.match(/withLockedFields\(/g)!.length).toBe(3);
    expect(n).toContain("lockLocationSalaryEnabled(process.env[LOCK_LOCATION_SALARY_FLAG])");
  });
  it("no cache can store a locked body: the fields the lock rewrites are per-user", () => {
    // The guest response cache (whose key carried "+lock") is retired, so the rule moves to the surviving cache:
    // it stores raw pre-format rows and refuses any entry holding a field the lock rewrites, which is why a
    // masked body can never be served to a paid reader.
    const cache = readFileSync("src/lib/cache/sharedResponseCache.ts", "utf8");
    for (const field of ["salary_display", "salary_original", "matchScore"]) expect(cache).toContain(`"${field}"`);
  });
});
