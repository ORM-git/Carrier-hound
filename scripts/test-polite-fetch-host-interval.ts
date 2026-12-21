/**
 * Offline test: the per-host request floor, and the cool-off that follows a bot challenge.
 *
 * Two things are pinned here.
 *
 * 1. The slow hosts keep their 2s per-process floor, and rippling joins them at 2.5s. On 20 Dec 494 rippling boards
 *    and 6,401 active rows had not been refreshed since 17 Dec, and the two runs that recorded blocks blocked
 *    different boards with no overlap - a fixed blocklist names the same boards every time, a rotating set is
 *    throttling, and a slower floor is the cheapest half of the answer.
 * 2. Once a host challenges us, this process stops asking it. Retrying the next board after a 403 is what turns a
 *    soft rate limit into a hard one, so the remaining boards are recorded as blocked without a request. The cool-off
 *    is per process and expires, so it can never quietly become a permanent exclusion list.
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
  let skipError: any = null;
  try {
    await politeFetch("https://ats.rippling.com/api/v2/board/expo/jobs?page=0&pageSize=100", { skipRobotsCheck: true, retries: 0 });
  } catch (err: any) {
    skipError = err;
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.strictEqual(fetches, 0, "no request is sent to a host inside its cool-off");
  assert.ok(skipError, "the call throws instead of returning a body");
  assert.strictEqual(skipError.challenge, true, "the skip reads as a block, not as a failure");
  assert.strictEqual(skipError.blockKind, "inferred", "the kind the host showed us is carried, not invented");
  assert.strictEqual(skipError.nonRetryable, true, "and it is not retried");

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

  clearHostBlocks();
  console.log("polite-fetch host interval test: 22 passed");

}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
