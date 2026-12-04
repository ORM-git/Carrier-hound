// Rows 24/15 read-only live check. Plain GETs to our own production site only, no login, max 2 requests.
// Usage: node docs/verify/row24-15.check.mjs [expect-on]
const SITE = "https://careermonke.com";
const expectOn = process.argv[2] === "expect-on";
let fail = 0;
const check = (n, ok, d) => { console.log(`${ok ? "PASS" : "FAIL"} ${n}${d ? ` (${d})` : ""}`); if (!ok) fail++; };
const r = await fetch(`${SITE}/api/jobs/search?page=1&pageSize=25`);
const body = r.ok ? await r.json().catch(() => null) : null;
const jobs = Array.isArray(body?.jobs) ? body.jobs : [];
check("search returns jobs", jobs.length > 0, `status ${r.status}, ${jobs.length} jobs`);
if (!expectOn) {
  check("flag OFF: no occupation key on any row", jobs.every((j) => !("occupation" in j)));
  check("flag OFF: no occupationFacets key", !("occupationFacets" in (body ?? {})));
} else {
  check("flag ON: every row has occupation", jobs.every((j) => j.occupation && "code" in j.occupation));
  check("flag ON: null code always has a reason", jobs.every((j) => j.occupation.code !== null || (typeof j.occupation.reason === "string" && j.occupation.reason)));
  const sum = Object.values(body.occupationFacets ?? {}).reduce((a, b) => a + b, 0);
  check("flag ON: facets add up to the page", sum === jobs.length, `${sum} vs ${jobs.length}`);
}
const page = await fetch(`${SITE}/jobs`);
check("/jobs renders", page.ok, `status ${page.status}`);
process.exit(fail ? 1 : 0);
