/**
 * Offline test: recruiting.paylocity.com and www.comeet.com get a 2s per-process request floor; other hosts keep the default.
 * Run: npx tsx scripts/test-polite-fetch-host-interval.ts
 */
import assert from "assert";
import { minIntervalForHost } from "./utils/polite-fetch";

assert.strictEqual(minIntervalForHost("recruiting.paylocity.com"), 2000);
assert.strictEqual(minIntervalForHost("WWW.COMEET.COM"), 2000);
assert.strictEqual(minIntervalForHost("api.manatal.com"), 2000);
assert.strictEqual(minIntervalForHost("recruiting.paylocity.com", 500), 2000, "a faster per-board request never lowers the floor");
assert.strictEqual(minIntervalForHost("recruiting.paylocity.com", 5000), 5000, "a slower per-board request is kept");
assert.strictEqual(minIntervalForHost("boards-api.greenhouse.io"), 1000, "other hosts keep the default");
assert.strictEqual(minIntervalForHost("boards-api.greenhouse.io", 3000), 3000);
console.log("polite-fetch host interval test: 6 passed");
