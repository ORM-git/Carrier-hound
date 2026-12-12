#!/usr/bin/env node
/**
 * Live check for the legacy job URL: /jobs/detail?id=<id> must end at /jobs?id=<id> with a 200.
 *
 * This exists because the static guard can only prove what the redirect table says. It cannot prove the host
 * honours it, and the 12 Dec outage was exactly that gap: two "fixed" reports were based on a build number and
 * a curl that followed redirects, while the served response looped 308 to itself.
 *
 * Run against a live host:
 *   node scripts/check-jobs-detail-route.cjs https://careermonke.com
 * Exits 1 on any failure, so it can gate a deploy check.
 */
const base = (process.argv[2] || "https://careermonke.com").replace(/\/$/, "");
const id = process.argv[3] || "smoke-test-id";
const target = `${base}/jobs/detail?id=${encodeURIComponent(id)}`;

(async () => {
  const first = await fetch(target, { redirect: "manual" });
  const location = first.headers.get("location") || "";
  const problems = [];

  if (first.status < 300 || first.status >= 400) {
    problems.push(`expected a redirect from ${target}, got ${first.status}`);
  }
  if (location && !location.includes("/jobs")) {
    problems.push(`redirect target is not the feed: ${location}`);
  }
  if (location && !location.includes(`id=${encodeURIComponent(id)}`)) {
    problems.push(`redirect dropped the query string: ${location} (a link to a specific job would land on the generic feed)`);
  }

  // Follow it once, with a hard cap, so a loop fails here instead of in a browser.
  let hops = 0;
  let url = target;
  let last = null;
  while (hops < 10) {
    const res = await fetch(url, { redirect: "manual" });
    last = res;
    if (res.status >= 300 && res.status < 400) {
      const next = res.headers.get("location");
      if (!next) break;
      hops += 1;
      url = new URL(next, url).toString();
      continue;
    }
    break;
  }
  if (hops >= 10) problems.push(`still redirecting after 10 hops at ${url}`);
  if (last && last.status !== 200) problems.push(`final response is ${last.status}, expected 200, at ${url}`);
  if (!url.includes(`id=${encodeURIComponent(id)}`)) problems.push(`final URL lost the id: ${url}`);

  if (problems.length) {
    console.error(`FAIL ${target}`);
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  console.log(`PASS ${target} -> ${url} (${last.status}, ${hops} hop${hops === 1 ? "" : "s"})`);
})();
