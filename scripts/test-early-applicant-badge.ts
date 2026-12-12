/**
 * Early applicant pill: guard on the rule and on the inputs the pill is fed.
 *
 * The rule changed on purpose: the pill used to read posted_at plus a dead applicant-count branch, and now reads
 * arrival only (jobs.first_seen_at) inside a 24-hour window. Everything below pins the new rule, and pins that every
 * surface which builds a card's job actually carries the arrival field, so a route that rebuilds a job by hand cannot
 * silently drop it and leave the pill unable to fire.
 *
 * Run: npx tsx scripts/test-early-applicant-badge.ts
 * Negative control: npx tsx scripts/test-early-applicant-badge.ts --negative-control   (must exit 1)
 */
import * as fs from "fs";
import * as path from "path";
import { isEarlyApplicant, getJobAgeInHours, EARLY_APPLICANT_ARRIVAL_HOURS } from "../src/lib/jobs/service";

const isNegativeControl = process.argv.includes("--negative-control");
const ROOT = path.resolve(__dirname, "..");

const failures: string[] = [];
let passed = 0;
function expect(name: string, cond: boolean) {
  if (cond) { passed++; return; }
  failures.push(name);
}

const now = Date.now();
const hoursAgoIso = (h: number) => new Date(now - h * 3600 * 1000).toISOString();

// Negative control flips the two expectations the rule is built from, so the same assertions must fail.
const fresh = !isNegativeControl; // a job that arrived inside the window
const stale = isNegativeControl;  // a job that arrived outside it

console.log("================================================================================");
console.log("            EARLY APPLICANT PILL: RULE AND INPUT CONTRACT                       ");
console.log("================================================================================");
console.log(`Mode: ${isNegativeControl ? "NEGATIVE CONTROL (expect failures)" : "NORMAL VALIDATION"}\n`);

// -----------------------------------------------------------------------------------------
// GROUP 1: the window is 24 hours of arrival, and it is strict
// -----------------------------------------------------------------------------------------
console.log("Group 1: 24-hour arrival window...");
expect("window constant is 24 hours", EARLY_APPLICANT_ARRIVAL_HOURS === 24);
expect("arrived 1h ago earns the pill", isEarlyApplicant({ firstSeenAt: hoursAgoIso(1) }) === fresh);
expect("arrived 12h ago earns the pill", isEarlyApplicant({ firstSeenAt: hoursAgoIso(12) }) === fresh);
expect("arrived 23.5h ago earns the pill", isEarlyApplicant({ firstSeenAt: hoursAgoIso(23.5) }) === fresh);
expect("arrived 24.5h ago does not", isEarlyApplicant({ firstSeenAt: hoursAgoIso(24.5) }) === stale);
expect("arrived 30h ago does not", isEarlyApplicant({ firstSeenAt: hoursAgoIso(30) }) === stale);
expect("arrived 48h ago does not", isEarlyApplicant({ firstSeenAt: hoursAgoIso(48) }) === stale);

// -----------------------------------------------------------------------------------------
// GROUP 2: posted_at cannot buy the pill, in either direction
// -----------------------------------------------------------------------------------------
console.log("Group 2: posted_at is not an input...");
expect("fresh arrival with a 200h-old posted_at still earns the pill",
  isEarlyApplicant({ firstSeenAt: hoursAgoIso(2), postedAt: hoursAgoIso(200) }) === fresh);
expect("15-day arrival re-dated to 2h ago does not: the re-crawl case",
  isEarlyApplicant({ firstSeenAt: hoursAgoIso(15 * 24), postedAt: hoursAgoIso(2) }) === stale);
expect("old arrival with a null posted_at does not",
  isEarlyApplicant({ firstSeenAt: hoursAgoIso(30), postedAt: null }) === stale);
expect("fresh arrival with a null posted_at earns the pill",
  isEarlyApplicant({ firstSeenAt: hoursAgoIso(2), postedAt: null }) === fresh);
expect("a job carrying posted_at only, no arrival, never earns the pill: the route that drops first_seen_at",
  isEarlyApplicant({ id: "j", postedAt: hoursAgoIso(1) }) === stale);

// -----------------------------------------------------------------------------------------
// GROUP 3: applicant count is not part of the rule any more
// -----------------------------------------------------------------------------------------
console.log("Group 3: applicant count is ignored...");
expect("fresh arrival with 80 applicants still earns the pill",
  isEarlyApplicant({ firstSeenAt: hoursAgoIso(2), applicantCount: 80 }) === fresh);
expect("fresh arrival with 5 applicants earns the pill",
  isEarlyApplicant({ firstSeenAt: hoursAgoIso(2), applicantCount: 5 }) === fresh);
expect("28h arrival with 5 applicants does not",
  isEarlyApplicant({ firstSeenAt: hoursAgoIso(28), applicantCount: 5 }) === stale);

