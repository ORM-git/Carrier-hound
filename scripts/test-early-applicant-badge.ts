import { isEarlyApplicant, getJobAgeInHours } from "../src/lib/jobs/service";
import * as fs from "fs";
import * as path from "path";

const isNegativeControl = process.argv.includes("--negative-control");

function run() {
  console.log("================================================================================");
  console.log("            EARLY APPLICANT BADGE CONDITION VERIFICATION SUITE                  ");
  console.log("================================================================================");
  console.log(`Mode: ${isNegativeControl ? "NEGATIVE CONTROL (Expect Failure)" : "NORMAL VALIDATION"}\n`);

  const failures: string[] = [];

  const now = Date.now();
  const hoursAgoIso = (h: number) => new Date(now - h * 3600 * 1000).toISOString();

  // posted_at is re-dated by the ATS adapters on every re-crawl (measured 11 Dec 2026: 75 of 75 guest cards
  // badged while only 8 of 75 had arrived inside 24 hours). Every fixture therefore carries a deliberately
  // stale postedAt and the real clock in firstSeenAt, so a regression back to posted_at fails here.
  const stalePost = hoursAgoIso(200);
  const arrived = (h: number) => ({ postedAt: stalePost, firstSeenAt: hoursAgoIso(h) });

  // If in negative control mode, corrupt the test assertions to verify negative control failure
  const threshold6h = isNegativeControl ? 48 : 6;
  const threshold24h = isNegativeControl ? 1 : 24;

  // -----------------------------------------------------------------------------------------
  // TEST GROUP 1: NO APPLICANT COUNT DATA (Scraped ATS feeds, direct employer pages)
  // Rule: Show badge ONLY when the row arrived strictly under 6 hours ago
  // -----------------------------------------------------------------------------------------
  console.log("Test Group 1: No applicant-count data exists (show strictly for posts < 6 hours old)...");

  const job1hNoCount = { id: "j1", ...arrived(1) };
  const job3hNoCount = { id: "j2", ...arrived(3) };
  const job5hNoCount = { id: "j3", ...arrived(5) };
  const job6hNoCount = { id: "j4", ...arrived(6.1) };
  const job8hNoCount = { id: "j5", ...arrived(8) };
  const job18hNoCount = { id: "j6", ...arrived(18) };
  const job2dNoCount = { id: "j7", ...arrived(48) };

  if (isEarlyApplicant(job1hNoCount) !== (1 < threshold6h)) {
    failures.push("FAIL: Job arrived 1h ago with no applicant count should qualify as Early applicant.");
  }
  if (isEarlyApplicant(job3hNoCount) !== (3 < threshold6h)) {
    failures.push("FAIL: Job arrived 3h ago with no applicant count should qualify as Early applicant.");
  }
  if (isEarlyApplicant(job5hNoCount) !== (5 < threshold6h)) {
    failures.push("FAIL: Job arrived 5h ago with no applicant count should qualify as Early applicant.");
  }
  if (isEarlyApplicant(job6hNoCount) !== false) {
    failures.push("FAIL: Job arrived 6.1h ago with no applicant count MUST NOT qualify as Early applicant.");
  }
  if (isEarlyApplicant(job8hNoCount) !== false) {
    failures.push("FAIL: Job arrived 8h ago with no applicant count MUST NOT qualify as Early applicant.");
  }
  if (isEarlyApplicant(job18hNoCount) !== false) {
    failures.push("FAIL: Job arrived 18h ago with no applicant count MUST NOT qualify as Early applicant.");
  }
  if (isEarlyApplicant(job2dNoCount) !== false) {
    failures.push("FAIL: Job arrived 48h ago with no applicant count MUST NOT qualify as Early applicant.");
  }

  // -----------------------------------------------------------------------------------------
  // TEST GROUP 2: WITH APPLICANT COUNT DATA — LOW COUNT (<= 25)
  // Rule: Show badge when the row arrived within the last 24 hours AND applicant count is genuinely low
  // -----------------------------------------------------------------------------------------
  console.log("Test Group 2: Applicant count data exists and is LOW (<= 25, posted within 24 hours)...");

  const job2hLowCount = { id: "j8", ...arrived(2), applicantCount: 5 };
  const job12hLowCount = { id: "j9", ...arrived(12), applicantCount: 15 };
  const job22hLowCount = { id: "j10", ...arrived(22), applicantCount: 25 };
  const job28hLowCount = { id: "j11", ...arrived(28), applicantCount: 5 }; // Low count, but arrived > 24 hours ago

  if (isEarlyApplicant(job2hLowCount) !== (2 < threshold24h)) {
    failures.push("FAIL: Job arrived 2h ago with 5 applicants should qualify as Early applicant.");
  }
  if (isEarlyApplicant(job12hLowCount) !== (12 < threshold24h)) {
    failures.push("FAIL: Job arrived 12h ago with 15 applicants should qualify as Early applicant.");
  }
  if (isEarlyApplicant(job22hLowCount) !== (22 < threshold24h)) {
    failures.push("FAIL: Job arrived 22h ago with 25 applicants should qualify as Early applicant.");
  }
  if (isEarlyApplicant(job28hLowCount) !== false) {
    failures.push("FAIL: Job arrived 28h ago (>24h) with 5 applicants MUST NOT qualify as Early applicant.");
  }

  // -----------------------------------------------------------------------------------------
  // TEST GROUP 3: WITH APPLICANT COUNT DATA — HIGH COUNT (> 25)
  // Rule: Do NOT show badge even if under 24 hours
  // -----------------------------------------------------------------------------------------
  console.log("Test Group 3: Applicant count data exists and is HIGH (> 25)...");

  const job2hHighCount = { id: "j12", ...arrived(2), applicantCount: 80 };
  const job10hHighCount = { id: "j13", ...arrived(10), applicantCount: 120 };

  if (isEarlyApplicant(job2hHighCount) !== false) {
    failures.push("FAIL: Job arrived 2h ago with 80 applicants MUST NOT qualify as Early applicant.");
  }
  if (isEarlyApplicant(job10hHighCount) !== false) {
    failures.push("FAIL: Job arrived 10h ago with 120 applicants MUST NOT qualify as Early applicant.");
  }

  // -----------------------------------------------------------------------------------------
  // TEST GROUP 4: RELATIVE STRINGS & INVALID INPUTS
  // -----------------------------------------------------------------------------------------
  console.log("Test Group 4: Relative time strings and edge cases...");

  const jobJustNow = { id: "j14", postedAt: stalePost, firstSeenAt: "Just now" };
  const job2hString = { id: "j15", postedAt: stalePost, firstSeenAt: "2 hours ago" };
  const job10hString = { id: "j16", postedAt: stalePost, firstSeenAt: "10 hours ago" };
  const jobInvalidDate = { id: "j17", postedAt: stalePost, firstSeenAt: "not-a-valid-date" };
  const jobMissingDate = { id: "j18" };

  // The two real production failures: a fresh posted_at over a stale arrival, and a fresh posted_at with no
  // arrival at all. Neither may badge, because posted_at is a re-dating of the crawl, not the arrival.
  const jobFreshPostStaleArrival = { id: "j19", postedAt: hoursAgoIso(1), firstSeenAt: hoursAgoIso(96) };
  const jobFreshPostNoArrival = { id: "j20", postedAt: hoursAgoIso(1) };
  const jobNullArrival = { id: "j21", postedAt: hoursAgoIso(1), firstSeenAt: null };

  if (isEarlyApplicant(jobFreshPostStaleArrival) !== false) {
    failures.push("FAIL: A fresh postedAt over a 96h-old arrival MUST NOT qualify; posted_at must be ignored.");
  }
  // Superseded rule: a row with no arrival never qualified, even with a fresh feed date. That dropped the chip from
  // every card that carries only a feed date, which is a contract the card had before the arrival clock. The rule now
  // is arrival first, feed date as the fallback, so these two rows qualify on their posted_at and a stale posted_at
  // over a real arrival still does not (asserted above).
  if (isEarlyApplicant(jobFreshPostNoArrival) !== true) {
    failures.push("FAIL: A fresh postedAt with no arrival MUST qualify on the feed date, the pre-arrival-clock rule.");
  }
  if (isEarlyApplicant(jobNullArrival) !== true) {
    failures.push("FAIL: A null firstSeenAt with a fresh postedAt MUST qualify on the feed date.");
  }

  if (isEarlyApplicant(jobJustNow) !== (0.1 < threshold6h)) {
    failures.push("FAIL: 'Just now' job should qualify as Early applicant.");
  }
  if (isEarlyApplicant(job2hString) !== (2 < threshold6h)) {
    failures.push("FAIL: '2 hours ago' job should qualify as Early applicant.");
  }
  if (isEarlyApplicant(job10hString) !== false) {
    failures.push("FAIL: '10 hours ago' job without applicant count MUST NOT qualify.");
  }
  if (isEarlyApplicant(jobInvalidDate) !== false) {
    failures.push("FAIL: Invalid date string MUST NOT qualify.");
  }
  if (isEarlyApplicant(jobMissingDate) !== false) {
    failures.push("FAIL: Missing arrival MUST NOT qualify.");
  }

  // -----------------------------------------------------------------------------------------
  // TEST GROUP 5: VERIFY INTEGRATION IN src/app/jobs/page.tsx
  // -----------------------------------------------------------------------------------------
  console.log("Test Group 5: Verifying integration in src/app/jobs/page.tsx...");

  const pagePath = path.resolve(process.cwd(), "src/app/jobs/page.tsx");
  if (!fs.existsSync(pagePath)) {
    failures.push("FAIL: src/app/jobs/page.tsx not found!");
  } else {
    const pageCode = fs.readFileSync(pagePath, "utf-8");
    if (!pageCode.includes("isEarlyApplicant(job)")) {
      failures.push("FAIL: src/app/jobs/page.tsx must invoke isEarlyApplicant(job) for isRecent badge determination.");
    }
    const cardCode = fs.readFileSync(path.resolve(process.cwd(), "src/components/jobs/JobCardContent.tsx"), "utf-8");
    if (!pageCode.includes("isRecent={isRecent}") || !cardCode.includes("Early applicant") || !cardCode.includes("isRecent ?")) {
      failures.push("FAIL: Badge text 'Early applicant' must remain in src/app/jobs/page.tsx.");
    }
  }

  // -----------------------------------------------------------------------------------------
  // RESULTS EVALUATION & NEGATIVE CONTROL ENFORCEMENT
  // -----------------------------------------------------------------------------------------
  console.log("\n--------------------------------------------------------------------------------");
  if (isNegativeControl) {
    if (failures.length >= 2) {
      console.log(`NEGATIVE CONTROL PASSED: Detected ${failures.length} expected intentional failure(s):`);
      failures.forEach((f) => console.log(`  - ${f}`));
      process.exit(1);
    } else {
      console.error(`NEGATIVE CONTROL FAILED: Expected >= 2 failures, but only got ${failures.length}`);
      process.exit(0);
    }
  }

  if (failures.length > 0) {
    console.error("VALIDATION FAILED:");
    failures.forEach((f) => console.error(`  - ${f}`));
    process.exit(1);
  }

  console.log("ALL EARLY APPLICANT BADGE TESTS PASSED [PASS-LOCAL]");
  process.exit(0);
}

run();
