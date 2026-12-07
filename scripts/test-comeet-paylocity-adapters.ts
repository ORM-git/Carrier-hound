/**
 * Offline test for the Comeet and Paylocity page parsers. Fixtures are synthetic. Run: npx tsx scripts/test-comeet-paylocity-adapters.ts
 */
import assert from "assert";
import { parseComeetPositions, COMEET_TARGET_RE } from "./adapters/comeet";
import { parsePaylocityJobs, PAYLOCITY_GUID_RE } from "./adapters/paylocity";
import { ROBOTS_OWN_HOSTS } from "./utils/polite-fetch";

const pos = [
  { name: "AI Engineer [remote]", uid: "F6.472", workplace_type: "Remote", location: { city: "Tel Aviv", country: "IL" }, custom_fields: { details: [{ name: "Description", value: "<p>Build ]things[ with \"quotes\"</p>" }] } },
  { name: "Designer", uid: "F6.473" },
  { name: "no uid" },
];
const html = `<script>COMPANY_DATA = {"name": "x"}; POSITIONS_DATA = ${JSON.stringify(pos)}; OTHER = [1];</script>`;
const parsed = parseComeetPositions(html);
assert.strictEqual(parsed.length, 2, "entries without a uid are dropped");
assert.strictEqual(parsed[0].name, "AI Engineer [remote]", "brackets inside strings do not end the array");
assert.strictEqual(parseComeetPositions("<html></html>").length, 0);
assert.strictEqual(parseComeetPositions("POSITIONS_DATA = [{broken").length, 0);
assert(COMEET_TARGET_RE.test("365scores/B3.006") && !COMEET_TARGET_RE.test("365scores") && !COMEET_TARGET_RE.test("a/b/B3.006"));

const jobs = [
  { JobId: 11, JobTitle: "Nurse", LocationName: "Quincy, Ma", IsInternal: false, JobLocation: { City: "Quincy", State: "MA", Country: "USA" } },
  { JobId: 12, JobTitle: "Internal only", IsInternal: true },
  { JobId: 13, JobTitle: "Case {Manager}", IsRemote: true },
];
const ph = `<script>window.pageData = ${JSON.stringify({ Departments: [], Jobs: jobs, ModuleTitle: "Acme" })};\nfoo();</script>`;
const pj = parsePaylocityJobs(ph);
assert(pj && pj.length === 2, "internal jobs are dropped");
assert.strictEqual(pj![1].JobTitle, "Case {Manager}", "braces inside strings do not end the object");
assert.strictEqual(parsePaylocityJobs("<html></html>"), null, "no data block is a failure, not zero jobs");
assert.strictEqual(parsePaylocityJobs(`window.pageData = {"Jobs": []};`)?.length, 0);
assert(PAYLOCITY_GUID_RE.test("ab44a0bd-260a-4321-ba5e-0f9e774c0667") && !PAYLOCITY_GUID_RE.test("ab44a0bd"));
assert(ROBOTS_OWN_HOSTS.has("www.comeet.com") && ROBOTS_OWN_HOSTS.has("recruiting.paylocity.com"));
console.log("comeet/paylocity adapter test: all passed");
