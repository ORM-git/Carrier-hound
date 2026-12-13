/**
 * Offline test for the Manatal adapter: pagination by page number, count reporting, page cap. Fixtures are synthetic.
 * Run: npx tsx scripts/test-manatal-adapter.ts
 *
 * A board that reports a total above the cap is capped and says so. A board that reaches its own total is complete.
 * A board that reports no usable total and fills every page cannot be known to be complete, so it is capped too.
 */
import assert from "assert";
import { ManatalAdapter, MANATAL_SLUG_RE, MANATAL_MAX_PAGES } from "./adapters/manatal";
import { ROBOTS_OWN_HOSTS, lastRequestByDomain } from "./utils/polite-fetch";

const calls: string[] = [];
const realFetch = globalThis.fetch;
const mk = (n: number, off: number) => Array.from({ length: n }, (_, i) => ({ hash: `H${off + i}`, position_name: `Role ${off + i}`, description: "<p>Do things</p>", location_display: "Colombo, Sri Lanka", is_remote: i % 2 === 0, contract_details: "full_time" }));

// count is what the provider claims. A board with 100 results on every page and a count above the cap is genuinely
// capped; a board whose count equals what it serves is complete; a board with no integer count is unknown.
const BOARDS: Record<string, { count: number | null; perPage: number }> = {
  small: { count: 2, perPage: 100 },
  exact: { count: 250, perPage: 100 },
  "big-co": { count: 9000, perPage: 100 },
  unknown: { count: null, perPage: 100 },
};

// This test runs offline and is not about politeness: clear the per-host floor after every response so the
// 2s api.manatal.com interval does not stretch a 124-request fixture into minutes.
const noThrottle = () => { lastRequestByDomain.set("manatal.com", 0); lastRequestByDomain.set("api.manatal.com", 0); };

globalThis.fetch = (async (input: any) => {
  const u = String(input);
  calls.push(u);
  noThrottle();
  if (u.endsWith("/robots.txt")) return new Response("", { status: 404 });
  const slug = /career-page\/([^/]+)\//.exec(u)![1];
  const page = Number(/page=(\d+)/.exec(u)![1]);
  const board = BOARDS[slug];
  if (!board) return new Response("not found", { status: 404 });
  const remaining = board.count === null ? board.perPage : Math.max(0, board.count - (page - 1) * board.perPage);
  const n = Math.min(board.perPage, remaining);
  const body: any = { next: "https://core.api.manatal.com/x", results: mk(n, (page - 1) * board.perPage) };
  if (board.count !== null) body.count = board.count;
  else body.count = "many"; // non-integer: the adapter must not read this as a total
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}) as any;

(async () => {
  const ad = new ManatalAdapter();
  const src = (slug: string) => ({ id: `m-${slug}`, name: `${slug} Co`, type: "manatal" as any, target: slug, enabled: true });

  // A board smaller than one page.
  const ctx: any = {};
  const small = await ad.fetchJobs(src("small"), ctx);
  assert.strictEqual(small.length, 2);
  assert.strictEqual(small[0].apply_url, "https://www.careers-page.com/small/job/H0");
  assert.strictEqual(small[0].remote, true);
  assert.strictEqual(ctx.report.reportedTotal, 2);
  assert.strictEqual(ctx.report.truncated, undefined, "a board that reaches its own total is not truncated");

  // A board that ends exactly on its own total, past the first page.
  const exactCtx: any = {};
  const exact = await ad.fetchJobs(src("exact"), exactCtx);
  assert.strictEqual(exact.length, 250, "reads every job the board reports");
  assert.strictEqual(exactCtx.report.pages.length, 3, "100 + 100 + 50");
  assert.strictEqual(exactCtx.report.truncated, undefined, "a complete board reports no truncation");

  // A board that reports more jobs than the page cap allows.
  const big: any = {};
  const bigJobs = await ad.fetchJobs(src("big-co"), big);
  assert.strictEqual(bigJobs.length, MANATAL_MAX_PAGES * 100, "capped at the page limit");
  assert.strictEqual(big.report.reportedTotal, 9000, "the API count is reported so a capped board is not complete");
  assert.deepStrictEqual(big.report.truncated, { fetched: MANATAL_MAX_PAGES * 100, reportedTotal: 9000 }, "a capped board reports truncated");

  // A board that reports no usable count and fills every page: unknown is not complete.
  const unknown: any = {};
  const unknownJobs = await ad.fetchJobs(src("unknown"), unknown);
  assert.strictEqual(unknownJobs.length, MANATAL_MAX_PAGES * 100, "still stops at the page limit");
  assert.strictEqual(unknown.report.reportedTotal, null, "no total is invented from a non-integer count");
  assert.deepStrictEqual(unknown.report.truncated, { fetched: MANATAL_MAX_PAGES * 100, reportedTotal: null }, "unknown count with the cap reached is truncated");

  assert(!calls.some((c) => c.includes("core.api.manatal.com")), "the next link is never followed");
  assert(calls.every((c) => !c.includes("/robots.txt") || c.includes("api.manatal.com")), "robots read from the API host itself");
  await assert.rejects(() => ad.fetchJobs({ id: "x", name: "X", type: "manatal" as any, target: "a/b", enabled: true }), /slug/);
  assert(MANATAL_SLUG_RE.test("3axislabs-2") && !MANATAL_SLUG_RE.test("A B"));
  assert(ROBOTS_OWN_HOSTS.has("api.manatal.com"));
  globalThis.fetch = realFetch;
  console.log("manatal adapter test: all passed");
})().catch((e) => { console.error(e); process.exit(1); });
