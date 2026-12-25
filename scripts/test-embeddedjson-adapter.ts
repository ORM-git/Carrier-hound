/**
 * Offline test for the embedded-JSON job list extractor. Fixtures are synthetic. Run: npx tsx scripts/test-embeddedjson-adapter.ts
 */
import assert from "assert";
import { extractEmbeddedJobs, toEmbeddedJob, sliceArray, EMBEDDEDJSON_TARGET_RE } from "./adapters/embeddedjson";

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

// The body (23 Dec 2026): the page state carries the posting text in the same object as the title, and the adapter
// used to write description: ''. Both shapes below are real: a "description" string, and a "job_description" array.
const withBody = `<script id="__NEXT_DATA__">{"jobs":[
  {"id":"a","title":"Executive Assistant","location":"Remote","url":"/careers/a","description":"We are hiring an Executive Assistant to help our CEO and CTO spend more time building the company.","job_description":["Manage executive calendars across time zones","Own board and investor scheduling"]},
  {"id":"b","title":"Spacecraft Engineer","location":"Pune","url":"/careers/b","job_description":["Design thermal control for the payload","Run vacuum-chamber campaigns"]},
  {"id":"c","title":"No Body Here","location":"Delhi","url":"/careers/c"}
]}</script>`;
const withBodyItems = extractEmbeddedJobs(withBody, "https://www.acme.example/careers");
assert.strictEqual(withBodyItems.length, 3);
assert.strictEqual(
  withBodyItems[0].description,
  "We are hiring an Executive Assistant to help our CEO and CTO spend more time building the company."
);
assert.strictEqual(
  withBodyItems[1].description,
  "Design thermal control for the payload\n\nRun vacuum-chamber campaigns",
  "a job_description array is joined as paragraphs, not with the '; ' the location picker uses"
);
assert.strictEqual(withBodyItems[2].description, "", "an item with no body key stays empty rather than borrowing a neighbour's");

// The row the adapter writes carries it on both fields, so scoring and extraction read the same text.
const source = { id: "embeddedjson-acme", name: "Acme", target: "www.acme.example/careers", type: "embeddedjson" } as any;
const row = toEmbeddedJob(withBodyItems[1], source, "www.acme.example", "acme-example", "Acme", "2026-12-23T00:00:00.000Z");
assert.strictEqual(row.description, "Design thermal control for the payload\n\nRun vacuum-chamber campaigns");
assert.strictEqual(row.descriptionFull, "Design thermal control for the payload\n\nRun vacuum-chamber campaigns");
const bare = toEmbeddedJob(withBodyItems[2], source, "www.acme.example", "acme-example", "Acme", "2026-12-23T00:00:00.000Z");
assert.strictEqual(bare.description, "");
assert.strictEqual(bare.descriptionFull, null);
console.log("embeddedjson body test: all passed");
