/**
 * The filter strip may only show filters the server actually applied (30 Dec 2026).
 *
 * Measured on a signed-in Pro account: `yearsBands=8+` answered `x-cm-relaxed: slow_search` with two rows at "3+ yrs",
 * and the strip showed the reader's own filter over them. The rule these cells hold is narrower than "hide what
 * relaxed": a token this map does not know clears NOTHING, and an answer that says nothing about relaxations shows the
 * reader's own filters. Hiding a filter the server did apply would be a worse bug than the one being fixed.
 *
 * Offline: no database, no network.
 * Run: node --experimental-strip-types scripts/test-applied-filters.ts
 */
import { appliedFiltersFor } from "../src/lib/jobs/appliedFilters";
import type { JobFilterValues } from "../src/components/jobs/JobFilterBar";

let failures = 0;
let checks = 0;
function check(name: string, ok: boolean, detail?: string) {
  checks += 1;
  if (ok) return;
  failures += 1;
  console.error(`✗ ${name}${detail ? `\n    ${detail}` : ""}`);
}

const base: JobFilterValues = {
  countryCode: "IN",
  location: "",
  category: "engineering",
  level: "senior",
  jobType: "full-time",
  workModel: "remote",
  datePosted: "24h",
  salaryMin: "1800000",
  experience: "3-5",
  sort: "match",
};

// The rule that keeps the fix from becoming a new bug.
check("no relaxations -> null (the strip keeps the reader's own filters)", appliedFiltersFor(base, null) === null);
check("an empty list -> null", appliedFiltersFor(base, []) === null);
check("a token this map does not know clears nothing", appliedFiltersFor(base, ["slow_search"]) === null, JSON.stringify(appliedFiltersFor(base, ["slow_search"])));
check("an unknown token beside a known one only clears the known one", (() => {
  const out = appliedFiltersFor(base, ["slow_search", "date"]);
  return out !== null && out.datePosted === "" && out.level === "senior" && out.countryCode === "IN";
})());

// Each mapped relaxation clears the field the strip would otherwise chip.
const clears: Array<[string, keyof JobFilterValues]> = [
  ["date", "datePosted"],
  ["salary", "salaryMin"],
  ["seniority", "level"],
  ["work_model", "workModel"],
  ["job_type", "jobType"],
  ["place", "location"],
  ["other_countries", "countryCode"],
];
// Read through the field's own key rather than casting the object: a cast here would stop the compiler seeing the type
// of the value being compared, which is how the source's cast hid a number field taking an empty string.
const valueOf = (filters: JobFilterValues, field: keyof JobFilterValues): unknown => filters[field];
for (const [token, field] of clears) {
  const out = appliedFiltersFor(base, [token]);
  check(`"${token}" clears ${String(field)}`, out !== null && valueOf(out, field) === "", JSON.stringify(out));
}

// place carries the city; the country beside it is a second field, and the strip shows both.
const placed = appliedFiltersFor({ ...base, location: "Bengaluru" }, ["place"]);
check("place clears the city and the country", placed !== null && placed.location === "" && placed.countryCode === "", JSON.stringify(placed));

// Several rungs at once are named together, and each one goes.
const many = appliedFiltersFor(base, ["date", "work_model"]);
check("two rungs clear both fields", many !== null && many.datePosted === "" && many.workModel === "" && many.level === "senior");

// Nothing to clear is not a change: a relaxation for a filter the reader never set must not blank the strip.
const nothingSet = appliedFiltersFor({ ...base, datePosted: "" }, ["date"]);
check("a rung for a filter the reader never set changes nothing", nothingSet === null, JSON.stringify(nothingSet));

// The fields are not one type. A single guessed empty value put "" where a number belongs and blanked an object the
// bar cannot read, and neither shows up in a cell that only exercises a string field - so these two do.
const numericSalary = appliedFiltersFor({ ...base, salaryMin: 1800000 }, ["salary"]);
check("a numeric salary clears to unset, not to a number", numericSalary !== null && numericSalary.salaryMin === "", JSON.stringify(numericSalary));

const years = appliedFiltersFor({ ...base, requiredYears: { mode: "range", min: 8 } } as JobFilterValues, ["experience"]);
check("requiredYears clears to inherit, not to an empty string", years !== null && typeof years.requiredYears === "object" && years.requiredYears?.mode === "inherit" && years.experience === "", JSON.stringify(years));

// The reader's other filters survive untouched.
const one = appliedFiltersFor(base, ["date"])!;
check("the other filters are untouched", one.level === "senior" && one.jobType === "full-time" && one.countryCode === "IN" && one.sort === "match");

console.log(`\n${checks - failures} passed, ${failures} failed`);
if (failures > 0) process.exit(1);
