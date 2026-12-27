// #1147 / Task 5 read-only live check. Plain GETs to our own production site only, no login, max 8 requests.
// Usage: node docs/verify/stable-search-session.check.mjs off   (flag unset: expect no session anywhere)
//        node docs/verify/stable-search-session.check.mjs on    (after the owner sets the flag + secret)
const SITE = "https://careermonke.com";
const mode = process.argv[2] === "on" ? "on" : "off";
const QS = "sortBy=newest&pageSize=25";
let fail = 0;
let requests = 0;
const check = (name, ok, detail) => { console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`); if (!ok) fail++; };
const get = async (qs, headers = {}) => {
  if (++requests > 8) throw new Error("request budget exceeded");
  const r = await fetch(`${SITE}/api/jobs/search?${qs}`, { headers });
  return { status: r.status, cache: r.headers.get("cache-control"), json: await r.json() };
};

const p1 = await get(QS);
check("page 1 is 200", p1.status === 200, `status ${p1.status}`);
if (mode === "off") {
  check("OFF: page 1 has no session key", !("session" in p1.json));
  const p2 = await get(`${QS}&cursor=${encodeURIComponent(p1.json.nextCursor)}`, { "x-search-session": "fs1.ignored" });
  check("OFF: page 2 ignores the header (no session key)", !("session" in p2.json));
  const overlap = p2.json.jobs.filter((j) => p1.json.jobs.some((k) => k.id === j.id)).length;
  check("OFF: pages 1-2 share no job", overlap === 0, `${overlap} shared`);
} else {
  const s = p1.json.session;
  check("ON: page 1 carries a session", Array.isArray(s?.continuation) && s.continuation.length > 0, JSON.stringify(s && { pageCount: s.pageCount, capped: s.capped }));
  check("ON: page 1 is Cache-Control no-store", /no-store/.test(p1.cache || ""), p1.cache);
  const seen = new Set(p1.json.jobs.map((j) => j.id));
  let cursor = p1.json.nextCursor;
  let repeats = 0;
  for (let i = 0; i < Math.min(5, s?.continuation?.length ?? 0) && cursor; i++) {
    const p = await get(`${QS}&cursor=${encodeURIComponent(cursor)}`, { "x-search-session": s.continuation[i] });
    check(`ON: page ${i + 2} served from the session`, p.json.session?.page === i + 2, JSON.stringify(p.json.session));
    for (const j of p.json.jobs) { if (seen.has(j.id)) repeats++; seen.add(j.id); }
    cursor = p.json.nextCursor;
  }
  check("ON: no job repeated across the walked pages", repeats === 0, `${repeats} repeats, ${seen.size} unique`);
}
console.log(`${requests} requests`);
process.exit(fail ? 1 : 0);
