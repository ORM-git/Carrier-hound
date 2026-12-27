/**
 * Offline test for the embedded-JSON job list extractor. Fixtures are synthetic. Run: npx tsx scripts/test-embeddedjson-adapter.ts
 */
import assert from "assert";
import { extractEmbeddedJobs, sliceArray, EMBEDDEDJSON_TARGET_RE } from "./adapters/embeddedjson";

const html = `<script id="__NEXT_DATA__">{"props":{"jobs":[{"id":1,"title":"Backend Engineer","location":"Pune","url":"/careers/backend"},{"id":2,"title":"Designer [Remote] \\"UI\\"","location":["Mumbai","Delhi"],"url":"https://evil.example/x"},{"id":2,"title":"Duplicate id"},{"id":3,"title":"Data Analyst"},{"id":4}]},"openings":[{"id":9,"role":"Solo"}]}</script>`;
const items = extractEmbeddedJobs(html, "https://www.acme.example/careers");
assert.deepStrictEqual(items.map((i) => i.title), ["Backend Engineer", 'Designer [Remote] "UI"', "Data Analyst"]);
assert.strictEqual(items[0].url, "https://www.acme.example/careers/backend");
assert.strictEqual(items[1].url, "https://www.acme.example/careers", "other-host link is replaced by the page");
assert.strictEqual(items[1].location, "Mumbai; Delhi");
assert.strictEqual(sliceArray('x[1,"]",[2]]y', 1), '[1,"]",[2]]');
assert.strictEqual(extractEmbeddedJobs("<html>no data</html>", "https://a.example/careers").length, 0);
const strapi = `{"jobs":[{"id":15,"attributes":{"title":"Associate Creative Director","city":"Mumbai"}},{"id":16,"attributes":{"title":"Copywriter","city":"Delhi"}},{"id":17,"attributes":{"title":"Planner"}}]}`;
assert.strictEqual(extractEmbeddedJobs(strapi, "https://b.example/careers").length, 3);
assert(EMBEDDEDJSON_TARGET_RE.test("example.com/careers") && !EMBEDDEDJSON_TARGET_RE.test("https://example.com/careers"));
console.log("embeddedjson adapter test: all passed");
