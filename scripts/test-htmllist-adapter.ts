/**
 * Offline test for the HTML job-list extractor. Fixtures are synthetic. Run: npx tsx scripts/test-htmllist-adapter.ts
 */
import assert from "assert";
import { cleanTitle, extractHtmlList, HTMLLIST_TARGET_RE } from "./adapters/htmllist";

const page = `<html><body>
<nav><a href="/careers/nav-engineer">Nav Engineer</a></nav>
<a href="/careers/backend-engineer">Backend Engineer</a>
<a href="/careers/product-designer"><div>Product Designer</div><div>Remote</div><span>View role →</span></a>
<a href="/careers/sales-lead/">🚀 Sales Lead</a>
<a href="/careers/sales-lead">Sales Lead</a>
<a href="https://evil.example/careers/data-analyst">Data Analyst</a>
<a href="/careers">Careers</a>
<a href="/about">Account Manager</a>
<a href="/other/area/team-lead">Team Lead</a>
<a href="/careers/x.pdf">Resume Engineer</a>
<a href="/careers/q">Engineer jobs</a>
<a href="/careers/apply">Apply now</a>
<a href="mailto:hr@acme.example">Recruiter Mail</a>
<a href="/careers/ops-manager#top">Ops Manager &amp; Planning</a>
<a href="/careers/long">${"word ".repeat(20)}Engineer</a>
<a href="/careers/product-mgmt">Product Management</a>
<a href="/careers/ad-1">Drivers earn $25/hr Delivery Driver</a>
<a href="/careers/lvl">Software Engineering · L5 - Mid-Level</a>
<a href="/careers/dup">Support Engineer Support Engineer</a>
<h3>Closed Jobs (2)</h3><a href="/careers/closed-1">Old Engineer</a><a href="/careers/closed-2">Old Manager</a>
</body></html>`;
const items = extractHtmlList(page, "https://www.acme.example/careers");
const titles = items.map((i) => i.title);
assert.deepStrictEqual(titles, ["Backend Engineer", "Product Designer", "Sales Lead", "Ops Manager & Planning"], JSON.stringify(titles));
assert(items.every((i) => i.url.startsWith("https://www.acme.example/careers/")), "same-host job links only");
assert(!items.some((i) => i.url.includes("#")), "fragments dropped");
assert.strictEqual(cleanTitle("Intern\nMumbai\nApply now"), "Intern");
assert.strictEqual(cleanTitle("Senior Engineer View role →"), "Senior Engineer");
assert(HTMLLIST_TARGET_RE.test("example.com/careers") && !HTMLLIST_TARGET_RE.test("https://example.com/careers"));
console.log("htmllist adapter test: all passed");
