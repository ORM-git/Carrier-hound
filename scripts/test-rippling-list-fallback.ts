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
import { boardSeenPlanFor, disappearanceSkipReason, listingIsPartial } from "./ingest";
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

  // 29 Dec 2026: the fallback is a fact about the run, not a warning line. A board read this way did not come from
  // its board API, and nothing that reads the run's record could tell it apart from a board read the normal way.
  const degradedCtx: any = { report: { pages: [], reportedTotal: null } };
  resetRipplingListState();
  await new RipplingAdapter().fetchJobs({ ...src, id: "d", name: "Degraded (Rippling)", target: "degradedco" }, degradedCtx);
  assert.ok(
    typeof degradedCtx.degradedRead === "string" && degradedCtx.degradedRead.includes("Cloudflare challenge"),
    "a v1 read declares itself a degraded read, with the reason"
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
  // 22 Dec: every listed posting is returned, because the subset itself was the expiry hazard. What the floor decides
  // is now only whether a row carries a body - a posting under it is returned unchanged, not dropped.
  assert.deepStrictEqual(
    bounded.map((j) => j.source_job_id).sort(),
    ["boundary-k1", "boundary-k2", "boundary-k3", "boundary-k4"],
    "all four postings are returned, whatever their body turned out to be"
  );
  const bodyById = new Map(bounded.map((j) => [j.source_job_id, j.description]));
  assert.ok((bodyById.get("boundary-k1") || "").length >= 600, "the long body is kept");
  assert.ok((bodyById.get("boundary-k2") || "").length === 400, "the body exactly at the floor is kept");
  assert.strictEqual(bodyById.get("boundary-k3"), null, "one character under the floor carries no body");
  assert.strictEqual(bodyById.get("boundary-k4"), null, "and neither does a posting with no body at all");
  assert.deepStrictEqual(
    askedBoundary.sort(),
    ["k1", "k2", "k3", "k4"],
    "all four postings were asked for a body - the drop happens after the detail pass, not instead of it"
  );

  // --- a board whose postings are all already known is a success, not a block ---------------------------------------
  // 22 Dec: the v1 fallback skips the detail pass for every posting the pipeline already holds (the 24h reuse
  // window). Those rows then carry no body in this fetch, which the old code read as "no body at source" and threw a
  // challenge for - so a board we had just finished reading became a blocked board on the next pass, with zero rows
  // written. The refusal is about requests: none were made here, so there is nothing to refuse.
  const KNOWN_V1 = JSON.stringify([
    { uuid: "n1", name: "Staff Engineer" },
    { uuid: "n2", name: "Data Analyst" },
  ]);
  const askedKnown: string[] = [];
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
      askedKnown.push(url.split("/").pop() as string);
      return new Response(JSON.stringify({ uuid: url.split("/").pop(), description: { role: "<p>" + bodyOfLength(600) + "</p>" } }), { status: 200 });
    }
    if (/\/platform\/api\/ats\/v1\/board\/[^/]+\/jobs$/.test(url)) return new Response(KNOWN_V1, { status: 200 });
    return new Response("not mocked", { status: 404 });
  }) as any;

  const knownCtx: any = {
    partialListing: false,
    knownJobs: new Map([
      // Real bodies, above DESCRIPTION_STUB_FLOOR (400). They were 19-character strings until 23 Dec, which the stub
      // rule counts as "no usable body" - so with the fetch-order fix these rows are correctly fetched, and this cell
      // would have been asserting the old bug (a stored stub that no run would ever refetch) rather than reuse.
      ["known-n1", { description: "stored body for n1 ".padEnd(500, "y"), salary_min: null, salary_max: null, currency: null, salary_period: null, salary_text: null }],
      ["known-n2", { description: "stored body for n2 ".padEnd(500, "z"), salary_min: null, salary_max: null, currency: null, salary_period: null, salary_text: null }],
    ]),
  };
  let knownThrew: any = null;
  let knownRows: any[] = [];
  try {
    knownRows = await new RipplingAdapter().fetchJobs({ ...src, id: "n", name: "Known (Rippling)", target: "known" }, knownCtx);
  } catch (err) {
    knownThrew = err;
  }
  assert.strictEqual(knownThrew, null, `a board whose postings are all known is not refused: ${knownThrew?.message ?? ""}`);
  assert.deepStrictEqual(knownRows.map((j) => j.source_job_id).sort(), ["known-n1", "known-n2"], "both postings come back");
  assert.deepStrictEqual(askedKnown, [], "and none of them cost a detail request");
  assert.strictEqual(knownCtx.partialListing, true, "the v1 fallback declares the listing partial, so expiry skips the board");

  // --- a mixed board returns every posting, not only the ones this run filled --------------------------------------
  // The subset was the expiry hazard: the stored rows outside it were expired as "verified removed from the source".
  // Known rows must also be returned so they keep their heartbeat - a dropped row goes unseen and the 7-day cleanup
  // expires it, which is the same loss by a slower route.
  const MIXED_V1 = JSON.stringify([
    { uuid: "m1", name: "Known posting" },
    { uuid: "m2", name: "New posting" },
  ]);
  const askedMixed: string[] = [];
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
      askedMixed.push(uuid);
      return new Response(JSON.stringify({ uuid, description: { role: "<p>" + bodyOfLength(600) + "</p>" } }), { status: 200 });
    }
    if (/\/platform\/api\/ats\/v1\/board\/[^/]+\/jobs$/.test(url)) return new Response(MIXED_V1, { status: 200 });
    return new Response("not mocked", { status: 404 });
  }) as any;
  const mixedCtx: any = {
    knownJobs: new Map([
      // Above DESCRIPTION_STUB_FLOOR for the same reason as known-n1 above: a 19-character string is a stub under the
      // 23 Dec rule, so it would be fetched and this cell would assert the old skip instead of reuse.
      ["mixed-m1", { description: "stored body for m1 ".padEnd(500, "w"), salary_min: null, salary_max: null, currency: null, salary_period: null, salary_text: null }],
    ]),
  };
  const mixed = await new RipplingAdapter().fetchJobs({ ...src, id: "m", name: "Mixed (Rippling)", target: "mixed" }, mixedCtx);
  assert.deepStrictEqual(mixed.map((j) => j.source_job_id).sort(), ["mixed-m1", "mixed-m2"], "the known posting is returned with the new one");
  assert.deepStrictEqual(askedMixed, ["m2"], "and only the unknown posting cost a detail request");
  assert.strictEqual(mixed.find((j) => j.source_job_id === "mixed-m1")?.description, null, "the known row carries no body, which is what the update path already guards against");
  assert.strictEqual(mixedCtx.partialListing, true, "a mixed v1 board is partial too");
  // 29 Dec 2026: the same board also declares its BODIES a subset, as a separate flag, because the listing flag blocks
  // expiry and the board-seen row needs the body fact without the expiry consequence.
  assert.strictEqual(mixedCtx.partialBodies, true, "and its bodies are declared a subset on their own flag");

  // --- the pipeline's own reading of a partial listing -------------------------------------------------------------
  // The rule cannot depend on the next adapter remembering it: an adapter-declared partial listing and a page the
  // adapter reported as failed both count, and both feed disappearanceSkipReason.
  assert.strictEqual(listingIsPartial(undefined), false, "no context is not partial");
  assert.strictEqual(listingIsPartial({}), false, "a context with no signals is not partial");
  assert.strictEqual(listingIsPartial({ partialListing: true }), true, "a declared partial listing is partial");
  assert.strictEqual(listingIsPartial({ report: { pages: [{ status: "ok" }] } }), false, "all pages ok is not partial");
  assert.strictEqual(listingIsPartial({ report: { pages: [{ status: "ok" }, { status: "error" }] } }), true, "a failed page is a truncated listing, whatever the adapter calls it");
  assert.strictEqual(disappearanceSkipReason(10, listingIsPartial({ partialListing: true }), 0), "incomplete", "and a partial listing skips expiry");
  assert.strictEqual(disappearanceSkipReason(10, listingIsPartial({}), 0), null, "while a complete one still expires");

  // --- the shield, without the expiry -----------------------------------------------------------------------------
  // 29 Dec 2026: every rippling board is read and none is ever stamped in public.job_board_seen - 495 distinct boards
  // in job_fetch_evidence over seven days, 0 rows in the shield table. It is not a missing call. The v1 fallback
  // declares the whole board a partial listing, the board-seen decision reads that flag, and it declines the stamp.
  // The flag exists for a real reason (22 Dec: 124 live rows expired against a body-only pass) and that protection
  // must survive this fix: the board answered, so it is live and gets its shield row, and nothing is expired against
  // it. Both halves are asserted in one cell because fixing the stamp by re-enabling the expiry is the failure this
  // cell exists for, and either half going red under a mutation is the only proof it tests both.
  const SHIELD_V1 = JSON.stringify([
    { uuid: "sh1", name: "Site Reliability Engineer", workLocation: { label: "Remote (United States)" } },
    { uuid: "sh2", name: "Support Lead", workLocation: { label: "Austin, TX" } },
  ]);
  globalThis.fetch = (async (input: any) => {
    const url = String(input);
    if (url.endsWith("/robots.txt")) return new Response("User-agent: *\nDisallow: /internal/\n", { status: 200 });
    if (url.includes("ats.rippling.com/api/v2/board/")) {
      return new Response("<!DOCTYPE html><title>Just a moment...</title>", { status: 403, headers: { "cf-mitigated": "challenge" } });
    }
    if (/\/platform\/api\/ats\/v1\/board\/[^/]+\/jobs\/[^/]+$/.test(url)) return new Response(DETAIL(url.split("/").pop() as string), { status: 200 });
    if (/\/platform\/api\/ats\/v1\/board\/[^/]+\/jobs$/.test(url)) return new Response(SHIELD_V1, { status: 200 });
    return new Response("not mocked", { status: 404 });
  }) as any;
  resetRipplingListState();
  const shieldCtx: any = { report: { pages: [], reportedTotal: null } };
  const shieldJobs = await new RipplingAdapter().fetchJobs({ ...src, id: "s", name: "Shield (Rippling)", target: "shieldco" }, shieldCtx);
  assert.ok(shieldJobs.length > 0, "the board reads through the v1 fallback");
  assert.strictEqual(shieldCtx.partialBodies, true, "the v1 body subset is declared on its own flag");
  assert.strictEqual(shieldCtx.partialListing, true, "and the listing flag is untouched, so expiry stays blocked");
  const shieldSkip = disappearanceSkipReason(shieldJobs.length, listingIsPartial(shieldCtx), 0);
  const shieldPlan = boardSeenPlanFor({
    check: {
      sourceId: "rippling:shieldco",
      atsType: "rippling",
      target: "shieldco",
      companyName: "Shield",
      companyId: null,
      returned: new Set(shieldJobs.map((j) => j.source_job_id as string)),
      skipReason: shieldSkip,
      closeVerdict: { complete: true, reason: "all_pages_ok_total_matches" } as any,
      partialBodies: shieldCtx.partialBodies === true,
    },
    ids: [],
    stats: {} as any,
  } as any);
  assert.strictEqual(shieldPlan.write, true, "a board whose listing was read whole gets its shield row");
  assert.strictEqual(shieldPlan.expire, false, "and still nothing is expired against it");

  // The other half of the split (29 Dec 2026): a board whose read was called incomplete for the BODIES alone still
  // answered, so it is live and gets its row - and still expires nothing. A read that actually failed does not.
  const incompleteShield = boardSeenPlanFor({
    check: {
      sourceId: "rippling:shieldco",
      atsType: "rippling",
      target: "shieldco",
      companyName: "Shield",
      companyId: null,
      returned: new Set(shieldJobs.map((j) => j.source_job_id as string)),
      skipReason: "incomplete",
      closeVerdict: { complete: false, reason: "all_pages_ok_total_matches" } as any,
      partialBodies: true,
    },
    ids: [],
    stats: {} as any,
  } as any);
  assert.strictEqual(incompleteShield.write, true, "a body-only subset still answered, so the board is stamped");
  assert.strictEqual(incompleteShield.expire, false, "and a body-only subset is no licence to expire");

  // The listing read WHOLE and only the bodies a subset: the other half of the same split, and the one the 495
  // rippling boards were in - read cleanly, stamped never.
  const wholeListingShield = boardSeenPlanFor({
    check: {
      sourceId: "rippling:shieldco",
      atsType: "rippling",
      target: "shieldco",
      companyName: "Shield",
      companyId: null,
      returned: new Set(shieldJobs.map((j) => j.source_job_id as string)),
      skipReason: null,
      closeVerdict: { complete: true, reason: "all_pages_ok_total_matches" } as any,
      partialBodies: true,
    },
    ids: [],
    stats: {} as any,
  } as any);
  assert.strictEqual(wholeListingShield.write, true, "a whole listing with a body subset still gets its shield row");
  assert.strictEqual(wholeListingShield.expire, false, "and expires nothing: a body subset is not the board");

  const failedShield = boardSeenPlanFor({
    check: {
      sourceId: "rippling:shieldco",
      atsType: "rippling",
      target: "shieldco",
      companyName: "Shield",
      companyId: null,
      returned: new Set(shieldJobs.map((j) => j.source_job_id as string)),
      skipReason: "incomplete",
      closeVerdict: { complete: false, reason: "page_timeout" } as any,
      partialBodies: true,
    },
    ids: [],
    stats: {} as any,
  } as any);
  assert.strictEqual(failedShield.write, false, "a read that failed is not an answer, so no shield row");
  assert.strictEqual(failedShield.expire, false, "and never an expiry");

  globalThis.fetch = realFetch;
  setPoliteTiming(previousTiming);
  console.log("rippling list fallback test: 13 + 5 + 6 + 1 + 3 + 16 passed");
})().catch((err) => {
  globalThis.fetch = realFetch;
  setPoliteTiming(previousTiming);
  console.error(err);
  process.exit(1);
});
