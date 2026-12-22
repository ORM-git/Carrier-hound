/**
 * Offline test: the per-host request floor, and what a bot challenge does to the boards behind it.
 *
 * Two things are pinned here.
 *
 * 1. The slow hosts keep their 2s per-process floor, and rippling joins them at 2.5s.
 * 2. A challenge slows the host down; it does not silence it. Until 21 Dec the first 403 on a host stopped every
 *    later board on that host from being asked at all - the run report said so in words ("not asking rippling.com
 *    again for another 900s") - so one refusal cost the host. The cool-off now raises the request floor and the
 *    next board is still asked, which is the difference between backing off and giving up.
 *
 * Run: npx tsx scripts/test-polite-fetch-host-interval.ts
 */
import assert from "assert";
import {
  minIntervalForHost,
  noteHostBlock,
  hostBlockRemainingMs,
  clearHostBlocks,
  politeFetch,
  HOST_BLOCK_COOLDOWN_MS,
  CHALLENGED_HOST_INTERVAL_MS,
  hostPacingFloorMs,
} from "./utils/polite-fetch";

assert.strictEqual(minIntervalForHost("recruiting.paylocity.com"), 2000);
assert.strictEqual(minIntervalForHost("WWW.COMEET.COM"), 2000);
assert.strictEqual(minIntervalForHost("api.manatal.com"), 2000);
assert.strictEqual(minIntervalForHost("ats.rippling.com"), 2500, "rippling gets a slower floor than the default");
assert.strictEqual(minIntervalForHost("recruiting.paylocity.com", 500), 2000, "a faster per-board request never lowers the floor");
assert.strictEqual(minIntervalForHost("recruiting.paylocity.com", 5000), 5000, "a slower per-board request is kept");
assert.strictEqual(minIntervalForHost("boards-api.greenhouse.io"), 1000, "other hosts keep the default");
assert.strictEqual(minIntervalForHost("boards-api.greenhouse.io", 3000), 3000);

// --- the cool-off -----------------------------------------------------------------------------------------------
clearHostBlocks();
assert.strictEqual(hostBlockRemainingMs("ats.rippling.com"), 0, "a host starts with no cool-off");

const t0 = Date.parse("2026-12-20T16:00:00Z");
noteHostBlock("ats.rippling.com", t0, HOST_BLOCK_COOLDOWN_MS, "declared");
assert.strictEqual(hostBlockRemainingMs("ats.rippling.com", t0), HOST_BLOCK_COOLDOWN_MS, "a challenge sets the full cool-off");
assert.ok(hostBlockRemainingMs("ats.rippling.com", t0 + 60_000) < HOST_BLOCK_COOLDOWN_MS, "the cool-off counts down");
assert.strictEqual(hostBlockRemainingMs("ats.rippling.com", t0 + HOST_BLOCK_COOLDOWN_MS + 1), 0, "and it expires");
assert.strictEqual(hostBlockRemainingMs("boards-api.greenhouse.io", t0), 0, "another host is unaffected");

async function main() {
  // A cooled-off host is skipped without a request, and the skip reads as a block rather than as a failure.
  clearHostBlocks();
  noteHostBlock("rippling.com", Date.now(), HOST_BLOCK_COOLDOWN_MS, "inferred");
  let fetches = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    fetches += 1;
    return new Response("{}", { status: 200 });
  }) as any;
  const body = await politeFetch("https://ats.rippling.com/api/v2/board/expo/jobs?page=0&pageSize=100", { skipRobotsCheck: true, retries: 0 });
  globalThis.fetch = realFetch;
  assert.strictEqual(fetches, 1, "a board on a cooled-off host is still requested - the cool-off is not a skip");
  assert.strictEqual(body.status, 200, "and its answer is the caller's, not a synthetic block");
  assert.strictEqual(hostPacingFloorMs("ats.rippling.com"), CHALLENGED_HOST_INTERVAL_MS, "the floor it was held to is the challenged-host floor");

  // A 403 challenge from a live host sets the cool-off for the next caller.
  clearHostBlocks();
  let challenged = 0;
  globalThis.fetch = (async () => {
    challenged += 1;
    return new Response("Just a moment...", { status: 403, headers: { "cf-mitigated": "challenge" } });
  }) as any;
  let firstError: any = null;
  try {
    await politeFetch("https://ats.rippling.com/api/v2/board/expo/jobs", { skipRobotsCheck: true, retries: 0 });
  } catch (err: any) {
    firstError = err;
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.ok(firstError?.challenge, "a challenge response is a block");
  assert.ok(challenged >= 1, "the first board was actually requested");
  assert.ok(hostBlockRemainingMs("rippling.com") > 0, "and it set the cool-off for the boards that follow");
  assert.ok(hostBlockRemainingMs("api.rippling.com") > 0, "the cool-off covers the registrable domain, so detail calls stop too");
  assert.strictEqual(hostBlockRemainingMs("boards-api.greenhouse.io"), 0, "and no other source is cooled off");
  assert.strictEqual(hostPacingFloorMs("api.rippling.com"), CHALLENGED_HOST_INTERVAL_MS, "the detail host shares the registrable domain's floor");
  assert.strictEqual(hostPacingFloorMs("boards-api.greenhouse.io"), 0, "a host that did not challenge us keeps its own floor");

  // The retry ladder: a challenge is retried, with a longer wait than a dropped connection, and then reported as a
  // block. This is the "retry rather than abandon" half, pinned so a later change cannot quietly restore the skip.
  clearHostBlocks();
  let attempts = 0;
  globalThis.fetch = (async () => {
    attempts += 1;
    return new Response("Just a moment...", { status: 403, headers: { "cf-mitigated": "challenge" } });
  }) as any;
  let retriedError: any = null;
  const startedAt = Date.now();
  try {
    await politeFetch("https://ats.rippling.com/api/v2/board/expo/jobs", { skipRobotsCheck: true, retries: 1 });
  } catch (err: any) {
    retriedError = err;
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.strictEqual(attempts, 2, "a challenged board is asked again before it is reported as blocked");
  assert.ok(retriedError?.challenge, "and what surfaces is a block, not a failure");
  assert.strictEqual(retriedError.blockKind, "declared", "declared by the site, not guessed");
  assert.ok(Date.now() - startedAt >= 5000, "the wait between attempts is backoff, not an immediate re-ask");

  clearHostBlocks();
  console.log("polite-fetch host interval test: 25 passed");

}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
