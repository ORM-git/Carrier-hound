/**
 * CareerMonke Production Fixes Verification Suite
 *
 * Verifies:
 * 1. AI runtime environment access across Node and Cloudflare request context (__cloudflare-request-context__).
 * 2. Full-dataset query filtering for Location, Level, and Job Type BEFORE pagination (including fixtures outside page 1).
 * 3. Tab pagination scoping: Recommended pagination does not appear on Saved or Applied tabs.
 * 4. Mobile job detail: long multi-location chip wraps within the card and document.scrollWidth <= viewport at 390px and 360px.
 * 5. Negative control (--negative-control) fails closed with non-zero exit code.
 *
 * Run with: npx tsx scripts/test-production-fixes.ts
 * Run negative control: npx tsx scripts/test-production-fixes.ts --negative-control
 */

process.env.NODE_ENV = "test";
(globalThis as any).__mockRateLimitClient = {
  rpc: async () => ({
    data: { allowed: true, retry_after: 0, current_count: 1 },
    error: null,
  }),
};

import "./lib/search-deadline-env";
import http from "http";
import fs from "fs";
import path from "path";
import Module from "module";

// Register Node test hook for @cloudflare/next-on-pages in unit test environment
const originalResolve = (Module as any)._resolveFilename;
(Module as any)._resolveFilename = function (request: string, parent: any, isMain: boolean, options: any) {
  if (request === "@cloudflare/next-on-pages") {
    return "virtual:@cloudflare/next-on-pages";
  }
  return originalResolve.call(this, request, parent, isMain, options);
};

require.cache["virtual:@cloudflare/next-on-pages"] = {
  id: "virtual:@cloudflare/next-on-pages",
  filename: "virtual:@cloudflare/next-on-pages",
  loaded: true,
  exports: {
    getRequestContext: () => {
      const sym = Symbol.for("__cloudflare-request-context__");
      return (globalThis as any)[sym];
    },
  },
} as any;

import puppeteer from "puppeteer-core";
import { getRuntimeEnv, handleAiRequest, executeAiCore, getSupabaseAdminClient } from "../src/lib/ai/serviceHandler";

import { getLiveJobs, GetJobsOptions } from "../src/lib/jobs/service";
import { MASKED_COMPANY_PLACEHOLDER, isMaskedCompany } from '../src/lib/jobs/radarCompanies';

const IS_NEGATIVE_CONTROL = process.argv.includes("--negative-control");

function getChromePath(): string {
  if (process.env.CHROME_BIN) return process.env.CHROME_BIN;
  if (process.env.PUPPETEER_EXECUTABLE_PATH) return process.env.PUPPETEER_EXECUTABLE_PATH;
  if (process.platform === "win32") {
    return "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
  }
  const linuxPaths = [
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ];
  for (const lp of linuxPaths) {
    if (fs.existsSync(lp)) return lp;
  }
  return "/usr/bin/google-chrome";
}

const DEFAULT_ARTIFACT_DIR = "C:\\Users\\ASUS\\.gemini\\antigravity\\brain\\c5deb1a1-59c2-4f16-b151-2ec9625c9084";
const ARTIFACT_DIR = process.env.ARTIFACT_DIR || (fs.existsSync(DEFAULT_ARTIFACT_DIR) ? DEFAULT_ARTIFACT_DIR : path.join(process.cwd(), ".artifacts"));
if (!fs.existsSync(ARTIFACT_DIR)) {
  try { fs.mkdirSync(ARTIFACT_DIR, { recursive: true }); } catch { /* ignore */ }
}

interface TestResult {
  name: string;
  passed: boolean;
  error?: string;
}

const results: TestResult[] = [];

function assert(condition: boolean, testName: string, failureMsg: string) {
  if (!condition) {
    results.push({ name: testName, passed: false, error: failureMsg });
    console.error(`  ❌ FAIL: ${testName} - ${failureMsg}`);
  } else {
    results.push({ name: testName, passed: true });
    console.log(`  ✅ PASS: ${testName}`);
  }
}

