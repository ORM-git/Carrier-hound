// Row 84 read-only live check. Plain GETs to our own production site only, no login, max 2 requests.
// Usage: node docs/verify/row84.check.mjs [jobId]
const SITE = "https://careermonke.com";
const id = process.argv[2] || "00000000-0000-0000-0000-000000000000";
let fail = 0;
const check = (name, ok, detail) => { console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`); if (!ok) fail++; };

// 1. A guest never receives the Pro detail body, so never the new `supplemental` key.
const r1 = await fetch(`${SITE}/api/jobs/pro?id=${encodeURIComponent(id)}`);
const b1 = await r1.text();
check("guest /api/jobs/pro is 401", r1.status === 401, `status ${r1.status}`);
check("guest body has no supplemental key", !b1.includes("supplemental"));

// 2. The public jobs page still renders (no screen change is expected from this PR).
const r2 = await fetch(`${SITE}/jobs`);
check("/jobs renders", r2.ok, `status ${r2.status}`);
check("/jobs HTML has no supplemental wording", !(await r2.text()).includes("supplemental"));
process.exit(fail ? 1 : 0);
