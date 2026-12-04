/**
 * Row 13: every country OPTION the UI offers vs the COVERED list (live jobs per country from the committed row 13
 * matrix, docs/country-coverage-matrix.md, owner export). Offline, read-only. Reports gaps; never fixes them.
 *   npx tsx scripts/check-country-options.ts            prints the table and the gap list
 * The CI gate is src/lib/__tests__/countryOptionsCoverage.test.ts: today's gaps are pinned in
 * scripts/fixtures/country-options-known-gaps.json, so a NEW mismatch fails and a FIXED gap fails until the pin is
 * updated (no silent drift either way).
 * PROPOSED (owner to confirm): a country is "covered" when the matrix shows >= PROPOSED_MIN_LIVE_JOBS live jobs.
 */
import fs from "node:fs";
import { COUNTRY_CODE_TO_NAME, SUPPORTED_COUNTRIES } from "../src/lib/countries";

export const PROPOSED_MIN_LIVE_JOBS = 20; // PROPOSED THRESHOLD - owner decision pending
export const MATRIX = "docs/country-coverage-matrix.md";

export interface Covered { code: string; liveJobs: number; freshest: string }
/** Section 1 rows of the matrix: | CODE | name | boards | companies | scheduled | live jobs | sources | companies | freshest | */
export function parseMatrix(md: string): Map<string, Covered> {
  const sec = md.split(/^## 1\. Matrix by country$/m)[1]?.split(/^## /m)[0] ?? "";
  const out = new Map<string, Covered>();
  for (const line of sec.split("\n")) {
    const c = line.split("|").map((x) => x.trim());
    if (c.length >= 10 && /^[A-Z]{2}$/.test(c[1]) && /^\d+$/.test(c[6])) out.set(c[1], { code: c[1], liveJobs: Number(c[6]), freshest: c[9] });
  }
  return out;
}

const pills = (src: string, after: string, before: string) => {
  const block = src.slice(src.indexOf(after), src.indexOf(before, src.indexOf(after)));
  return Array.from(block.matchAll(/code: "([A-Z]{2})"/g), (m) => m[1]);
};

export interface Surface { id: string; files: string[]; codes: string[]; full: boolean }
/** full: a complete picker (both directions checked). Otherwise a shortcut subset (only offered-but-not-covered). */
export function surfaces(read: (p: string) => string = (p) => fs.readFileSync(p, "utf8")): Surface[] {
  const supported = SUPPORTED_COUNTRIES.map((c) => c.code).filter(Boolean);
  const picker = Array.from(new Set([...supported, ...Object.keys(COUNTRY_CODE_TO_NAME)]));
  const popular = /POPULAR_COUNTRY_CODES = \[([^\]]*)\]/.exec(read("src/components/onboarding/CountryPickerModal.tsx"))?.[1].match(/[A-Z]{2}/g) ?? [];
  return [
    { id: "onboarding picker", files: ["src/components/onboarding/CountryPickerModal.tsx"], codes: picker, full: true },
    { id: "onboarding popular row", files: ["src/components/onboarding/CountryPickerModal.tsx"], codes: popular, full: false },
    { id: "filters dropdown", files: ["src/components/jobs/JobFilterBar.tsx", "src/components/jobs/PhoneVideoFilters.tsx"], codes: supported, full: true },
    { id: "filters drawer pills", files: ["src/components/jobs/AllFiltersDrawer.tsx"], codes: pills(read("src/components/jobs/AllFiltersDrawer.tsx"), 'aria-label="Country"', "].map("), full: false },
    { id: "settings preferences", files: ["src/components/jobs/PreferencesSheet.tsx"], codes: supported, full: true },
  ];
}

export const isCovered = (c: Covered | undefined, min = PROPOSED_MIN_LIVE_JOBS) => !!c && c.liveJobs >= min;

/** Gap ids: "<surface>|offered-not-covered|XX" and "<surface>|covered-not-offered|XX". Sorted. */
export function gaps(surf: Surface[], covered: Map<string, Covered>, min = PROPOSED_MIN_LIVE_JOBS): string[] {
  const out: string[] = [];
  const coveredCodes = Array.from(covered.values()).filter((c) => isCovered(c, min)).map((c) => c.code);
  for (const s of surf) {
    for (const code of s.codes) if (!isCovered(covered.get(code), min)) out.push(`${s.id}|offered-not-covered|${code}`);
    if (s.full) for (const code of coveredCodes) if (!s.codes.includes(code)) out.push(`${s.id}|covered-not-offered|${code}`);
  }
  return out.sort();
}

export function table(surf: Surface[], covered: Map<string, Covered>, min = PROPOSED_MIN_LIVE_JOBS): string {
  const codes = Array.from(new Set([...surf.flatMap((s) => s.codes), ...Array.from(covered.keys())])).sort();
  const rows = codes.map((code) => {
    const c = covered.get(code);
    const offered = surf.filter((s) => s.codes.includes(code)).map((s) => s.id).join(", ") || "none";
    const cov = c ? `${isCovered(c, min) ? "yes" : "no"} (${c.liveJobs} live)` : "no (not in matrix)";
    const src = c ? `${MATRIX} owner export, freshest ${c.freshest}` : `none: ${MATRIX} has no live row`;
    return `| ${code} | ${COUNTRY_CODE_TO_NAME[code] ?? "(not in dictionary)"} | ${offered} | ${cov} | ${src} |`;
  });
  return ["| Country | Name | Offered on | Covered (>= " + min + " live, PROPOSED) | Last known job count source |", "|---|---|---|---|---|", ...rows].join("\n");
}

if (process.argv[1] && /check-country-options\.ts$/.test(process.argv[1])) {
  const s = surfaces();
  const cov = parseMatrix(fs.readFileSync(MATRIX, "utf8"));
  console.log(table(s, cov));
  const g = gaps(s, cov);
  console.log(`\n${g.length} gaps:\n${g.join("\n")}`);
}