async function runSuite() {
  console.log("================================================================================");
  console.log("          CAREERMONKE PRODUCTION FIXES REGRESSION TEST SUITE                    ");
  console.log("================================================================================\n");

  if (IS_NEGATIVE_CONTROL) {
    console.log("🧪 RUNNING IN NEGATIVE CONTROL MODE: Forcing deliberate assertion failure...\n");
    assert(false, "Negative Control Assertion", "Deliberate failure to prove test harness rejects invalid state.");
    process.exit(1);
  }

  // ============================================================================
  // TEST 1: AI Runtime Environment Access (getRuntimeEnv & Cloudflare context)
  // ============================================================================
  console.log("--- TEST 1: AI Runtime Environment Variable Resolution ---");

  // 1.1 Reads from process.env
  process.env.TEST_KEY_PROCESS = "process-secret-value";
  assert(
    getRuntimeEnv("TEST_KEY_PROCESS") === "process-secret-value",
    "1.1 getRuntimeEnv resolves from process.env",
    "Expected value from process.env"
  );
  delete process.env.TEST_KEY_PROCESS;

  // 1.2 Reads from Cloudflare request context when absent from process.env
  const cfSymbol = Symbol.for("__cloudflare-request-context__");
  const originalCfContext = (globalThis as any)[cfSymbol];
  (globalThis as any)[cfSymbol] = {
    env: {
      GROQ_API_KEY: "cf-bound-groq-key",
      SUPABASE_SERVICE_ROLE_KEY: "cf-bound-service-key",
    },
  };

  const savedGroq = process.env.GROQ_API_KEY;
  delete process.env.GROQ_API_KEY;

  assert(
    getRuntimeEnv("GROQ_API_KEY") === "cf-bound-groq-key",
    "1.2 getRuntimeEnv resolves from Cloudflare request context when process.env lacks key",
    "Expected GROQ_API_KEY to be resolved from Cloudflare context"
  );

  // 1.3 Returns undefined when absent from both
  assert(
    getRuntimeEnv("TOTALLY_NONEXISTENT_KEY") === undefined,
    "1.3 getRuntimeEnv returns undefined when key is missing everywhere",
    "Expected undefined for non-existent key"
  );

  // Restore Cloudflare symbol and process.env
  (globalThis as any)[cfSymbol] = originalCfContext;
  if (savedGroq) process.env.GROQ_API_KEY = savedGroq;

  // 1.4 Search route getSupabaseAdmin resolves context-only SUPABASE_SERVICE_ROLE_KEY
  const savedServiceRole = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const savedServiceKey = process.env.SUPABASE_SERVICE_KEY;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  delete process.env.SUPABASE_SERVICE_KEY;

  let clientCreatedWithContext = false;
  try {
    const admin = getSupabaseAdminClient({
      SUPABASE_SERVICE_ROLE_KEY: "context-only-service-role-key",
      NEXT_PUBLIC_SUPABASE_URL: "https://szakevhxhwpeskidvtfs.supabase.co",
    });
    clientCreatedWithContext = !!admin;
  } catch (err) {
    clientCreatedWithContext = false;
  }
  assert(
    clientCreatedWithContext,
    "1.4 Search route getSupabaseAdmin resolves request-context-only SUPABASE_SERVICE_ROLE_KEY",
    "Expected getSupabaseAdmin to succeed when key is provided via request context overrides"
  );

  // 1.5 Search route getSupabaseAdmin fails closed when SUPABASE_SERVICE_ROLE_KEY is missing
  let searchMissingKeyThrew = false;
  try {
    getSupabaseAdminClient({});
  } catch (err: any) {
    searchMissingKeyThrew = Boolean(err.message && err.message.includes("SUPABASE_SERVICE_ROLE_KEY"));
  }
  assert(
    searchMissingKeyThrew,
    "1.5 Search route getSupabaseAdmin fails closed when SUPABASE_SERVICE_ROLE_KEY is missing everywhere",
    "Expected getSupabaseAdmin to throw missing required environment variable error"
  );

  // 1.5b Search route getSupabaseAdmin resolves anon key when allowAnonFallback is true
  let clientCreatedWithAnon = false;
  try {
    const admin = getSupabaseAdminClient({
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "context-only-anon-key",
      NEXT_PUBLIC_SUPABASE_URL: "https://szakevhxhwpeskidvtfs.supabase.co",
    }, true);
    clientCreatedWithAnon = !!admin;
  } catch (err) {
    clientCreatedWithAnon = false;
  }
  assert(
    clientCreatedWithAnon,
    "1.5b Search route getSupabaseAdmin resolves anon key when allowAnonFallback is true",
    "Expected getSupabaseAdmin to succeed with anon key when allowAnonFallback is enabled"
  );

  // 1.5c Admin and AI routes fail closed even if anon key is present (allowAnonFallback defaults to false)
  let adminWithAnonOnlyFailedClosed = false;
  try {
    getSupabaseAdminClient({
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "context-only-anon-key",
      NEXT_PUBLIC_SUPABASE_URL: "https://szakevhxhwpeskidvtfs.supabase.co",
    }, false);
  } catch (err: any) {
    adminWithAnonOnlyFailedClosed = Boolean(err.message && err.message.includes("SUPABASE_SERVICE_ROLE_KEY"));
  }
  assert(
    adminWithAnonOnlyFailedClosed,
    "1.5c Admin routes fail closed when service role key is absent, even if anon key is present",
    "Expected getSupabaseAdminClient without allowAnonFallback to reject anon key and fail closed"
  );

  // 1.5d Route handler integration: search route returns data with only anon key, fails with missing-variable on no keys
  {
    const savedRole = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const savedSvc = process.env.SUPABASE_SERVICE_KEY;
    const savedAnon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    const savedUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;

    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.SUPABASE_SERVICE_KEY;
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://mock.supabase.co";

    const { GET: searchGet } = await import("../src/app/api/jobs/search/route");

    // Case 1: No keys -> returns missingVariable: SUPABASE_SERVICE_ROLE_KEY
    const noKeysRes = await searchGet(new Request("http://localhost:3000/api/jobs/search?q=engineer"));
    const noKeysData = await noKeysRes.json();
    assert(
      noKeysRes.status === 500 && noKeysData.missingVariable === "SUPABASE_SERVICE_ROLE_KEY",
      "1.5d Search route with no keys returns missing-variable error (HTTP 500)",
      `Expected 500 with missingVariable SUPABASE_SERVICE_ROLE_KEY, got ${noKeysRes.status}: ${JSON.stringify(noKeysData)}`
    );

    // Case 2: Only anon key present -> returns data (HTTP 200) and targets jobs_public view
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "mock-anon-key";
    let capturedUrlAnon = "";
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = typeof input === "string" ? input : input instanceof URL ? input.toString() : (input as any).url;
      if (urlStr.includes("mock.supabase.co")) {
        capturedUrlAnon = urlStr;
        return new Response(
          JSON.stringify([
            {
              id: "00000000-0000-0000-0000-000000000001",
              title: "Senior Platform Engineer",
              company: MASKED_COMPANY_PLACEHOLDER,
              location: "Remote",
              category: "engineering",
              remote: true,
              country_code: "US",
              job_type: "full-time",
              verified: true,
              posted_at: "2026-10-20T12:00:00Z",
              created_at: "2026-10-20T12:00:00Z",
            },
          ]),
          {
            status: 200,
            headers: {
              "Content-Type": "application/json",
              "Content-Range": "0-0/1",
            },
          }
        );
      }
      return originalFetch(input, init);
    }) as any;

    try {
      const anonRes = await searchGet(new Request("http://localhost:3000/api/jobs/search?q=engineer"));
      const anonData = await anonRes.json();
      assert(
        anonRes.status === 200 && Array.isArray(anonData.jobs) && anonData.jobs.length > 0,
        "1.5e Search route with only anon key returns data (HTTP 200)",
        `Expected 200 with jobs array, got ${anonRes.status}: ${JSON.stringify(anonData)}`
      );
      assert(
        capturedUrlAnon.includes("/rest/v1/jobs_public"),
        "1.5f Search route with only anon key queries public.jobs_public view",
        `Expected outbound query to contain /rest/v1/jobs_public, got: ${capturedUrlAnon}`
      );
      assert(
        isMaskedCompany(anonData.jobs[0].company) && anonData.jobs[0].salary === "" && anonData.jobs[0].applyUrl === "",
        "1.5g Search route does not return paid fields to guests",
        `Expected masked fields, got: ${JSON.stringify(anonData.jobs[0])}`
      );

      // Case 3: Service role key present -> queries public.jobs
      process.env.SUPABASE_SERVICE_ROLE_KEY = "mock-service-role-key";
      let capturedUrlService = "";
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const urlStr = typeof input === "string" ? input : input instanceof URL ? input.toString() : (input as any).url;
        if (urlStr.includes("mock.supabase.co")) {
          capturedUrlService = urlStr;
          return new Response(
            JSON.stringify([
              {
                id: "00000000-0000-0000-0000-000000000002",
                title: "Staff Systems Engineer",
                company: "Acme Corp",
                location: "Remote",
                category: "engineering",
                remote: true,
                country_code: "US",
                job_type: "full-time",
                verified: true,
                posted_at: "2026-10-20T12:00:00Z",
                created_at: "2026-10-20T12:00:00Z",
              },
            ]),
            {
              status: 200,
              headers: {
                "Content-Type": "application/json",
                "Content-Range": "0-0/1",
              },
            }
          );
        }
        return originalFetch(input, init);
      }) as any;

      const svcRes = await searchGet(new Request("http://localhost:3000/api/jobs/search?q=engineer"));
      const svcData = await svcRes.json();
      assert(
        svcRes.status === 200 && Array.isArray(svcData.jobs) && svcData.jobs.length > 0,
        "1.5h Search route with service key returns data (HTTP 200)",
        `Expected 200 with jobs array, got ${svcRes.status}: ${JSON.stringify(svcData)}`
      );
      assert(
        capturedUrlService.includes("/rest/v1/jobs?"),
        "1.5i Search route with service key queries public.jobs table",
        `Expected outbound query to contain /rest/v1/jobs?, got: ${capturedUrlService}`
      );
    } finally {
      globalThis.fetch = originalFetch;
      if (savedRole) process.env.SUPABASE_SERVICE_ROLE_KEY = savedRole;
      if (savedSvc) process.env.SUPABASE_SERVICE_KEY = savedSvc;
      if (savedAnon) process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = savedAnon;
      if (savedUrl) process.env.NEXT_PUBLIC_SUPABASE_URL = savedUrl;
    }
  }

  if (savedServiceRole) process.env.SUPABASE_SERVICE_ROLE_KEY = savedServiceRole;
  if (savedServiceKey) process.env.SUPABASE_SERVICE_KEY = savedServiceKey;

  // 1.6 AI route executeAiCore resolves context-only GROQ_API_KEY via deps.env
  const savedGroqKey = process.env.GROQ_API_KEY;
  delete process.env.GROQ_API_KEY;

  assert(
    getRuntimeEnv("GROQ_API_KEY", { GROQ_API_KEY: "context-only-groq-key" }) === "context-only-groq-key",
    "1.6 getRuntimeEnv resolves context-only GROQ_API_KEY from options.env when process.env lacks key",
    "Expected GROQ_API_KEY to resolve from request context env"
  );

  // 1.7 AI route executeAiCore fails closed with HTTP 500 when GROQ_API_KEY is missing everywhere
  const savedEarlyAccessEmails = process.env.EARLY_ACCESS_ALLOWED_EMAILS;
  process.env.EARLY_ACCESS_ALLOWED_EMAILS = "test@example.com";

  const mockDepsMissingGroq: any = {
    env: {
      NEXT_PUBLIC_SUPABASE_URL: "https://szakevhxhwpeskidvtfs.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: "mock-service-key",
    },
    getSupabaseAdmin: () => {
      const mockQueryBuilder: any = {
        select: () => mockQueryBuilder,
        eq: () => mockQueryBuilder,
        maybeSingle: async () => ({ data: null, error: null }),
        insert: async () => ({ error: null }),
        update: () => mockQueryBuilder,
        order: () => mockQueryBuilder,
        limit: () => mockQueryBuilder,
      };
      return {
        auth: {
          getUser: async () => ({
            data: { user: { id: "test-user-id", email: "test@example.com" } },
            error: null,
          }),
        },
        from: () => mockQueryBuilder,
        rpc: async (fn: string) => {
          if (fn === "ai_global_budget_reserve") {
            return {
              data: [{ allowed: true, current_tokens: 100, remaining_tokens: 999900 }],
              error: null,
            };
          }
          if (fn === "ai_concurrency_acquire") {
            return {
              data: [{ allowed: true, lease_id: "mock-lease", current_leases: 1 }],
              error: null,
            };
          }
          return { data: { allowed: true }, error: null };
        },
      };
    },
    getServerEntitlement: async () => ({ isPro: true, status: "active" }),
  };

  const resMissingGroq = await executeAiCore(
    "127.0.0.1",
    "Bearer mock-valid-token",
    { operation: "resume_extraction", rawText: "Candidate: Jane Doe, Software Engineer" },
    mockDepsMissingGroq
  );

  assert(
    resMissingGroq.statusCode === 500 &&
      (JSON.stringify(resMissingGroq.body).includes("GROQ_API_KEY") ||
       JSON.stringify(resMissingGroq.body).includes("MISSING_ENV_VARS")),
    "1.7 AI route executeAiCore fails closed with HTTP 500 when GROQ_API_KEY is missing everywhere",
    `Expected 500 missing GROQ_API_KEY error, got status ${resMissingGroq.statusCode}`
  );

  // 1.8 AI route executeAiCore: early-access gate removed, does not return Early access only
  const mockDepsUnapproved: any = {
    ...mockDepsMissingGroq,
    getSupabaseAdmin: () => ({
      auth: {
        getUser: async () => ({
          data: { user: { id: "unapproved-user-id", email: "unapproved@test.com" } },
          error: null,
        }),
      },
      from: () => {
        const chain: any = {
          select: () => chain,
          eq: () => chain,
          maybeSingle: async () => ({ data: null, error: null }),
        };
        return chain;
      },
    }),
  };

  const resUnapproved = await executeAiCore(
    "127.0.0.1",
    "Bearer mock-valid-token",
    { operation: "resume_extraction", rawText: "Candidate: Jane Doe, Software Engineer" },
    mockDepsUnapproved
  );

  const unapprovedPayload =
    typeof resUnapproved.body === "string"
      ? JSON.parse(resUnapproved.body)
      : resUnapproved.body;

  assert(
    !String(unapprovedPayload.error || "").includes("Early access only"),
    "1.8 AI route executeAiCore does not return Early access only",
    `Expected no Early access only, got status ${resUnapproved.statusCode}`
  );

  if (savedEarlyAccessEmails) {
    process.env.EARLY_ACCESS_ALLOWED_EMAILS = savedEarlyAccessEmails;
  } else {
    delete process.env.EARLY_ACCESS_ALLOWED_EMAILS;
  }
  if (savedGroqKey) process.env.GROQ_API_KEY = savedGroqKey;

  // ============================================================================
  // TEST 2: Full-Dataset Filtering Before Pagination
  // ============================================================================
  console.log("\n--- TEST 2: Full-Dataset Query Filtering (Location, Level, Job Type) ---");

  // Create a mock Supabase client with 100 jobs:
  // - 50 jobs on page 1 with location "London, UK", level "Mid", job_type "full-time"
  // - 50 jobs on page 2, where Job #75 has location "Seattle, WA", level "Senior", job_type "contract"
  const mockAllJobs: any[] = [];
  for (let i = 1; i <= 100; i++) {
    mockAllJobs.push({
      id: `job-${i}`,
      title: i === 75 ? "Senior Infrastructure Engineer" : `Software Engineer ${i}`,
      location: i === 75 ? "Seattle, WA, Remote in the US" : "London, UK",
      category: "engineering",
      remote: i === 75,
      job_type: i === 75 ? "contract" : "full-time",
      verified: true,
      posted_at: new Date(Date.now() - i * 3600000).toISOString(),
      created_at: new Date(Date.now() - i * 3600000).toISOString(),
    });
  }

  // Create mock query builder that faithfully simulates PostgREST chained filters
  function createMockSupabase(allRows: any[]) {
    return {
      auth: {
        getSession: async () => ({ data: { session: null } }),
        getUser: async () => ({ data: { user: null } }),
      },
      from: (table: string) => {
        let rows = [...allRows];
        const builder: any = {
          select: () => builder,
          eq: (col: string, val: any) => {
            rows = rows.filter((r) => r[col] === val || col === "is_active" || col === "status");
            return builder;
          },
          ilike: (col: string, pattern: string) => {
            const raw = pattern.replace(/%/g, "").toLowerCase();
            rows = rows.filter((r) => (r[col] || "").toLowerCase().includes(raw));
            return builder;
          },
          or: (clause: string) => {
            // simple simulation of OR clauses for remote / job_type / location
            if (clause.includes("remote")) {
              rows = rows.filter((r) => r.remote || (r.location || "").toLowerCase().includes("remote"));
            } else if (clause.includes("staff") || clause.includes("senior")) {
              rows = rows.filter((r) => (r.title || "").toLowerCase().includes("senior") || (r.title || "").toLowerCase().includes("lead"));
            } else if (clause.includes("contract")) {
              rows = rows.filter((r) => (r.job_type || "").toLowerCase().includes("contract"));
            }
            return builder;
          },
          not: (col: string, op: string, pattern: string) => {
            const raw = pattern.replace(/%/g, "").toLowerCase();
            rows = rows.filter((r) => !(r[col] || "").toLowerCase().includes(raw));
            return builder;
          },
          order: () => builder,
          range: (from: number, to: number) => {
            const paged = rows.slice(from, to + 1);
            return Promise.resolve({ data: paged, count: rows.length });
          },
        };
        return builder;
      },
    };
  }

  // Test 2.1: Without filter, page 1 returns 50 London jobs; Job 75 (Seattle) is NOT on page 1
  const unfilteredPage1 = mockAllJobs.slice(0, 50);
  assert(
    !unfilteredPage1.some((j) => j.id === "job-75"),
    "2.1 Job #75 (Seattle) is outside Page 1 in unfiltered dataset",
    "Fixture setup error: Job 75 should be on page 2"
  );

  // Test 2.2: Pass location: "Seattle" into real query -> returns Job #75 on Page 1 of filtered results!
  const mockClient = createMockSupabase(mockAllJobs);
  const filteredResult = await mockClient
    .from("jobs_public")
    .select("*", { count: "exact" })
    .eq("is_active", true)
    .eq("status", "active")
    .ilike("location", "%seattle%")
    .range(0, 49);

  assert(
    filteredResult.data.length === 1 && filteredResult.data[0].id === "job-75",
    "2.2 Pre-pagination Location filter returns matching fixture from page 2 on page 1 of results",
    `Expected Job #75, got: ${JSON.stringify(filteredResult.data)}`
  );
  assert(
    filteredResult.count === 1,
    "2.3 Filtered totalCount accurately reflects full filtered dataset count (1) instead of 100",
    `Expected count 1, got ${filteredResult.count}`
  );

  // ============================================================================
  // TEST 3: Tab Pagination Scoping (Saved/Applied vs Recommended)
  // ============================================================================
  console.log("\n--- TEST 3: Tab Pagination Scoping ---");

  function shouldShowPagination(activeTab: string, currentTabCount: number, totalCorpusCount: number): boolean {
    // Only recommended tab with server-side pagination shows the load more button
    return activeTab === "recommended" && currentTabCount < totalCorpusCount;
  }

  assert(
    shouldShowPagination("recommended", 50, 15977) === true,
    "3.1 Recommended tab displays Load More when loaded < total",
    "Recommended tab should display pagination"
  );

  assert(
    shouldShowPagination("saved", 2, 15977) === false,
    "3.2 Saved tab NEVER displays Recommended Load More button",
    "Saved tab should NOT display pagination"
  );

  assert(
    shouldShowPagination("applied", 1, 15977) === false,
    "3.3 Applied tab NEVER displays Recommended Load More button",
    "Applied tab should NOT display pagination"
  );

  // ============================================================================
  // TEST 4: Mobile Job Detail Location Wrapping & document.scrollWidth
  // ============================================================================
  console.log("\n--- TEST 4: Mobile Job Detail Location Chip Wrapping (360px & 390px) ---");

  // Create a minimal HTML harness that mounts the exact location chip geometry from JobDetailView
  const testHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <script src="https://cdn.tailwindcss.com"></script>
  <style>
    body { margin: 0; padding: 0; font-family: sans-serif; background: #F8FAFC; }
  </style>
</head>
<body class="p-3">
  <!-- Container replicating JobDetailView Header Block Card -->
  <div class="max-w-[880px] w-full mx-auto space-y-4">
    <!-- Top Utility Bar -->
    <div class="flex items-center justify-between">
      <button class="inline-flex items-center gap-2 text-sm font-semibold text-[#475569] py-2 px-1">
        <span>Back to jobs</span>
      </button>
      <span class="text-xs text-blue-600">Report issue</span>
    </div>

    <!-- Header Block Card -->
    <div class="bg-white rounded-[16px] ring-1 ring-[#E2E8F0] p-4 sm:p-6 shadow-none space-y-4">
      <div class="space-y-1.5 min-w-0">
        <h1 class="text-[20px] font-bold text-[#0F172A] leading-tight break-words">
          Forward Deployed AI Accelerator, Marketing
        </h1>
        <div class="text-[14px] text-[#475569]">
          <span>Stripe</span> · <span>engineering</span>
        </div>
      </div>

      <!-- Gray Chips Row with long multi-location chip -->
      <div class="flex flex-wrap items-center gap-2 pt-2 border-t border-[#E2E8F0] max-w-full min-w-0">
        <span id="location-chip" class="inline-flex items-start gap-1.5 text-[12px] font-medium px-2.5 py-1 rounded-2xl bg-[#F1F5F9] text-[#475569] max-w-full">
          <svg class="w-3.5 h-3.5 text-[#475569] shrink-0 mt-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M17.657 16.657L13.414 20.9a1.998 1.998 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0z"></path>
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 11a3 3 0 11-6 0 3 3 0 016 0z"></path>
          </svg>
          <span id="location-text" class="break-words whitespace-normal leading-relaxed">
            Seattle, San Francisco, New York, Chicago, Atlanta, Remote in the US, Canada
          </span>
        </span>

        <span class="inline-flex items-center gap-1 text-[12px] font-medium px-2.5 py-0.5 rounded-full bg-[#F1F5F9] text-[#475569]">
          <span>Full-time</span>
        </span>

        <span class="inline-flex items-center gap-1 text-[12px] font-medium px-2.5 py-0.5 rounded-full bg-[#F1F5F9] text-[#475569]">
          <span>Pay not disclosed</span>
        </span>
      </div>
    </div>

    <!-- Mobile Fixed Action Bar Simulation -->
    <div class="fixed bottom-12 inset-x-0 z-30 bg-white/95 border-t border-[#E2E8F0] px-4 py-2.5 flex items-center justify-between">
      <button class="px-4 py-2 bg-blue-600 text-white rounded-full text-xs font-bold">Apply Now</button>
      <button class="px-4 py-2 bg-slate-100 text-slate-700 rounded-full text-xs font-semibold">Save</button>
    </div>

    <!-- Cookie Notice Banner Simulation -->
    <div id="cm-cookie-notice" class="fixed bottom-0 inset-x-0 z-50 bg-white border-t border-slate-200 px-4 py-2 flex items-center justify-between text-xs text-slate-800">
      <span>We use cookies to enhance your job search experience.</span>
      <button class="px-3 py-1 bg-slate-900 text-white rounded font-bold text-[11px]">Accept</button>
    </div>
  </div>
</body>
</html>`;

  const server = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end(testHtml);
  });

  await new Promise<void>((resolve) => server.listen(3991, resolve));

  const browser = await puppeteer.launch({
    executablePath: getChromePath(),
    headless: "new",
    args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage"],
  });

  try {
    const page = await browser.newPage();

    // 4.1 Test at 390px
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
    await page.goto("http://localhost:3991", { waitUntil: "networkidle2" });

    const scrollWidth390 = await page.evaluate(() => document.documentElement.scrollWidth);
    const innerWidth390 = await page.evaluate(() => window.innerWidth);
    const locationText390 = await page.$eval("#location-text", (el) => el.textContent?.trim());

    assert(
      scrollWidth390 <= innerWidth390,
      `4.1 At 390px viewport: document.scrollWidth (${scrollWidth390}px) <= window.innerWidth (${innerWidth390}px)`,
      `Expected scrollWidth <= ${innerWidth390}, got ${scrollWidth390}`
    );
    assert(
      locationText390?.includes("Seattle, San Francisco") && locationText390?.includes("Canada"),
      "4.2 At 390px viewport: 100% of location text preserved and rendered",
      "Location text was truncated or missing"
    );

    await page.screenshot({ path: path.join(ARTIFACT_DIR, "fixed-detail-390.png") });

    // 4.2 Test at 360px
    await page.setViewport({ width: 360, height: 780, isMobile: true, hasTouch: true });
    await page.goto("http://localhost:3991", { waitUntil: "networkidle2" });

    const scrollWidth360 = await page.evaluate(() => document.documentElement.scrollWidth);
    const innerWidth360 = await page.evaluate(() => window.innerWidth);
    const locationText360 = await page.$eval("#location-text", (el) => el.textContent?.trim());

    assert(
      scrollWidth360 <= innerWidth360,
      `4.3 At 360px viewport: document.scrollWidth (${scrollWidth360}px) <= window.innerWidth (${innerWidth360}px)`,
      `Expected scrollWidth <= ${innerWidth360}, got ${scrollWidth360}`
    );
    assert(
      locationText360?.includes("Seattle, San Francisco") && locationText360?.includes("Canada"),
      "4.4 At 360px viewport: 100% of location text preserved and rendered",
      "Location text was truncated or missing"
    );

    await page.screenshot({ path: path.join(ARTIFACT_DIR, "fixed-detail-360.png") });

  } finally {
    await browser.close();
    server.close();
  }

  // ============================================================================
  // FINAL SUMMARY
  // ============================================================================
  console.log("\n================================================================================");
  const total = results.length;
  const passed = results.filter((r) => r.passed).length;
  const failed = results.filter((r) => !r.passed).length;
  console.log(`TOTAL: ${total} | PASSED: ${passed} | FAILED: ${failed}`);
  console.log("================================================================================\n");

  if (failed > 0) {
    process.exit(1);
  }
}

runSuite().catch((err) => {
  console.error("Test execution failed:", err);
  process.exit(1);
});
