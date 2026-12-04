// Rows 12/43 read-only live check. Plain GETs to our own production site only, no login, max 3 requests.
// Scores are signed-in only, so this checks only that the public surfaces are unchanged and that guests get no score.
const SITE = "https://careermonke.com";
let fail = 0;
const check = (n, ok, d) => { console.log(`${ok ? "PASS" : "FAIL"} ${n}${d ? ` (${d})` : ""}`); if (!ok) fail++; };
const page = await fetch(`${SITE}/jobs`);
check("/jobs renders", page.ok, `status ${page.status}`);
const r = await fetch(`${SITE}/api/jobs/search?page=1&pageSize=5`);
const body = r.ok ? await r.json().catch(() => null) : null;
const jobs = Array.isArray(body?.jobs) ? body.jobs : [];
check("guest search returns jobs", r.ok && jobs.length > 0, `status ${r.status}, ${jobs.length} jobs`);
check("guest rows carry no score", jobs.every((j) => j.matchScore == null), "matchScore must be null for guests");
check("no row carries the stale marker (it is client-side only)", jobs.every((j) => !("scoreRevisionStaleFrom" in j)));
process.exit(fail ? 1 : 0);
