/**
 * Offline test: robots.txt for ats.rippling.com is read from that host, not from rippling.com.
 * Other hosts keep the registrable-domain behavior. Run: npx tsx scripts/test-polite-fetch-robots-host.ts
 */
import assert from "assert";
import { isAllowedByRobotsTxt, robotsCache } from "./utils/polite-fetch";

const calls: string[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: any) => {
  const u = String(input);
  calls.push(u);
  if (u === "https://rippling.com/robots.txt") return new Response("User-agent: *\nDisallow: /api\n", { status: 200 });
  if (u === "https://ats.rippling.com/robots.txt") return new Response("User-agent: *\nDisallow: /internal/\n", { status: 200 });
  return new Response("", { status: 404 });
}) as any;

(async () => {
  robotsCache.clear();
  assert.equal(await isAllowedByRobotsTxt("https://ats.rippling.com/api/v2/board/x/jobs?page=0"), true);
  assert.equal(await isAllowedByRobotsTxt("https://ats.rippling.com/internal/x"), false);
  assert.ok(calls.includes("https://ats.rippling.com/robots.txt"));
  // Negative control: a sibling host still uses the registrable domain rules.
  assert.equal(await isAllowedByRobotsTxt("https://www.rippling.com/api/x"), false);
  assert.ok(calls.includes("https://rippling.com/robots.txt"));
  globalThis.fetch = realFetch;
  console.log("polite-fetch robots host test: 4 passed");
})().catch((e) => { console.error(e); process.exit(1); });
