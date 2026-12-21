/**
 * Offline test: a challenged v2 board API does not cost the board.
 *
 * Measured on 21 Dec 2026: ats.rippling.com answered 403 (`cf-mitigated: challenge`) to every request, paced or not,
 * while api.rippling.com answered 200 with the whole board from its v1 list. So the adapter reads v2 first and, on a
 * challenge, reads the same board from v1 - and the rest of the process goes straight to v1 rather than paying a
 * refused request per board.
 *
 * Three things are pinned here: the fallback returns the board's jobs, the second board never knocks on the
 * challenged host again, and the v1 list shape (a bare array keyed by `uuid`, one location label, no workplaceType)
 * is mapped without inventing fields it does not carry.
 *
 * Run: npx tsx scripts/test-rippling-list-fallback.ts
 */
import assert from "assert";
import { RipplingAdapter, ripplingItemsFromV1, resetRipplingListState } from "./adapters/rippling";

// --- the v1 list shape -------------------------------------------------------------------------------------------
const mapped = ripplingItemsFromV1([
  { uuid: "u1", name: "Account Executive ", url: "https://ats.rippling.com/acme/jobs/u1", department: { id: "Sales", label: "Sales" }, workLocation: { id: "Remote (Egypt)", label: "Remote (Egypt)" } },
  { uuid: "u2", name: "Office Manager", workLocation: "Austin, TX" },
  { uuid: "", name: "no id" },
  { name: "no uuid field" },
  null,
]);
assert.strictEqual(mapped.length, 2, "a row without a uuid is dropped, not carried as an empty job");
assert.strictEqual(mapped[0].id, "u1");
assert.strictEqual(mapped[0].locations?.[0]?.name, "Remote (Egypt)", "the location label is the location");
assert.strictEqual(mapped[0].department?.displayName, "Sales");
assert.strictEqual((mapped[0] as any).workLocationType, undefined, "no workplaceType is invented for a field v1 does not publish");
assert.strictEqual(mapped[1].locations?.[0]?.name, "Austin, TX", "a string workLocation is read as the label");
assert.deepStrictEqual(ripplingItemsFromV1({ items: [{ uuid: "u3", name: "Wrapped" }] }).map((i) => i.id), ["u3"], "a wrapped payload is unwrapped");
assert.deepStrictEqual(ripplingItemsFromV1(null), [], "nothing readable means no rows, not a throw");

// --- the fallback ------------------------------------------------------------------------------------------------
const V1_LIST = JSON.stringify([
  { uuid: "j1", name: "Director of Infrastructure", url: "https://ats.rippling.com/acme/jobs/j1", department: { label: "Engineering" }, workLocation: { label: "Remote (United States)" } },
]);
const DETAIL = (uuid: string) =>
  JSON.stringify({ uuid, name: uuid, description: { role: "<p>" + "Body for " + uuid + ". ".repeat(40) + "</p>" }, employmentType: { label: "SALARIED_FT" }, createdOn: "2026-12-01T10:00:00.000Z" });

const calls: string[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: any) => {
  const url = String(input);
  calls.push(url);
  if (url.endsWith("/robots.txt")) {
    // api.rippling.com serves no robots.txt; ats.rippling.com disallows only /internal/
    if (new URL(url).hostname === "api.rippling.com") return new Response("Not Found!", { status: 404 });
    return new Response("User-agent: *\nDisallow: /internal/\n", { status: 200 });
  }
  // The board API is behind a Cloudflare challenge, exactly as measured on 21 Dec.
  if (url.includes("ats.rippling.com/api/v2/board/")) {
    return new Response("<!DOCTYPE html><title>Just a moment...</title>", { status: 403, headers: { "cf-mitigated": "challenge", server: "cloudflare" } });
  }
  if (/\/platform\/api\/ats\/v1\/board\/[^/]+\/jobs\/[^/]+$/.test(url)) {
    const uuid = url.split("/").pop() as string;
    return new Response(DETAIL(uuid), { status: 200 });
  }
  if (/\/platform\/api\/ats\/v1\/board\/[^/]+\/jobs$/.test(url)) return new Response(V1_LIST, { status: 200 });
  return new Response("not mocked", { status: 404 });
}) as any;

const src = { id: "x", name: "Acme (Rippling)", type: "rippling" as any, target: "acme", enabled: true };

(async () => {
  resetRipplingListState();
  const adapter = new RipplingAdapter();

  const first = await adapter.fetchJobs(src);
  // Printed before the assertions so a failure in CI carries what came back, not just which line broke.
  console.log(
    "first board:",
    JSON.stringify(first.map((j) => ({ id: j.source_job_id, remote: j.remote, scope: j.remote_scope, country: j.country_code, desc: (j.description || "").length, posted: j.posted_at, company: j.company }))),
    "calls:",
    JSON.stringify(calls.filter((c) => !c.endsWith("/robots.txt")))
  );

  assert.strictEqual(first.length, 1, "the board's jobs come back through the v1 list");
  const job = first[0];
  assert.strictEqual(job.source_job_id, "acme-j1");
  assert.strictEqual(job.remote, true, "a Remote (...) location label still reads as remote");
  assert.strictEqual(job.company, "Acme", "the board suffix is still stripped from the company name");
  assert.ok((job.description || "").length > 100, "the posting body still comes from the v1 detail");
  assert.strictEqual(job.posted_at, "2026-12-01T10:00:00.000Z", "and so does the posting date");
  assert.ok(
    calls.some((c) => c.includes("api.rippling.com/platform/api/ats/v1/board/acme/jobs")),
    "the board was read from the v1 list"
  );

  // The second board must not knock on the challenged host again: the fallback is per process, not per board.
  calls.length = 0;
  const second = await adapter.fetchJobs({ ...src, id: "y", name: "Beta (Rippling)", target: "beta" });
  assert.strictEqual(second.length, 1, "the second board is fetched too, from v1");
  assert.ok(second.every((j) => j.source_job_id.startsWith("beta-")), "and its rows belong to it");
  assert.ok(
    !calls.some((c) => c.includes("ats.rippling.com/api/v2/board/")),
    "no later board pays a refused request on the challenged host"
  );

  globalThis.fetch = realFetch;
  console.log("rippling list fallback test: 13 passed");
})().catch((err) => {
  globalThis.fetch = realFetch;
  console.error(err);
  process.exit(1);
});
