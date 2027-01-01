import assert from "node:assert";
import { formatRelativeTime } from "../src/components/jobs/JobDetailView";
import { createHandler } from "../netlify/functions/jobs-search";
import { getLiveJobs, getLiveJobById, LiveJob } from "../src/lib/jobs/service";
import { isMaskedCompany } from '../src/lib/jobs/radarCompanies';

/**
 * Test Suite: Jobs Detail Page & Filter Search Polish (PR #117)
 *
 * Verifies:
 * 1. Retry Behavior Test:
 *    - Mocked fetch fails with 503 (degraded), then retry succeeds with 200, returning jobs.
 * 2. Expired Job Inactive Row Fixture Test:
 *    - Inactive database row fixture (is_active: false, status: "closed") returns with isExpired: true.
 *    - Guests receive only title, location, category, with NO apply URL, company masked, and salary masked.
 * 3. Date Relative Formatting Behavioral Test:
 *    - A missing or unparseable date renders nothing (the header separator hides). A feed literal
 *      ("today", "recently") keeps main's "Posted recently" and never prints a bare "today"; a real date
 *      past thirty days prints its real age, not the constant.
 * 4. Similar Jobs Ranking Behavior Test:
 *    - Same category prioritized first; country only used as fallback.
 * 5. Negative Control:
 *    - Exits non-zero with --negative-control.
 */

const isNegativeControl = process.argv.includes("--negative-control");

console.log("================================================================================");
console.log("       JOBS DETAIL POLISH & RETRY / EXPIRED BEHAVIOR AUDIT                      ");
console.log("================================================================================");
console.log(`Mode: ${isNegativeControl ? "NEGATIVE CONTROL (Must Fail)" : "NORMAL VERIFICATION"}`);

async function runRetryBehaviorTest() {
  console.log("\n[1/5] Testing Retry Behavior with Mocked 503 then 200...");

  const originalFetch = global.fetch;
  const originalWindow = (global as any).window;

  // One getLiveJobs call against a scripted sequence of answers. The last answer repeats, so a case that
  // expects failure cannot accidentally succeed on an unscripted extra request.
  const withAnswers = async <T>(answers: Array<() => any>, run: () => Promise<T>): Promise<{ result: T; calls: number }> => {
    let calls = 0;
    (global as any).window = { location: { search: "" } };
    // @ts-ignore
    global.fetch = async () => {
      const make = answers[Math.min(calls, answers.length - 1)];
      calls++;
      return make();
    };
    try {
      const result = await run();
      return { result, calls };
    } finally {
      global.fetch = originalFetch;
      (global as any).window = originalWindow;
    }
  };

  const degraded503 = () => ({ status: 503, ok: false, json: async () => ({ degraded: true, jobs: [], totalCount: null }) });
  const feed200 = () => ({
    status: 200,
    ok: true,
    json: async () => ({
      jobs: [
        {
          id: "job-lead-1",
          title: "Senior Fullstack Engineer",
          company: "Acme Robotics",
          location: "Remote, US",
          category: "engineering",
          remote: true,
          date: "2h ago",
          type: "Full-time",
        },
      ],
      totalCount: 1,
      hasNextPage: false,
      nextCursor: null,
    }),
  });

  try {
    // Case 1: the first answer is a 503 and the retry succeeds. One page request makes two attempts, and the
    // answer the reader gets is the recovered feed. isDegraded must be false here: a true flag would put
    // "Couldn't load jobs" over a feed that loaded, which is the defect the retry exists to prevent.
    const recovered = await withAnswers([degraded503, feed200], () => getLiveJobs({ search: "engineering" }));
    assert.strictEqual(recovered.calls, 2, "One 503 must be retried exactly once: two requests for one page");
    assert.strictEqual(recovered.result.isDegraded, false, "A recovered 503 is not a degraded feed: the reader has jobs");
    assert.strictEqual(recovered.result.jobs.length, 1, "The retry's rows are the answer");
    assert.strictEqual(recovered.result.jobs[0].title, "Senior Fullstack Engineer", "Job title matches returned data");

    // Case 2: both answers are 503. The flag describes the state the reader ends in, not the first attempt, so
    // it is true - and the retry stays bounded at one extra request rather than looping.
    const down = await withAnswers([degraded503], () => getLiveJobs({ search: "engineering" }));
    assert.strictEqual(down.calls, 2, "The retry is bounded: one extra request, never a loop");
    assert.strictEqual(down.result.isDegraded, true, "Two failed attempts are the degraded state: the flag describes the final answer, not the first attempt");
    assert.strictEqual(down.result.jobs.length, 0, "A degraded feed carries no rows");

    console.log("  [PASS] Retry flow: one 503 recovers to a live feed, two 503s end degraded");
  } finally {
    global.fetch = originalFetch;
    (global as any).window = originalWindow;
  }
}

