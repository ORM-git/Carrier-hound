// Row 73 read-only live check. Plain GETs to our own production site only, no login, max 3 requests.
// Usage: node docs/verify/row73.check.mjs [expect-on]
const SITE = "https://careermonke.com";
const expectOn = process.argv[2] === "expect-on";
const URL_ = `${SITE}/api/jobs/search?page=1&pageSize=5&row73=${expectOn ? "on" : "off"}`;
let fail = 0;
const check = (n, ok, d) => { console.log(`${ok ? "PASS" : "FAIL"} ${n}${d ? ` (${d})` : ""}`); if (!ok) fail++; };
const a = await fetch(URL_);
const ab = await a.text();
const aj = (() => { try { return JSON.parse(ab); } catch { return null; } })();
check("guest search 200", a.status === 200, `status ${a.status}`);
check("guest body has no per-user data (isPro false, every matchScore null)", aj?.isPro === false && (aj?.jobs ?? []).every((j) => j.matchScore === null || j.matchScore === undefined));
const b = await fetch(URL_);
const bb = await b.text();
if (!expectOn) {
  check("flag OFF: no x-cm-shared-cache header", !a.headers.get("x-cm-shared-cache") && !b.headers.get("x-cm-shared-cache"));
} else {
  check("flag ON: repeat guest request is a shared hit", b.headers.get("x-cm-shared-cache") === "hit");
  check("flag ON: hit body equals the miss body", bb === ab);
  // A request carrying Authorization must never be served from the shared cache (a junk token is enough: no login).
  const c = await fetch(URL_, { headers: { authorization: "Bearer not-a-real-token" } });
  check("flag ON: request with Authorization bypasses the shared cache", !c.headers.get("x-cm-shared-cache"), `status ${c.status}`);
}
process.exit(fail ? 1 : 0);
