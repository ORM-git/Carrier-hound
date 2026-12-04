// Rows 37/38/39 read-only live check. Plain GETs to our own production site only, no login, max 2 requests.
// Usage: node docs/verify/row37-38-39.check.mjs [expect-on]
const SITE = "https://careermonke.com";
const expectOn = process.argv[2] === "expect-on";
let fail = 0;
const check = (n, ok, d) => { console.log(`${ok ? "PASS" : "FAIL"} ${n}${d ? ` (${d})` : ""}`); if (!ok) fail++; };
const r = await fetch(`${SITE}/api/stats`);
const body = r.ok ? await r.json().catch(() => null) : null;
check("/api/stats 200 with a numeric jobsToday", r.ok && Number.isSafeInteger(body?.jobsToday), `status ${r.status}`);
check("anonymous body exposes no corpus totals", body && !("totalJobs" in body) && !("activeJobs" in body));
if (!expectOn) check("flag OFF: no newToday key", body && !("newToday" in body));
else {
  const n = body?.newToday;
  check("flag ON: newToday basis is first_seen_at", n?.basis === "first_seen_at" && n?.window === "ist_day");
  check("flag ON: ok with an integer, or not_available with null (never 0 as a stand-in)",
    (n?.status === "ok" && Number.isSafeInteger(n.count)) || (n?.status === "not_available" && n.count === null));
}
const t = await fetch(`${SITE}/api/ticker`);
check("/api/ticker 200 (no count added there)", t.ok, `status ${t.status}`);
process.exit(fail ? 1 : 0);