// -----------------------------------------------------------------------------------------
// GROUP 4: relative strings, snake_case rows and junk
// -----------------------------------------------------------------------------------------
console.log("Group 4: input shapes...");
expect("'just now' arrival earns the pill", isEarlyApplicant({ firstSeenAt: "just now" }) === fresh);
expect("'2 hours ago' arrival earns the pill", isEarlyApplicant({ firstSeenAt: "2 hours ago" }) === fresh);
expect("'10 hours ago' arrival earns the pill", isEarlyApplicant({ firstSeenAt: "10 hours ago" }) === fresh);
expect("'2 days ago' arrival does not", isEarlyApplicant({ firstSeenAt: "2 days ago" }) === stale);
expect("raw row field first_seen_at is read too", isEarlyApplicant({ first_seen_at: hoursAgoIso(2) }) === fresh);
expect("unparseable arrival does not", isEarlyApplicant({ firstSeenAt: "not-a-valid-date" }) === stale);
expect("empty arrival does not", isEarlyApplicant({ firstSeenAt: "" }) === stale);
expect("both arrival fields null does not", isEarlyApplicant({ firstSeenAt: null, first_seen_at: null }) === stale);
expect("no arrival field at all does not", isEarlyApplicant({ id: "j" }) === stale);
expect("age helper measures a timestamp", Math.abs((getJobAgeInHours(hoursAgoIso(5)) ?? -1) - 5) < 0.01);

// -----------------------------------------------------------------------------------------
// GROUP 5: the card still renders the pill from that predicate
// -----------------------------------------------------------------------------------------
console.log("Group 5: the card is still wired to the predicate...");
const pagePath = path.join(ROOT, "src/app/jobs/page.tsx");
const cardPath = path.join(ROOT, "src/components/jobs/JobCardContent.tsx");
expect("src/app/jobs/page.tsx exists", fs.existsSync(pagePath));
expect("src/components/jobs/JobCardContent.tsx exists", fs.existsSync(cardPath));
if (fs.existsSync(pagePath) && fs.existsSync(cardPath)) {
  const page = fs.readFileSync(pagePath, "utf8");
  const card = fs.readFileSync(cardPath, "utf8");
  expect("the page computes isRecent from isEarlyApplicant", /const isRecent = isEarlyApplicant\(/.test(page));
  expect("the page passes isRecent to the card", /isRecent=\{isRecent\}/.test(page));
  expect("the card renders the Early applicant label", card.includes("Early applicant") && card.includes("isRecent"));
}

// -----------------------------------------------------------------------------------------
// GROUP 6: every surface that builds a card job carries the arrival field
// A route that rebuilds a job by hand from a row can select first_seen_at and still forget to copy it; that is how
// the dashboard top-ten list lost the pill. The check is per object literal, not per file: for every full card job
// (a literal that names applyUrl, or one that spreads a row), either it spreads the raw row, so first_seen_at arrives
// on the job, or it must name firstSeenAt. A file that spreads in one path and maps explicitly in another is caught on
// the explicit path, which is the case a file-level check misses.
// -----------------------------------------------------------------------------------------
console.log("Group 6: card producers carry the arrival field...");

/** Enclosing object literal around an index, by brace matching. Good enough for these source files. */
function enclosingLiteral(src: string, index: number): string {
  let depth = 0;
  let open = -1;
  for (let i = index; i >= 0; i--) {
    const ch = src[i];
    if (ch === "}") depth++;
    else if (ch === "{") {
      if (depth === 0) { open = i; break; }
      depth--;
    }
  }
  if (open < 0) return "";
  depth = 0;
  for (let i = open; i < src.length; i++) {
    const ch = src[i];
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return src.slice(open, i + 1);
    }
  }
  return src.slice(open);
}

// A spread only carries the arrival field when it spreads the raw row itself. Naming the identifiers keeps a spread
// of some other object (a defaults blob, a headers object) from satisfying the check just because it is a spread.
const SPREADS_RAW_ROW = /\.\.\.\s*(row|job|j|r|raw|rowData|rawRow)\b/;
const CARD_PRODUCERS = [
  "src/lib/jobs/service.ts",
  "src/app/api/jobs/search/route.ts",
  "src/app/api/jobs/recommended/route.ts",
  "src/app/api/jobs/top10/route.ts",
  "src/app/api/jobs/pro/route.ts",
];
let cardLiterals = 0;
for (const rel of CARD_PRODUCERS) {
  const p = path.join(ROOT, rel);
  if (!fs.existsSync(p)) { expect(`${rel} exists`, false); continue; }
  const src = fs.readFileSync(p, "utf8");
  // Anchor on applyDestination: every card job classifies where its Apply goes, so it marks a full card literal in
  // every one of these producers, including the ones that build the job by spreading the raw row.
  for (const m of src.matchAll(/applyDestination:/g)) {
    const literal = enclosingLiteral(src, m.index ?? 0);
    cardLiterals++;
    const carries = /firstSeenAt:/.test(literal) || SPREADS_RAW_ROW.test(literal);
    const line = src.slice(0, m.index).split("\n").length;
    expect(`${rel}:${line} maps the arrival field onto the card job it builds`, carries);
  }
}
expect("the producers contain card job literals to check", cardLiterals >= 5);

// -----------------------------------------------------------------------------------------
console.log("\n--------------------------------------------------------------------------------");
if (isNegativeControl) {
  if (failures.length >= 2) {
    console.log(`NEGATIVE CONTROL PASSED: ${failures.length} intentional failure(s) detected:`);
    failures.forEach((f) => console.log(`  - ${f}`));
    process.exit(1);
  }
  console.error(`NEGATIVE CONTROL FAILED: expected at least 2 failures, got ${failures.length}`);
  process.exit(0);
}

if (failures.length > 0) {
  console.error(`VALIDATION FAILED (${failures.length} of ${passed + failures.length}):`);
  failures.forEach((f) => console.error(`  - ${f}`));
  process.exit(1);
}

console.log(`ALL ${passed} EARLY APPLICANT PILL CHECKS PASSED [PASS-LOCAL]`);
process.exit(0);
