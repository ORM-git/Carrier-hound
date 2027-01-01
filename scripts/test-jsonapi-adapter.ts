/** Offline test for the jsonapi extractor and target shape. Run: npx tsx scripts/test-jsonapi-adapter.ts */
import assert from "assert";
import { extractApiJobs, toApiJob, JSONAPI_TARGET_RE, registrable } from "./adapters/jsonapi";

const page = "https://acme.com/careers";
const data = { ok: true, data: { jobs: [
  { id: 1, title: "Backend Engineer", city: "Pune", country: "India", link: "https://acme.com/careers/1" },
  { id: 2, title: "Designer", location: "Remote", link: "https://evil.example/x" },
  { id: 3, title: "Analyst &amp; Lead", locations: ["Berlin", { name: "Paris" }] },
  { id: 3, title: "Duplicate id" },
  { id: 4, title: "<div>html</div>" },
] }, menu: [{ label: "a" }, { label: "b" }, { label: "c" }] };
const items = extractApiJobs(data, page);
assert.strictEqual(items.length, 3, "dupe id and html title dropped, menu array ignored");
assert.strictEqual(items[0].url, "https://acme.com/careers/1");
assert.strictEqual(items[1].url, page, "off-domain link falls back to the page");
assert.strictEqual(items[0].location, "Pune, India");
assert.strictEqual(items[2].location, "Berlin; Paris");
assert.strictEqual(extractApiJobs({ jobs: [{ title: "a" }, { title: "b" }] }, page).length, 0, "needs 3+ array items");
assert(JSONAPI_TARGET_RE.test("acme.com/careers|api.acme.com/v1/jobs?status=open&page=1"));
assert(JSONAPI_TARGET_RE.test("acme.com/careers|acme.com/api/jobs"));
for (const bad of ["acme.com/careers", "https://acme.com|api.acme.com/x", "acme.com|api.acme.com:8080/x", "acme.com|api.acme.com/x?a=<b>", "acme.com|"]) assert(!JSONAPI_TARGET_RE.test(bad), bad);
assert.strictEqual(registrable("api.acme.co.in"), "acme.co.in");
assert.strictEqual(registrable("siteapi.proeffico.ai"), "proeffico.ai");
console.log("jsonapi adapter test: all passed");

// The body (23 Dec 2026): these endpoints answer with the posting text in the same object as the title, and the
// adapter wrote description: '' regardless. Both shapes are real: a "description" string and a responsibilities array.
const withBody = { data: { jobs: [
  { id: 11, title: "Support Engineer", link: "https://acme.com/careers/11", description: "Own the front line for enterprise tickets &amp; escalations." },
  { id: 12, title: "Data Engineer", link: "https://acme.com/careers/12", responsibilities: ["Build the ingestion pipeline", "Own the warehouse schema"] },
  { id: 13, title: "Bare Row", link: "https://acme.com/careers/13" },
] } };
const bodyItems = extractApiJobs(withBody, page);
assert.strictEqual(bodyItems.length, 3);
assert.strictEqual(bodyItems[0].description, "Own the front line for enterprise tickets &amp; escalations.");
assert.strictEqual(bodyItems[1].description, "Build the ingestion pipeline\n\nOwn the warehouse schema");
assert.strictEqual(bodyItems[2].description, "");

const bodySource = { id: "jsonapi-acme", name: "Acme", target: "acme.com/careers|acme.com/api/jobs", type: "jsonapi" } as any;
const bodyRow = toApiJob(bodyItems[0], bodySource, "acme.com", "acme-com", "Acme", "2026-12-23T00:00:00.000Z");
assert.strictEqual(bodyRow.description, "Own the front line for enterprise tickets & escalations.", "entities decoded like the title");
assert.strictEqual(bodyRow.descriptionFull, "Own the front line for enterprise tickets & escalations.");
const multi = toApiJob(bodyItems[1], bodySource, "acme.com", "acme-com", "Acme", "2026-12-23T00:00:00.000Z");
assert.strictEqual(multi.description, "Build the ingestion pipeline\n\nOwn the warehouse schema");
const bare = toApiJob(bodyItems[2], bodySource, "acme.com", "acme-com", "Acme", "2026-12-23T00:00:00.000Z");
assert.strictEqual(bare.description, "");
assert.strictEqual(bare.descriptionFull, null);
console.log("jsonapi body test: all passed");
