// Row 29 read-only live check. Plain GETs to our own production site only, no login, max 2 requests.
// The field lives on the signed-in Pro detail route, so anonymously we can only prove nothing leaks to guests.
// Usage: node docs/verify/row29.check.mjs
const SITE = "https://careermonke.com";
let fail = 0;
const check = (n, ok, d) => { console.log(`${ok ? "PASS" : "FAIL"} ${n}${d ? ` (${d})` : ""}`); if (!ok) fail++; };
const s = await fetch(`${SITE}/api/jobs/search?page=1&pageSize=5`);
const sb = s.ok ? await s.text() : "";
check("search body never carries workAuthorizationRequirements", s.ok && !sb.includes("workAuthorizationRequirements"), `status ${s.status}`);
const id = (() => { try { return JSON.parse(sb).jobs?.[0]?.id; } catch { return undefined; } })();
const p = await fetch(`${SITE}/api/jobs/pro?id=${encodeURIComponent(id ?? "x")}`);
const pb = await p.text();
check("guest Pro detail refused and carries no field", p.status >= 400 && !pb.includes("workAuthorizationRequirements"), `status ${p.status}`);
process.exit(fail ? 1 : 0);
