/**
 * Offline test for the Rippling adapter's per-posting detail fetch: payload shape, role+company order,
 * an empty posting at the source, known-row reuse, the per-board cap and the deadline.
 * Fixtures are trimmed copies of live responses (expo board, 13 Dec 2026). Run: npx tsx scripts/test-rippling-detail.ts
 */
import assert from "assert";
import { RipplingAdapter, parseRipplingDetail, parseRipplingPostedAt } from "./adapters/rippling";
import { lastRequestByDomain } from "./utils/polite-fetch";
import { cleanAndTruncateDescription } from "./utils/sanitizer";

const LIST = JSON.stringify({
  items: [
    { id: "j1", name: "Director of Infrastructure", url: "https://ats.rippling.com/expo/jobs/j1", department: { displayName: "Engineering" }, locations: [{ name: "Remote (United States)", countryCode: "US", workplaceType: "REMOTE" }] },
    { id: "j1", name: "Director of Infrastructure", locations: [{ name: "New York, NY", countryCode: "US", workplaceType: "ON_SITE" }] },
    { id: "j2", name: "Web Services Engineer", locations: [{ name: "Remote (United States)", countryCode: "US", workplaceType: "REMOTE" }] },
    { id: "j3", name: "Empty Posting", locations: [{ name: "Remote", countryCode: "US", workplaceType: "REMOTE" }] },
  ],
  page: 0,
  pageSize: 100,
  totalItems: 4,
  totalPages: 1,
});
const EMPTY_HTML = '<meta><p style="font-family:&quot;Basel Grotesk&quot;;margin:4px 0px;"><br></p>';
const DETAIL: Record<string, string> = {
  j1: JSON.stringify({ uuid: "j1", name: "Director of Infrastructure", description: { role: "<p>" + "A".repeat(500) + "</p>", company: "<p>Expo builds tools.</p>" }, employmentType: { label: "SALARIED_FT" }, createdOn: "2026-10-30T09:52:37.770000-07:00" }),
  j2: JSON.stringify({ uuid: "j2", name: "Web Services Engineer", description: { role: EMPTY_HTML, company: "<p>" + "B".repeat(450) + "</p>" } }),
  j3: JSON.stringify({ uuid: "j3", name: "Empty Posting", description: { role: EMPTY_HTML, company: EMPTY_HTML } }),
};

const calls: string[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: any) => {
  const u = String(input);
  calls.push(u);
  if (u.endsWith("/robots.txt")) {
    // api.rippling.com serves no robots.txt; ats.rippling.com only disallows /internal/
    if (new URL(u).hostname === "api.rippling.com") return new Response("Not Found!", { status: 404 });
    return new Response("User-agent: *\nDisallow: /internal/\n", { status: 200 });
  }
  if (u.includes("/api/v2/board/expo/jobs")) return new Response(LIST, { status: 200 });
  const m = /\/api\/ats\/v1\/board\/expo\/jobs\/(\w+)$/.exec(u);
  if (m && DETAIL[m[1]]) return new Response(DETAIL[m[1]], { status: 200 });
  return new Response("not mocked", { status: 404 });
}) as any;

const src = { id: "x", name: "Expo (Rippling)", type: "rippling" as any, target: "expo", enabled: true };
const detailCalls = () => calls.filter((c) => c.includes("/api/ats/v1/board/"));

