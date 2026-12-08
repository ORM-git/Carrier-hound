/**
 * Offline test for the Softgarden adapter: row parsing, title cleanup, date, single-page read, unsolicited filter,
 * per-tenant robots (skip, missing, once per host). Fixtures are synthetic. Run: npx tsx scripts/test-softgarden-adapter.ts
 */
import assert from "assert";
import { SoftgardenAdapter, SOFTGARDEN_SLUG_RE, parseSoftgardenRows, cleanSoftgardenTitle } from "./adapters/softgarden";
import { parseRobotsDisallows, robotsBlocks } from "./utils/tenant-robots";

const calls: string[] = [];
const realFetch = globalThis.fetch;
const row = (id: number, title: string, date: string, locs: string[]) => `<div class="matchElement" id="job_id_${id}">
  <div class="matchValue date">${date}</div><div target="_blank" class="matchValue title"><a href="../job/${id}/Slug-${id}?jobDbPVId=1&amp;l=de" target="_blank">${title}</a></div><div class="matchValue jobcategory">Produktion</div><div class="matchValue ProjectGeoLocationCity"><div><div class="location-container">${locs.map((l) => `<span class="location-view-item">${l}</span>`).join("")}</div></div></div></div>`;
const listing = (rows: string[]) => `<html><div id="x">${rows.join("")}</div><ul id="job-search-pagination" class="taloom-pager"></ul></html>`;
globalThis.fetch = (async (input: any) => {
  const u = String(input);
  calls.push(u);
  const host = new URL(u).hostname.split(".")[0];
  if (u.endsWith("/robots.txt")) {
    if (host === "blocked") return new Response("User-agent: *\nDisallow: /\n", { status: 200 });
    if (host === "norobots") return new Response("", { status: 404 });
    return new Response("User-agent: *\nDisallow: /api/\nDisallow: /apply/\nDisallow: /apply-choice*\nDisallow: /*/widgets/\n", { status: 200 });
  }
  if (host === "empty") return new Response(listing([]), { status: 200 });
  return new Response(listing([
    row(1, "Softwareentwickler (m/w/d) Backend", "26.11.26", ["Düsseldorf", "Köln", "Düsseldorf"]),
    row(2, "Initiativbewerbung", "01.01.26", ["Berlin"]),
    row(3, "Elektroniker &amp; Techniker (w/m/d)", "25.11.2026", ["Bruchsal"]),
    row(1, "Duplicate id", "26.11.26", ["X"]),
  ]), { status: 200 });
}) as any;

(async () => {
  assert.strictEqual(cleanSoftgardenTitle("Lehrling Elektronik (m/w/d)"), "Lehrling Elektronik");
  assert.strictEqual(cleanSoftgardenTitle("Teamleitung Quality (m/d/w) "), "Teamleitung Quality");
  assert.strictEqual(cleanSoftgardenTitle("Project Manager (f/m/x/d)"), "Project Manager");
  assert.strictEqual(cleanSoftgardenTitle("Engineer (Mechanical)"), "Engineer (Mechanical)");
  const rows = parseSoftgardenRows(listing([row(7, "A (m/w/d)", "26.11.26", ["Ulm"])]));
  assert.deepStrictEqual(rows[0], { id: "7", slug: "Slug-7", title: "A", date: "2026-11-26T00:00:00.000Z", location: "Ulm", category: "Produktion" });

  const ad = new SoftgardenAdapter();
  const ctx: any = {};
  const jobs = await ad.fetchJobs({ id: "sg-ok", name: "Ok GmbH", type: "softgarden" as any, target: "ok-gmbh", enabled: true }, ctx);
  assert.strictEqual(jobs.length, 2, "unsolicited application and duplicate id dropped");
  assert.strictEqual(jobs[0].title, "Softwareentwickler Backend");
  assert.strictEqual(jobs[0].location, "Düsseldorf, Köln");
  assert.strictEqual(jobs[0].apply_url, "https://ok-gmbh.softgarden.io/job/1/Slug-1");
  assert.strictEqual(jobs[0].source_job_id, "ok-gmbh-1");
  assert.strictEqual(jobs[0].posted_at as any, "2026-11-26T00:00:00.000Z");
  assert.strictEqual(jobs[1].posted_at as any, "2026-11-25T00:00:00.000Z");
  assert.strictEqual(jobs[1].title, "Elektroniker & Techniker");
  assert.strictEqual(ctx.report.pages.length, 1, "one GET per board");
  assert.strictEqual(calls.filter((c) => c.includes("ok-gmbh") && !c.endsWith("/robots.txt")).length, 1);
  assert(!calls.some((c) => /\/(api|apply|rest)\b/.test(new URL(c).pathname)), "disallowed paths never requested");

  await assert.rejects(() => ad.fetchJobs({ id: "b", name: "B", type: "softgarden" as any, target: "blocked", enabled: true }), /robots/);
  assert(!calls.some((c) => c.includes("blocked.softgarden.io") && !c.endsWith("/robots.txt")), "a disallowed tenant is never fetched");
  assert.strictEqual((await ad.fetchJobs({ id: "n", name: "N", type: "softgarden" as any, target: "norobots", enabled: true })).length, 2, "no robots.txt means allowed");
  assert.deepStrictEqual(await ad.fetchJobs({ id: "e", name: "E", type: "softgarden" as any, target: "empty", enabled: true }), []);
  await ad.fetchJobs({ id: "ok2", name: "Ok GmbH", type: "softgarden" as any, target: "ok-gmbh", enabled: true });
  assert.strictEqual(calls.filter((c) => c === "https://ok-gmbh.softgarden.io/robots.txt").length, 1, "robots read once per host per process");
  await assert.rejects(() => ad.fetchJobs({ id: "x", name: "X", type: "softgarden" as any, target: "a/b", enabled: true }), /tenant/);
  assert(SOFTGARDEN_SLUG_RE.test("4wheels") && !SOFTGARDEN_SLUG_RE.test("A B"));

  const rules = parseRobotsDisallows("User-agent: Googlebot\nDisallow: /\n\nUser-agent: *\nDisallow: /api/ # c\nDisallow: /apply-choice*\nDisallow: /*/widgets/\nDisallow: /x$");
  assert.deepStrictEqual(rules, ["/api/", "/apply-choice*", "/*/widgets/", "/x$"]);
  assert(robotsBlocks(rules, "/apply-choice-2") && robotsBlocks(rules, "/de/widgets/a") && robotsBlocks(rules, "/x") && !robotsBlocks(rules, "/xy") && !robotsBlocks(rules, "/de/vacancies"));
  globalThis.fetch = realFetch;
  console.log("softgarden adapter test: all passed");
})().catch((e) => { console.error(e); process.exit(1); });