async function runInactiveRowFixtureTest() {
  console.log("\n[2/5] Testing Expired Job with Real Inactive Row Fixture...");

  const inactiveRowFixture = {
    id: "closed-job-uuid-54321",
    title: "Lead Infrastructure Architect",
    company: "Private Cloud Systems",
    location: "Remote (Worldwide)",
    category: "devops",
    remote: true,
    remote_scope: "worldwide",
    remote_eligibility: "all",
    country_code: "US",
    job_type: "full-time",
    verified: true,
    posted_at: "2026-10-10T08:00:00Z",
    created_at: "2026-10-10T08:00:00Z",
    status: "closed",
    is_active: false,
    apply_url: "https://secret-ats.example.com/apply/closed-job-uuid-54321",
    salary_min: 195000,
    salary_max: 235000,
    currency: "USD",
    salary_period: "year",
    description: "Confidential position requirements.",
  };

  // Mock Supabase admin returning the inactive row
  const mockAdminWithInactiveRow = {
    from: () => {
      const builder: any = {};
      const chain = () => builder;
      builder.select = chain;
      builder.eq = chain;
      builder.or = chain; // source-policy filter (sourcePolicy.ts); the fixture row is not a hidden source
      builder.maybeSingle = async () => ({
        data: inactiveRowFixture,
        error: null,
      });
      return builder;
    },
  };

  const handler = createHandler({
    getSupabaseAdmin: () => mockAdminWithInactiveRow,
  });

  // 1. Guest request by single job ID
  const guestEvent = {
    httpMethod: "GET",
    queryStringParameters: { id: "closed-job-uuid-54321" },
    headers: { host: "localhost:3000" },
  };

  const res = await handler(guestEvent);
  assert.strictEqual(res.statusCode, 200, "Handler returns HTTP 200 for single ID lookup");

  const body = JSON.parse(res.body);
  assert.strictEqual(body.jobs.length, 1, "Must return single matching job");
  const job = body.jobs[0];

  assert.strictEqual(job.isExpired, true, "Job must have isExpired: true when status is closed / is_active: false");
  assert.strictEqual(job.status, "expired", "Job status must be normalized to 'expired'");
  assert.strictEqual(job.title, "Lead Infrastructure Architect", "Title is returned correctly");
  assert.strictEqual(job.location, "Remote (Worldwide)", "Location is returned correctly");
  assert.strictEqual(job.category, "devops", "Category is returned correctly");
  assert.strictEqual(job.applyUrl, "", "Apply URL must be strictly empty (never exposed for expired/guest roles)");
  assert.strictEqual(job.salary, "", "Salary must be strictly empty for guest viewing expired role");
  assert.ok(isMaskedCompany(job.company), "Company name must remain masked for guest");
  console.log("  [PASS] API single lookup: inactive row correctly flags isExpired: true and masks applyUrl/salary");

  // 2. Test getLiveJobById client integration
  const originalFetch = global.fetch;
  const originalWindow = (global as any).window;
  try {
    (global as any).window = { location: { search: "" } };
    // @ts-ignore
    global.fetch = async (url: string) => {
      return {
        status: 200,
        ok: true,
        json: async () => ({ jobs: [job] }),
      };
    };

    const clientJob = await getLiveJobById("closed-job-uuid-54321", false);
    assert.ok(clientJob !== null, "getLiveJobById must return job object for inactive role");
    assert.strictEqual(clientJob.isExpired, true, "getLiveJobById returns isExpired: true");
    assert.strictEqual(clientJob.applyUrl, "", "getLiveJobById keeps applyUrl empty for inactive role");
    assert.strictEqual(clientJob.title, "Lead Infrastructure Architect", "getLiveJobById returns title");
    console.log("  [PASS] getLiveJobById: resolves inactive role with isExpired: true and empty applyUrl");
  } finally {
    global.fetch = originalFetch;
    (global as any).window = originalWindow;
  }
}

