// Rows 69/70 read-only live check: stable cursor pagination on /api/jobs/search.
// Plain GETs to our own production site only, no login, no writes, hard cap 20 requests (uses at most 14).
const SITE = "https://careermonke.com";
const CAP = 20;
let used = 0, fail = 0;
async function get(path) {
  if (++used > CAP) throw new Error("request cap reached");
  const r = await fetch(`${SITE}${path}`, { headers: { accept: "application/json" } });
  const body = r.ok ? await r.json().catch(() => null) : null;
  return { status: r.status, body };
}
const check = (n, ok, d) => { console.log(`${ok ? "PASS" : "FAIL"} ${n}${d ? ` (${d})` : ""}`); if (!ok) fail++; };
const key = (j) => j.posted_at ?? j.postedAt ?? null;

// Cursor = base64url JSON [posted_at, id(, verified)] (src/lib/pagination/cursor.ts).
const decode = (c) => { try { return JSON.parse(Buffer.from(c.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8")); } catch { return null; } };
// newest order: posted_at DESC NULLS LAST, id DESC. true when row (p, id) sorts strictly after cursor (cp, cid).
const after = ([p, id], [cp, cid]) => {
  if (cp === null) return p === null && id < cid;
  if (p === null) return true;
  const a = Date.parse(p), b = Date.parse(cp);
  return a < b || (a === b && id < cid);
};

async function walk(label, base, pages, checkKeys = false) {
  const ids = [];
  let cursor = null, n = 0, lastStatus = 0, boundaryBreaks = 0, checked = 0;
  for (; n < pages; n++) {
    const { status, body } = await get(`${base}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
    lastStatus = status;
    const jobs = Array.isArray(body?.jobs) ? body.jobs : [];
    if (checkKeys && cursor) {
      const ck = decode(cursor);
      for (const j of jobs) { checked++; if (!ck || !after([key(j), j.id], [ck[0], ck[1]])) boundaryBreaks++; }
    }
    ids.push(...jobs.map((j) => j.id));
    cursor = body?.nextCursor ?? null;
    if (!cursor) { n++; break; }
  }
  check(`${label}: ${n} page(s) returned 200`, lastStatus === 200 && ids.length > 0, `status ${lastStatus}, ${ids.length} rows`);
  check(`${label}: no job repeated across pages`, new Set(ids).size === ids.length, `${ids.length - new Set(ids).size} repeats`);
  if (checkKeys) check(`${label}: every row after page 1 sorts strictly after the previous page's cursor`, checked > 0 && boundaryBreaks === 0, `${boundaryBreaks}/${checked} breaks`);
  return { ids };
}

// Inside one page the order is NOT monotonic by design: capJobsPerCompany (route.ts) defers a 4th+ job per company
// after the keyset cursor is taken. So only the cross-page property is checked.
const newest = await walk("newest", "/api/jobs/search?pageSize=25&sortBy=newest", 5, true);

await walk("match", "/api/jobs/search?pageSize=25&sortBy=match", 4);
await walk("keyword 'engineer'", "/api/jobs/search?pageSize=25&q=engineer", 3);

// Re-read page 1 of newest: same ids unless an ingest landed in between (reported, not failed).
const again = await get("/api/jobs/search?pageSize=25&sortBy=newest");
const firstAgain = (again.body?.jobs ?? []).map((j) => j.id);
const same = firstAgain.filter((id, i) => id === newest.ids[i]).length;
console.log(`INFO page-1 re-read: ${same}/${firstAgain.length} ids in the same position (differences mean new arrivals, not a pagination fault)`);
console.log(`requests used: ${used}/${CAP}`);
process.exit(fail ? 1 : 0);
