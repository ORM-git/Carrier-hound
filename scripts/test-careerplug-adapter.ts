/**
 * Offline test for the CareerPlug adapter: HTML row parsing, ?page=N pagination, page cap, slug validation.
 * Fixtures are synthetic. Run: npx tsx scripts/test-careerplug-adapter.ts
 */
import assert from "assert";
import { CareerPlugAdapter, CAREERPLUG_SLUG_RE, CAREERPLUG_MAX_PAGES, parseCareerPlugRows, parseCareerPlugPostedAt, parseRobotsDisallows } from "./adapters/careerplug";

const calls: string[] = [];
const realFetch = globalThis.fetch;
const row = (id: number, title: string, loc: string) => `<div style="background-color: #326dd2;"><a aria-label="${title} in X" href="/jobs/${id}"><div class="row"><div class="job-title col-sm-9"><span class="name">${title}</span></div><div class="job-location col-md-3">
        <div>
          <span class='job-row-title hidden-md hidden-lg'>Location:</span>
          ${loc}
        </div>
      </div></div></a></div>`;
const page = (n: number, off: number) => `<div id="job_table">${Array.from({ length: n }, (_, i) => row(off + i, `Role ${off + i} &amp; Co`, "OR-Gresham-97030")).join("")}</div>`;
// The posting page: body in div.job-description-container, date in the one JSON-LD JobPosting block (live shape,
// culligan-careers 13 Dec 2026: datePosted "2026-12-11T14:19:35+00:00").
const detailPage = (id: string, datePosted?: string) =>
  `<html><head><script type="application/ld+json">${JSON.stringify({
    "@context": "https://schema.org",
    "@type": "JobPosting",
    title: `Role ${id}`,
    ...(datePosted ? { datePosted } : {}),
  })}</script></head><body><div class="job-description-container"><p>${"D".repeat(500)}</p></div></body></html>`;
globalThis.fetch = (async (input: any) => {
  const u = String(input);
  calls.push(u);
  if (u.endsWith("/robots.txt")) {
    const h = new URL(u).hostname.split(".")[0];
    if (h === "blocked") return new Response("User-agent: *\nDisallow: /jobs\n", { status: 200 });
    if (h === "pagesblocked") return new Response("User-agent: CareerMonkeBot\nDisallow: /jobs?page=\n", { status: 200 });
    if (h === "norobots") return new Response("", { status: 404 });
    return new Response("User-agent: *\nDisallow: /j/\nDisallow: /jobs.js\n", { status: 200 });
  }
  const host = new URL(u).hostname.split(".")[0];
  const detail = /\/jobs\/(\d+)$/.exec(u);
  // Job 100 is dated, 101 answers with a JobPosting that carries no datePosted.
  if (detail) return new Response(detailPage(detail[1], detail[1] === "100" ? "2026-12-11T14:19:35+00:00" : undefined), { status: 200 });
  const p = Number(/page=(\d+)/.exec(u)?.[1] || 1);
  if (host === "small" || host === "norobots") return new Response(page(2, 100), { status: 200 });
  if (host === "empty") return new Response("<div id=\"job_table\"></div>", { status: 200 });
  return new Response(page(30, p * 1000), { status: 200 });
}) as any;

(async () => {
  const rows = parseCareerPlugRows(page(2, 5));
  assert.strictEqual(rows.length, 2);
  assert.strictEqual(rows[0].title, "Role 5 & Co");
  assert.strictEqual(rows[0].location, "Gresham, OR");
  assert.strictEqual(parseCareerPlugRows(row(9, "Remote Role", "Remote")).at(0)!.location, "Remote");

  // datePosted parsing: the one JobPosting block, an array of nodes, a malformed block, a non-JobPosting block
  assert.strictEqual(parseCareerPlugPostedAt(detailPage("1", "2026-12-11T14:19:35+00:00")), "2026-12-11T14:19:35.000Z");
  assert.strictEqual(parseCareerPlugPostedAt(detailPage("1")), null);
  assert.strictEqual(parseCareerPlugPostedAt('<script type="application/ld+json">{"@type":"Organization","datePosted":"2026-12-11"}</script>'), null, "only a JobPosting block counts");
  assert.strictEqual(parseCareerPlugPostedAt('<script type="application/ld+json">{not json</script>'), null, "a malformed block is not a date");
  assert.strictEqual(parseCareerPlugPostedAt('<script type="application/ld+json">[{"@type":"JobPosting","datePosted":"nope"}]</script>'), null, "an unparseable date stays null");
  assert.strictEqual(parseCareerPlugPostedAt(""), null);

  const ad = new CareerPlugAdapter();
  const ctx: any = {};
  const small = await ad.fetchJobs({ id: "cp-small", name: "Small Co", type: "careerplug" as any, target: "small", enabled: true }, ctx);
  assert.strictEqual(small.length, 2);
  assert.strictEqual(small[0].apply_url, "https://small.careerplug.com/jobs/100");
  assert.strictEqual(small[0].source_job_id, "small-100");
  assert.ok((small[0].description || "").includes("D".repeat(100)), "body from the posting page");
  assert.strictEqual(small[0].posted_at, "2026-12-11T14:19:35.000Z", "posted_at from the JSON-LD datePosted");
  assert.strictEqual(small[1].posted_at, null, "a JobPosting with no datePosted leaves posted_at null");
  assert.strictEqual(ctx.report.pages.length, 1, "a short page is the last page");

  const big = await ad.fetchJobs({ id: "cp-big", name: "Big Co", type: "careerplug" as any, target: "big-co", enabled: true });
  assert.strictEqual(big.length, CAREERPLUG_MAX_PAGES * 30, "capped at the page limit");
  assert(calls.filter((c) => c.includes("big-co") && !c.endsWith("/robots.txt")).every((c) => c.includes("/jobs")), "only /jobs paths are requested");
  assert(!calls.some((c) => c.includes("/j/") || c.includes("jobs.js") || c.includes("/apply")), "disallowed paths never requested");

  assert.deepStrictEqual(parseRobotsDisallows("User-agent: Googlebot\nDisallow: /\n\nUser-agent: *\nDisallow: /j/ # c\nAllow: /jobs"), ["/j/"]);
  await assert.rejects(() => ad.fetchJobs({ id: "b", name: "B", type: "careerplug" as any, target: "blocked", enabled: true }), /robots/);
  await assert.rejects(() => ad.fetchJobs({ id: "pb", name: "PB", type: "careerplug" as any, target: "pagesblocked", enabled: true }), /robots/);
  assert.strictEqual((await ad.fetchJobs({ id: "nr", name: "NR", type: "careerplug" as any, target: "norobots", enabled: true })).length, 2, "no robots.txt means allowed");
  assert(!calls.some((c) => c.includes("blocked.careerplug.com/jobs")), "a disallowed tenant is never fetched");
  assert.strictEqual(calls.filter((c) => c === "https://small.careerplug.com/robots.txt").length, 1, "robots read once per slug per process");
  assert.deepStrictEqual(await ad.fetchJobs({ id: "cp-e", name: "E", type: "careerplug" as any, target: "empty", enabled: true }), []);
  await assert.rejects(() => ad.fetchJobs({ id: "x", name: "X", type: "careerplug" as any, target: "a/b", enabled: true }), /tenant/);
  assert(CAREERPLUG_SLUG_RE.test("a-e-plumbing-heating-air") && !CAREERPLUG_SLUG_RE.test("A B"));
  globalThis.fetch = realFetch;
  console.log("careerplug adapter test: all passed");
})().catch((e) => { console.error(e); process.exit(1); });