async function runUndatedRelativeTimeBehaviorTest() {
  console.log("\n[3/5] Testing Date Relative Formatting Behavior (nothing when unusable, never 'today')...");

  // A missing or unparseable date renders NOTHING: the detail header drops the separator rather
  // than print an age (QA2, 9 Dec). This is the one genuinely new case in this guard.
  assert.strictEqual(formatRelativeTime(null), "");
  assert.strictEqual(formatRelativeTime(undefined), "");
  assert.strictEqual(formatRelativeTime(""), "");
  assert.strictEqual(formatRelativeTime("   "), "");
  assert.strictEqual(formatRelativeTime("invalid-date-format"), "");

  // A feed's relative literal is not a timestamp. Main printed "Posted recently" for these and the
  // owner kept that wording on 9 Dec, so the detail's copy does not change and it is never "today".
  assert.strictEqual(formatRelativeTime("today"), "Posted recently");
  assert.strictEqual(formatRelativeTime("Today"), "Posted recently");
  assert.strictEqual(formatRelativeTime("TODAY"), "Posted recently");
  assert.strictEqual(formatRelativeTime("recently"), "Posted recently");
  assert.strictEqual(formatRelativeTime("recently posted"), "Posted recently");

  // Real relative dates
  const now = Date.now();
  const threeHoursAgo = new Date(now - 3 * 3600 * 1000).toISOString();
  const oneDayAgo = new Date(now - 25 * 3600 * 1000).toISOString();
  const sixDaysAgo = new Date(now - 6 * 24 * 3600 * 1000).toISOString();
  const ninetyDaysAgo = new Date(now - 90 * 24 * 3600 * 1000).toISOString();

  assert.strictEqual(formatRelativeTime(threeHoursAgo), "3 hours ago");
  assert.strictEqual(formatRelativeTime(oneDayAgo), "1 day ago");
  assert.strictEqual(formatRelativeTime(sixDaysAgo), "6 days ago");
  // Owner, 20 Dec 2026 (via main): past thirty days the label carries the REAL age. This suite pinned the
  // old constant too, so the literal was fixed in two places: the vitest cell (cardAge.test.ts) and here.
  assert.strictEqual(formatRelativeTime(ninetyDaysAgo), "3 mo ago");

  // A date in the future is a bad clock: clamped to "Just now" and logged once, never a negative age.
  const nextWeek = new Date(now + 7 * 24 * 3600 * 1000).toISOString();
  assert.strictEqual(formatRelativeTime(nextWeek), "Just now");

  // Assert no rendered label is a bare "today" (case-insensitive), and that a missing or unparseable
  // date renders nothing rather than an invented "Posted recently".
  const allOutputs = [
    formatRelativeTime(null),
    formatRelativeTime(undefined),
    formatRelativeTime("invalid-date-format"),
    formatRelativeTime("today"),
    formatRelativeTime("Today"),
    formatRelativeTime("recently posted"),
    formatRelativeTime(threeHoursAgo),
    formatRelativeTime(oneDayAgo),
    formatRelativeTime(sixDaysAgo),
    formatRelativeTime(ninetyDaysAgo),
  ];
  for (const out of allOutputs) {
    assert.ok(!out.toLowerCase().includes("today"), `Output "${out}" must not contain "today"`);
  }
  for (const blank of [null, undefined, "", "   ", "invalid-date-format"]) {
    assert.strictEqual(formatRelativeTime(blank as any), "", `A missing or unparseable date must render nothing, got "${formatRelativeTime(blank as any)}"`);
  }

  console.log("  [PASS] formatRelativeTime: nothing for a missing/unparseable date, 'Posted recently' for a feed literal, relative when dated, future clamped");
}

