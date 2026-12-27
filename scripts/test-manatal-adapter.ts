/**
 * Offline test for the Manatal adapter: pagination by page number, count reporting, page cap. Fixtures are synthetic.
 * Run: npx tsx scripts/test-manatal-adapter.ts
 */
import assert from "assert";
import { ManatalAdapter, MANATAL_SLUG_RE, MANATAL_MAX_PAGES } from "./adapters/manatal";
import { ROBOTS_OWN_HOSTS } from "./utils/polite-fetch";

const calls: string[] = [];
const realFetch = globalThis.fetch;
const mk = (n: number, off: number) => Array.from({ length: n }, (_, i) => ({ hash: `H${off + i}`, position_name: `Role ${off + i}`, description: "<p>Do things</p>", location_display: "Colombo, Sri Lanka", is_remote: i % 2 === 0, contract_details: "full_time" }));
globalThis.fetch = (async (input: any) => {
  const u = String(input);
  calls.push(u);
  if (u.endsWith("/robots.txt")) return new Response("", { status: 404 });
  const slug = /career-page\/([^/]+)\//.exec(u)![1];
  const page = Number(/page=(\d+)/.exec(u)![1]);
  if (slug === "small") return new Response(JSON.stringify({ count: 2, next: null, results: mk(2, 0) }), { status: 200, headers: { "content-type": "application/json" } });
  const results = mk(100, (page - 1) * 100);
  return new Response(JSON.stringify({ count: 900, next: "https://core.api.manatal.com/x", results }), { status: 200, headers: { "content-type": "application/json" } });
}) as any;

(async () => {
  const ad = new ManatalAdapter();
  const ctx: any = {};
  const small = await ad.fetchJobs({ id: "m-small", name: "Small Co", type: "manatal" as any, target: "small", enabled: true }, ctx);
  assert.strictEqual(small.length, 2);
  assert.strictEqual(small[0].apply_url, "https://www.careers-page.com/small/job/H0");
  assert.strictEqual(small[0].remote, true);
  assert.strictEqual(small[0].job_type, "full-time");
  assert.strictEqual(ctx.report.reportedTotal, 2);
  const big: any = {};
  const bigJobs = await ad.fetchJobs({ id: "m-big", name: "Big Co", type: "manatal" as any, target: "big-co", enabled: true }, big);
  assert.strictEqual(bigJobs.length, MANATAL_MAX_PAGES * 100, "capped at the page limit");
  assert.strictEqual(big.report.reportedTotal, 900, "the API count is reported so a capped board is not complete");
  assert(!calls.some((c) => c.includes("core.api.manatal.com")), "the next link is never followed");
  assert(calls.every((c) => !c.includes("/robots.txt") || c.includes("api.manatal.com")), "robots read from the API host itself");
  await assert.rejects(() => ad.fetchJobs({ id: "x", name: "X", type: "manatal" as any, target: "a/b", enabled: true }), /slug/);
  assert(MANATAL_SLUG_RE.test("3axislabs-2") && !MANATAL_SLUG_RE.test("A B"));
  assert(ROBOTS_OWN_HOSTS.has("api.manatal.com"));
  globalThis.fetch = realFetch;
  console.log("manatal adapter test: all passed");
})().catch((e) => { console.error(e); process.exit(1); });
