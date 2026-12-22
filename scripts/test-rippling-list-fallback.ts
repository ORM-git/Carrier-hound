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
import { DESCRIPTION_STUB_FLOOR, isStubDescription } from "./adapters/descriptionFetch";
import { setPoliteTiming } from "./utils/polite-fetch";

// Every wait in this file is zeroed through the polite layer's own setter. A challenged v2 board costs a real 4s +
// 11s retry pair and each request to a challenged host waits 8s more, so five boards here ran past the suite's
// per-file timeout (CI killed the head at 120.02s with exit code null). Stubbing setTimeout does not work:
// throttleDomain re-reads the real clock in a loop, so instant timers spin until the real second passes and the file
// gets slower. The clock the code reads is the thing that has to change - that is what this setter is for.
const previousTiming = setPoliteTiming({
  minDomainIntervalMs: 0,
  retryBackoffMs: 0,
  challengeBackoffMs: 0,
  challengedHostIntervalMs: 0,
});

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
// A body of an exact length, so a cell can sit one character either side of DESCRIPTION_STUB_FLOOR. The first
// version of this fixture wrote `"Body for " + uuid + ". ".repeat(40)`, where `.repeat` bound to `". "` alone: the
// body came out about 96 characters, under the 400 floor, and once the adapter started dropping stubs the board
// threw as a challenge. That failure read like an adapter regression and was a fixture that had quietly been under
// the floor all along.
const bodyOfLength = (n: number) => "x".repeat(n);
const DETAIL = (uuid: string, bodyLength = 600) =>
  JSON.stringify({
    uuid,
    name: uuid,
    description: { role: "<p>" + bodyOfLength(Math.max(0, bodyLength - 7)) + "</p>" },
    employmentType: { label: "SALARIED_FT" },
    createdOn: "2026-12-01T10:00:00.000Z",
  });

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
  assert.ok((job.description || "").length > 50, "the posting body still comes from the v1 detail");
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

  // --- a fallback that carries no body must not write rows ---------------------------------------------------------
  // 21 Dec, expo: the v2 list was challenged, the v1 list answered, and the per-posting detail pass produced no body
  // for any of the 15 postings. The adapter returned all 15 and the run wrote 15 rows that can only ever add to the
  // description hole. A board the fallback cannot give a body for is not readable this run: record it as challenged
  // and skip it, so the next fire tries v2 again.
  const BODYLESS_V1 = JSON.stringify([
    { uuid: "b1", name: "Warehouse Associate", workLocation: { label: "Columbus, OH" } },
    { uuid: "b2", name: "Shift Lead", workLocation: { label: "Columbus, OH" } },
  ]);
  const stubFetch = (bodyFor: (uuid: string) => string) =>
    (async (input: any) => {
      const url = String(input);
      if (url.endsWith("/robots.txt")) {
        if (new URL(url).hostname === "api.rippling.com") return new Response("Not Found!", { status: 404 });
        return new Response("User-agent: *\nDisallow: /internal/\n", { status: 200 });
      }
      if (url.includes("ats.rippling.com/api/v2/board/")) {
        return new Response("<!DOCTYPE html><title>Just a moment...</title>", { status: 403, headers: { "cf-mitigated": "challenge", server: "cloudflare" } });
      }
      if (/\/platform\/api\/ats\/v1\/board\/[^/]+\/jobs\/[^/]+$/.test(url)) {
        const uuid = url.split("/").pop() as string;
        return new Response(JSON.stringify({ uuid, description: { role: bodyFor(uuid) }, createdOn: "2026-12-01T10:00:00.000Z" }), { status: 200 });
      }
      if (/\/platform\/api\/ats\/v1\/board\/[^/]+\/jobs$/.test(url)) return new Response(BODYLESS_V1, { status: 200 });
      return new Response("not mocked", { status: 404 });
    }) as any;

  // Every detail answers 200 and carries no body: the board is not readable this run. No reset: the first board
  // already paid the challenge and the v1 fallback is sticky for the rest of the process, so this cell reaches the
  // guard without a 14-second 403 retry pair.
  globalThis.fetch = stubFetch(() => "");
  let threw: any = null;
  let rows: any[] = [];
  try {
    rows = await new RipplingAdapter().fetchJobs({ ...src, id: "z", name: "Bodyless (Rippling)", target: "bodyless" });
  } catch (err) {
    threw = err;
  }
  assert.ok(threw, "a v1 board with no body for any posting is not returned as rows");
  assert.strictEqual(threw?.challenge, true, "it is recorded as a challenge, so the board stays in rotation and retries v2");
  // The drain needs to tell this apart from a board that failed: nothing is readable here, so there is nothing the
  // run did wrong and nothing it can fill. Without the flag the drain reads zero written against a non-zero backlog
  // and exits 4 - which is what made every fire red on expo, by construction, on 21 Dec.
  assert.strictEqual(
    threw?.noBodyAtSource,
    true,
    "and it is flagged as a board with no body at all, so the drain counts it as its own state and not as a failed source"
  );
  assert.strictEqual(rows.length, 0, "and nothing was written from it");

  // The refusal says which shape it is: a board whose postings all carry text under the floor is a different
  // question from one whose postings carry nothing, and the message has to be able to tell them apart.
  const SHORT_V1 = JSON.stringify([{ uuid: "s1", name: "Short one" }, { uuid: "s2", name: "Short two" }]);
  globalThis.fetch = (async (input: any) => {
    const url = String(input);
    if (url.endsWith("/robots.txt")) {
      if (new URL(url).hostname === "api.rippling.com") return new Response("Not Found!", { status: 404 });
      return new Response("User-agent: *\nDisallow: /internal/\n", { status: 200 });
    }
    if (url.includes("ats.rippling.com/api/v2/board/")) {
      return new Response("<!DOCTYPE html><title>Just a moment...</title>", { status: 403, headers: { "cf-mitigated": "challenge", server: "cloudflare" } });
    }
    if (/\/platform\/api\/ats\/v1\/board\/[^/]+\/jobs\/[^/]+$/.test(url)) {
      const uuid = url.split("/").pop() as string;
      return new Response(JSON.stringify({ uuid, description: { role: "<p>" + bodyOfLength(399) + "</p>" } }), { status: 200 });
    }
    if (/\/platform\/api\/ats\/v1\/board\/[^/]+\/jobs$/.test(url)) return new Response(SHORT_V1, { status: 200 });
    return new Response("not mocked", { status: 404 });
  }) as any;
  let shortRefusal: any = null;
  try {
    await new RipplingAdapter().fetchJobs({ ...src, id: "s", name: "Short (Rippling)", target: "short" });
  } catch (err) {
    shortRefusal = err;
  }
  assert.ok(shortRefusal?.noBodyAtSource, "a board whose every posting is under the floor is refused too");
  assert.strictEqual(shortRefusal?.underFloor, 2, "and the refusal counts how many carried text under the floor");
  assert.ok(
    /2 of them carried text under the 400-character floor/.test(String(shortRefusal?.message)),
    `the message names the shape, not just the absence: ${shortRefusal?.message}`
  );

  // --- the floor's two sides -------------------------------------------------------------------------------------
  // A description under DESCRIPTION_STUB_FLOOR counts as no body, so the posting is not written. That trade is right
  // against writing bodyless rows, but it has a cost the other direction never tested: a genuine short description
  // is silently discarded. Both sides are pinned, one character apart, so the floor cannot move without a cell
  // saying so.
  assert.strictEqual(DESCRIPTION_STUB_FLOOR, 400, "the floor this file pins");
  assert.strictEqual(isStubDescription(bodyOfLength(399)), true, "399 characters is treated as no body");
  assert.strictEqual(isStubDescription(bodyOfLength(400)), false, "400 characters is a body");
  assert.strictEqual(isStubDescription(""), true, "empty is no body");
  assert.strictEqual(isStubDescription("   "), true, "whitespace is no body");

  const BOUNDARY_V1 = JSON.stringify([
    { uuid: "k1", name: "Kept: long body" },
    { uuid: "k2", name: "Kept: exactly at the floor" },
    { uuid: "k3", name: "Dropped: one under the floor" },
    { uuid: "k4", name: "Dropped: no body" },
  ]);
  // The adapter strips the tags before storing, so a body of exactly 400 stored characters is
  // `<p>` + 400 + `</p>`: measuring the HTML instead of the text would put the cell seven characters over the
  // floor and test nothing.
  const askedBoundary: string[] = [];
  const boundaryBodies: Record<string, string> = {
    k1: "<p>" + bodyOfLength(600) + "</p>",
    k2: "<p>" + bodyOfLength(400) + "</p>",
    k3: "<p>" + bodyOfLength(399) + "</p>",
    k4: "",
  };
  globalThis.fetch = (async (input: any) => {
    const url = String(input);
    if (url.endsWith("/robots.txt")) {
      if (new URL(url).hostname === "api.rippling.com") return new Response("Not Found!", { status: 404 });
      return new Response("User-agent: *\nDisallow: /internal/\n", { status: 200 });
    }
    if (url.includes("ats.rippling.com/api/v2/board/")) {
      return new Response("<!DOCTYPE html><title>Just a moment...</title>", { status: 403, headers: { "cf-mitigated": "challenge", server: "cloudflare" } });
    }
    if (/\/platform\/api\/ats\/v1\/board\/[^/]+\/jobs\/[^/]+$/.test(url)) {
      const uuid = url.split("/").pop() as string;
      askedBoundary.push(uuid);
      return new Response(JSON.stringify({ uuid, description: { role: boundaryBodies[uuid] ?? "" }, createdOn: "2026-12-01T10:00:00.000Z" }), { status: 200 });
    }
    if (/\/platform\/api\/ats\/v1\/board\/[^/]+\/jobs$/.test(url)) return new Response(BOUNDARY_V1, { status: 200 });
    return new Response("not mocked", { status: 404 });
  }) as any;

  const bounded = await new RipplingAdapter().fetchJobs({ ...src, id: "k", name: "Boundary (Rippling)", target: "boundary" });
  assert.deepStrictEqual(
    bounded.map((j) => j.source_job_id).sort(),
    ["boundary-k1", "boundary-k2"],
    "the posting at the floor is kept and the one a character under it is dropped"
  );
  assert.deepStrictEqual(
    askedBoundary.sort(),
    ["k1", "k2", "k3", "k4"],
    "all four postings were asked for a body - the drop happens after the detail pass, not instead of it"
  );

  // --- a board whose postings are all inside the reuse window is not a block ---------------------------------------
  // Measured on 22 Dec: pass 2 of a targeted re-read reported 17 blocked boards that pass 1 had read an hour earlier,
  // every one of them with "the v1 list fallback produced no body for any of N postings". Nothing had gone wrong at
  // the source: the detail pass had nothing to fetch because every posting was already known and fresh. A block is the
  // source refusing us or returning nothing at all, never our own decision not to re-fetch.
  const KNOWN_V1 = JSON.stringify([
    { uuid: "a1", name: "Known One", workLocation: { label: "Remote (United States)" } },
    { uuid: "a2", name: "Known Two", workLocation: { label: "Austin, TX" } },
  ]);
  let askedForBody = 0;
  globalThis.fetch = (async (input: any) => {
    const url = String(input);
    if (url.endsWith("/robots.txt")) {
      if (new URL(url).hostname === "api.rippling.com") return new Response("Not Found!", { status: 404 });
      return new Response("User-agent: *\nDisallow: /internal/\n", { status: 200 });
    }
    if (url.includes("ats.rippling.com/api/v2/board/")) {
      return new Response("<!DOCTYPE html><title>Just a moment...</title>", { status: 403, headers: { "cf-mitigated": "challenge", server: "cloudflare" } });
    }
    if (/\/platform\/api\/ats\/v1\/board\/[^/]+\/jobs\/[^/]+$/.test(url)) {
      askedForBody++;
      return new Response("should not be asked", { status: 500 });
    }
    if (/\/platform\/api\/ats\/v1\/board\/[^/]+\/jobs$/.test(url)) return new Response(KNOWN_V1, { status: 200 });
    return new Response("not mocked", { status: 404 });
  }) as any;

  const knownAdapter = new RipplingAdapter();
  const knownJobs = new Map([
    ["known-a1", { description: bodyOfLength(600), salary_min: null, salary_max: null, currency: null, salary_period: null, salary_text: null }],
    ["known-a2", { description: bodyOfLength(600), salary_min: null, salary_max: null, currency: null, salary_period: null, salary_text: null }],
  ]);
  const knownRows = await knownAdapter.fetchJobs(
    { ...src, id: "known", name: "Known (Rippling)", target: "known" },
    { knownJobs } as any
  );
  assert.strictEqual(knownRows.length, 2, "a board whose postings are all known still returns its rows");
  assert.strictEqual(askedForBody, 0, "no detail was fetched for postings already known and fresh");
  assert.strictEqual(
    knownAdapter.lastFetchPartial,
    false,
    "every posting the board listed is in the returned set, so the listing is complete and not partial"
  );

  globalThis.fetch = realFetch;
  setPoliteTiming(previousTiming);
  console.log("rippling list fallback test: 13 + 5 + 6 + 1 + 3 + 3 passed");
})().catch((err) => {
  globalThis.fetch = realFetch;
  setPoliteTiming(previousTiming);
  console.error(err);
  process.exit(1);
});