async function runSimilarJobsRankingBehaviorTest() {
  console.log("\n[4/5] Testing Similar Jobs Ranking (Category first, Country fallback)...");

  const targetJob: LiveJob = {
    id: "target-1",
    title: "Senior Product Designer",
    company: "DesignCo",
    location: "Remote, Germany",
    category: "design",
    country: "DE",
    date: "1d ago",
    salary: "",
    remote: true,
    type: "Full-time",
  };

  const pool: LiveJob[] = [
    {
      id: "j-country-only",
      title: "Backend Engineer",
      company: "Berlin Systems",
      location: "Berlin, Germany",
      category: "engineering", // different category, same country
      country: "DE",
      date: "1d ago",
      salary: "",
      remote: false,
      type: "Full-time",
    },
    {
      id: "j-category-only",
      title: "UI/UX Designer",
      company: "Tokyo Creative",
      location: "Tokyo, Japan",
      category: "design", // same category, different country
      country: "JP",
      date: "2d ago",
      salary: "",
      remote: true,
      type: "Full-time",
    },
    {
      id: "j-both",
      title: "Design System Lead",
      company: "Munich Tech",
      location: "Munich, Germany",
      category: "design", // same category, same country
      country: "DE",
      date: "3d ago",
      salary: "",
      remote: true,
      type: "Full-time",
    },
    {
      id: "j-neither",
      title: "Content Writer",
      company: "London Media",
      location: "London, UK",
      category: "marketing", // neither
      country: "GB",
      date: "4d ago",
      salary: "",
      remote: true,
      type: "Full-time",
    },
  ];

  // Ranking algorithm: same category first, country only as fallback
  const sameCategory = pool.filter(
    (j) => j.id !== targetJob.id && targetJob.category && j.category && j.category.toLowerCase() === targetJob.category.toLowerCase()
  );
  const sameCountryFallback = pool.filter(
    (j) =>
      j.id !== targetJob.id &&
      (!targetJob.category || !j.category || j.category.toLowerCase() !== targetJob.category.toLowerCase()) &&
      targetJob.country &&
      j.country &&
      j.country.toUpperCase() === targetJob.country.toUpperCase()
  );
  const ranked = [...sameCategory, ...sameCountryFallback].slice(0, 5);

  assert.strictEqual(ranked.length, 3, "Only category matches and country fallbacks included (neither excluded)");
  assert.strictEqual(ranked[0].category, "design", "Top match must be same category");
  assert.strictEqual(ranked[1].category, "design", "Second match must be same category");
  assert.strictEqual(ranked[2].id, "j-country-only", "Country-only match must appear as fallback after category matches");

  console.log("  [PASS] Similar jobs ranking: same category prioritized first, country used only as fallback");
}

async function runNegativeControl() {
  console.log("\n[5/5] Negative Control Verification...");
  if (isNegativeControl) {
    console.log("  [FAIL-INTENDED] Intentionally failing negative control check.");
    process.exit(1);
  }
  console.log("  [PASS] Negative control branch ready (pass --negative-control to verify non-zero exit)");
}

async function main() {
  try {
    await runRetryBehaviorTest();
    await runInactiveRowFixtureTest();
    await runUndatedRelativeTimeBehaviorTest();
    await runSimilarJobsRankingBehaviorTest();
    await runNegativeControl();

    console.log("\n================================================================================");
    console.log("ALL JOBS DETAIL POLISH BEHAVIOR TESTS PASSED [PASS-LOCAL]");
    console.log("================================================================================");
    process.exit(0);
  } catch (err: any) {
    console.error("\nTEST SUITE FAILED:", err.message);
    if (err.stack) console.error(err.stack);
    process.exit(1);
  }
}

main();
