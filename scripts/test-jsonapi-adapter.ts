/** Offline test for the jsonapi extractor and target shape. Run: npx tsx scripts/test-jsonapi-adapter.ts */
import assert from "assert";
import { extractApiJobs, JSONAPI_TARGET_RE, registrable } from "./adapters/jsonapi";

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
