/**
 * CareerMonke Search API Rate Limit Verification
 * Tests 30 req/60s per client IP in jobs-search handler.
 * Run with: npx tsx scripts/test-search-ratelimit.ts
 * Run negative control: npx tsx scripts/test-search-ratelimit.ts --negative-control
 */

import {
  createHandler,
  _resetSearchRateLimitStore,
  _setSearchRateLimitConfig,
} from "../netlify/functions/jobs-search";

const emptyPage = { data: [], count: 0, error: null };
const searchHandler = createHandler({
  getSupabaseAdmin: () => ({
    from: () => ({
      select() { return this; },
      or() { return this; },
      eq() { return this; },
      order() { return this; },
      limit: () => emptyPage,
      range: () => emptyPage,
    }),
  }),
});

const IS_NEGATIVE_CONTROL = process.argv.includes("--negative-control");

async function runRateLimitTests() {
  console.log("===============================================================================");
  console.log("            CAREERMONKE SEARCH API RATE LIMIT VERIFICATION SUITE              ");
  console.log("===============================================================================\n");

  _resetSearchRateLimitStore();

  if (IS_NEGATIVE_CONTROL) {
    console.log("⚠️ [NEGATIVE CONTROL MODE ACTIVE]: Setting maxRequests = 1000 in memory...");
    _setSearchRateLimitConfig(1000);
  }

  const primaryIp = "198.51.100.42";
  const secondaryIp = "203.0.113.19";

  console.log(`Sending 35 consecutive requests from client IP: ${primaryIp}...\n`);

  const statuses: number[] = [];
  const missingRetryAfter: number[] = [];

  for (let i = 1; i <= 35; i++) {
    const event: any = {
      httpMethod: "GET",
      headers: {
        "x-forwarded-for": primaryIp,
        origin: "https://careermonke.com",
      },
      queryStringParameters: {
        q: "engineer",
        pageSize: "1",
      },
    };

    const res = await searchHandler(event);
    statuses.push(res.statusCode);
    if (res.statusCode === 429 && !res.headers?.["Retry-After"]?.trim()) {
      missingRetryAfter.push(i);
    }
  }

  // Secondary IP test
  console.log(`Testing secondary client IP: ${secondaryIp} (should not be impacted)...`);
  const secEvent: any = {
    httpMethod: "GET",
    headers: {
      "x-forwarded-for": secondaryIp,
      origin: "https://careermonke.com",
    },
    queryStringParameters: { pageSize: "1" },
  };
  const secRes = await searchHandler(secEvent);
  console.log(`Secondary IP Status: ${secRes.statusCode} (${secRes.statusCode === 200 ? "PASS: Isolated" : "FAIL"})\n`);

  const count200 = statuses.filter((status) => status === 200).length;
  const count429 = statuses.filter((status) => status === 429).length;

  console.log("SUMMARY COUNTS:");
  console.log(`- Total calls:       35`);
  console.log(`- 200 OK:            ${count200}`);
  console.log(`- 429 Rate Limited:  ${count429}`);
  console.log(`- Secondary IP (200): ${secRes.statusCode === 200 ? "YES" : "NO"}\n`);

  if (missingRetryAfter.length) {
    throw new Error(`Missing Retry-After on calls ${missingRetryAfter.join(", ")}`);
  }
  const wrongCall = statuses.findIndex((status, i) => status !== (i < 30 ? 200 : 429));
  if (wrongCall !== -1 || secRes.statusCode !== 200) {
    console.error(`FAIL: Expected 30 x 200 followed by 5 x 429 and secondary IP 200.`);
    if (wrongCall !== -1) console.error(`First mismatch at call ${wrongCall + 1}: HTTP ${statuses[wrongCall]}`);
    process.exit(1);
  }

  console.log("🎉 ALL RATE LIMIT CHECKS PASSED: Exactly 30 requests permitted per 60s, 429 returned with Retry-After header, secondary IP isolated.");
  process.exit(0);
}

runRateLimitTests().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
