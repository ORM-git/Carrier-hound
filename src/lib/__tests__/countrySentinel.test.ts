// The remote-anywhere sentinel: it is a country code in the data and never a country in the UI.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  COUNTRY_CODE_TO_NAME,
  COUNTRY_REMOTE_ANYWHERE_CODE,
  SUPPORTED_COUNTRIES,
  displayCountry,
  displayCountryCode,
  getCountryName,
  isRemoteAnywhereCode,
} from "@/lib/countries";
import { isJobEligible } from "@/lib/jobs/eligibility";

describe("the sentinel value", () => {
  it("is XX, the ISO user-assigned code, so it can never collide with a real country", () => {
    expect(COUNTRY_REMOTE_ANYWHERE_CODE).toBe("XX");
    expect(isRemoteAnywhereCode("XX")).toBe(true);
    expect(isRemoteAnywhereCode(" xx ")).toBe(true);
    for (const c of ["IN", "US", "", null, undefined, "X", "XXX"]) expect(isRemoteAnywhereCode(c as any)).toBe(false);
  });
});

describe("it is never a country", () => {
  it("has no display name", () => {
    expect(COUNTRY_CODE_TO_NAME[COUNTRY_REMOTE_ANYWHERE_CODE]).toBeUndefined();
    expect(getCountryName("XX")).toBeNull();
    expect(getCountryName("xx")).toBeNull();
  });

  it("is not in the pickers' country list", () => {
    expect(SUPPORTED_COUNTRIES.some((c) => c.code === COUNTRY_REMOTE_ANYWHERE_CODE)).toBe(false);
    expect(SUPPORTED_COUNTRIES.map((c) => c.code)).not.toContain("XX");
  });

  it("renders as nothing, never as a code", () => {
    expect(displayCountryCode("XX")).toBe("");
    expect(displayCountry("XX", null)).toBe("");
    expect(displayCountry("XX", "")).toBe("");
    expect(displayCountry("xx", undefined)).toBe("");
  });

  it("leaves real countries and country text alone", () => {
    expect(displayCountryCode("in")).toBe("IN");
    expect(displayCountry("IN", "India")).toBe("IN");
    expect(displayCountry(null, "India")).toBe("India");
    expect(displayCountry(undefined, "Remote")).toBe("Remote");
  });
});

describe("eligibility treats the sentinel as no country", () => {
  const base = { id: "j1", title: "Engineer", company: "Acme", location: "Remote", remote: true, remote_scope: "", remote_eligibility: "" };
  it("a remote-anywhere job is eligible for an India-only user", () => {
    expect(isJobEligible({ ...base, country_code: COUNTRY_REMOTE_ANYWHERE_CODE } as any, ["India"])).toBe(true);
    expect(isJobEligible({ ...base, country_code: COUNTRY_REMOTE_ANYWHERE_CODE } as any, ["IN"])).toBe(true);
  });
  it("a job with a real country code is not widened the same way", () => {
    expect(isJobEligible({ ...base, country_code: "US" } as any, ["India"])).toBe(false);
  });
});

describe("no display path builds a country string by hand", () => {
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
  const isTest = (rel: string) => rel.includes("__tests__") || /\.(test|spec)\.tsx?$/.test(rel);
  const walk = (dir: string, out: string[] = []): string[] => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === "node_modules" || e.name === ".next") continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full, out);
      else if (/\.(ts|tsx)$/.test(e.name)) out.push(full);
    }
    return out;
  };

  /** Not a display path: eligibility normalises a country for comparison, and excludes the sentinel explicitly. */
  const ALLOWED = new Set(["src/lib/jobs/eligibility.ts"]);

  it("nothing under src/ renders country_code || country || '' any more", () => {
    const offenders: string[] = [];
    for (const abs of walk(path.join(ROOT, "src"))) {
      const rel = path.relative(ROOT, abs).split(path.sep).join("/");
      if (isTest(rel) || ALLOWED.has(rel)) continue;
      const text = fs.readFileSync(abs, "utf8");
      for (const m of Array.from(text.matchAll(/\b\w+\.country_code \|\| \w+\.country\b/g))) {
        offenders.push(`${rel}:${text.slice(0, m.index ?? 0).split("\n").length}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