(async () => {
  // payload shape: role first, then the company blurb; a string body is taken as-is; nothing means null
  assert.strictEqual(parseRipplingDetail({ description: { role: "<p>R</p>", company: "<p>C</p>" } }), "<p>R</p>\n\n<p>C</p>");
  assert.strictEqual(parseRipplingDetail({ description: "plain" }), "plain");
  // the parse returns raw HTML; an empty posting is caught when it is cleaned
  assert.strictEqual(cleanAndTruncateDescription(parseRipplingDetail({ description: { role: EMPTY_HTML, company: EMPTY_HTML } }), 4000), null);
  assert.strictEqual(parseRipplingDetail({}), null);
  assert.strictEqual(parseRipplingDetail(null), null);

  // createdOn is the only posting date this source publishes; the list has none
  assert.strictEqual(parseRipplingPostedAt({ createdOn: "2026-10-30T09:52:37.770000-07:00" }), "2026-10-30T16:52:37.770Z");
  assert.strictEqual(parseRipplingPostedAt({ createdOn: "not a date" }), null);
  assert.strictEqual(parseRipplingPostedAt({}), null);

  const jobs = await new RipplingAdapter().fetchJobs(src as any);
  assert.strictEqual(jobs.length, 3, "one row per job id, not per location");
  const byId = new Map(jobs.map((j) => [j.source_job_id, j]));
  assert.strictEqual(byId.get("expo-j1")!.location, "Remote (United States); New York, NY");
  assert.ok((byId.get("expo-j1")!.description || "").startsWith("A".repeat(50)), "the role body comes first");
  assert.ok((byId.get("expo-j1")!.description || "").includes("Expo builds tools."), "the company blurb is kept");
  assert.ok((byId.get("expo-j2")!.description || "").includes("B".repeat(50)), "a company-only posting still gets a body");
  assert.strictEqual(byId.get("expo-j3")!.description, null, "an empty posting at the source stays without a body");
  assert.strictEqual(byId.get("expo-j1")!.posted_at, "2026-10-30T16:52:37.770Z", "posted_at comes from the detail's createdOn");
  assert.strictEqual(byId.get("expo-j2")!.posted_at, null, "a detail with no createdOn stays undated");
  assert.strictEqual(byId.get("expo-j1")!.job_type, "full-time", "the verified SALARIED_FT detail code is mapped");
  assert.strictEqual(byId.get("expo-j2")!.job_type, null, "no schedule is invented when the detail has no label");

  assert.strictEqual(detailCalls().length, 3, "one detail request per posting");
  assert.ok(detailCalls().every((c) => c.startsWith("https://api.rippling.com/")), "details come from the v1 host");
  assert.ok(calls.includes("https://api.rippling.com/robots.txt"), "api.rippling.com is governed by its own robots.txt");
  assert.ok(!calls.includes("https://rippling.com/robots.txt"), "the marketing site's Disallow: /api must not govern the api host");

  // A stored body is reused and never re-fetched. A stored stub IS fetched now (23 Dec 2026): it used to be counted as
  // backlog and skipped, which is how 16.0% of the corpus ended up with no description and no run reaching it. The
  // posting with no stored row at all is fetched first.
  calls.length = 0;
  lastRequestByDomain.clear();
  const known = new Map<string, any>([
    ["expo-j1", { description: "C".repeat(600) }],
    ["expo-j2", { description: "short" }],
  ]);
  const reused = await new RipplingAdapter().fetchJobs(src as any, { knownJobs: known } as any);
  assert.strictEqual(reused.length, 3);
  assert.strictEqual(detailCalls().length, 2, "the unseen posting and the stored stub are both fetched; the stored body is not");
  assert.ok(detailCalls()[0].endsWith("/jobs/j3"), "the unseen posting is fetched first");
  assert.ok(detailCalls()[1].endsWith("/jobs/j2"), "then the stored row whose body is a stub");
  assert.strictEqual(reused.find((j) => j.source_job_id === "expo-j1")!.description, null, "a stored body is not re-emitted");
  assert.strictEqual(reused.find((j) => j.source_job_id === "expo-j1")!.job_type, null, "a skipped detail does not invent a replacement type");

  // per-board cap
  calls.length = 0;
  lastRequestByDomain.clear();
  const capped = new RipplingAdapter();
  capped.maxDetailFetchesPerBoard = 1;
  await capped.fetchJobs(src as any);
  assert.strictEqual(detailCalls().length, 1, "the per-board cap bounds detail requests");

  // deadline: no new detail starts once the budget is spent
  calls.length = 0;
  lastRequestByDomain.clear();
  // the clock starts at 0 for the list call and is already past the 60% budget when details are considered
  let tick = 0;
  const late = await new RipplingAdapter().fetchJobs(src as any, { timeoutMs: 10_000, now: () => (tick++ === 0 ? 0 : 10_000) } as any);
  assert.strictEqual(detailCalls().length, 0, "an expired budget starts no detail request");
  assert.strictEqual(late.length, 3, "the board still lists");

  globalThis.fetch = realFetch;
  console.log("rippling detail test: all passed");
})().catch((e) => {
  globalThis.fetch = realFetch;
  console.error(e);
  process.exit(1);
});
