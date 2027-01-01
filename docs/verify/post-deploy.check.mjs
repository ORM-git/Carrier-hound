// Post-deploy live check kit (rows 44, 47, 86, 9, 11). Read-only.
// Plain GET requests to our own production site only (or 127.0.0.1/localhost for the CI mock), no login, no writes,
// at most 20 requests (hard cap; this kit uses 8). Never prints tokens or response bodies: only counts and job ids.
// Usage: node docs/verify/post-deploy.check.mjs            (production)
//        node docs/verify/post-deploy.check.mjs --base http://127.0.0.1:PORT   (tests only)
// Exit 1 on any FAIL, 0 otherwise. Checks that need a signed-in user print SKIPPED; see docs/verify/post-deploy.md.

export const PRODUCTION = "https://careermonke.com";
export const MAX_REQUESTS = 20;
// The mask has two spellings: the label the routes emit and the literal the jobs_public view still substitutes
// (issue 4493). src/lib/jobs/radarCompanies.ts owns both; this kit is plain node with no build step, so it cannot
// import that module and repeats the pair here. Keep them in step: a stale literal makes the next deploy report
// FAIL on a correct site.
const MASKED_COMPANY_LABELS = ["Company hidden", "Verified Employer"];
const isMaskedCompany = (value) => MASKED_COMPANY_LABELS.includes(String(value ?? "").trim());
const STATS_PUBLIC_KEYS = ["jobsToday", "updatedAt", "newToday"]; // newToday: #1148, flag-gated count only
const APPLICANT_KEYS = ["applicantCount", "applicant_count", "applicantsCount", "applicants_count", "applicants"];

export function allowedBase(base) {
  if (base === PRODUCTION) return true;
  try {
    const u = new URL(base);
    return u.protocol === "http:" && (u.hostname === "127.0.0.1" || u.hostname === "localhost");
  } catch {
    return false;
  }
}

const empty = (v) => v === undefined || v === null;
const blank = (v) => v === undefined || v === null || v === "";
const ids = (jobs) => jobs.slice(0, 5).map((j) => j?.id ?? "?").join(", ") + (jobs.length > 5 ? ` (+${jobs.length - 5} more)` : "");

/** Per-job policy checks for a guest payload. Each returns the offending jobs (never their values). */
export const GUEST_JOB_RULES = {
  "row 47 identity masked": (j) => !((j.company === undefined || isMaskedCompany(j.company)) && empty(j.companyId) && empty(j.company_id)
    && (empty(j.companyGroupId) || /^[0-9a-f]{12}$/.test(j.companyGroupId))),
  "row 47 apply URL and paid text masked": (j) => !(blank(j.applyUrl) && blank(j.apply_url) && blank(j.description) && (j.skills === undefined || (Array.isArray(j.skills) && j.skills.length === 0))),
  "rows 9/11 guest salary masked": (j) => !(blank(j.salary) && empty(j.salary_display) && empty(j.salary_original) && empty(j.salary_min) && empty(j.salary_max)),
  "row 44 guest carries no logo source": (j) => !(empty(j.logoUrl) && empty(j.logo_url) && empty(j.companyLogoUrl) && empty(j.companyDomain)),
  "row 86 applicant count only when stated": (j) => !APPLICANT_KEYS.every((k) => empty(j[k]) || (Number.isInteger(j[k]) && j[k] >= 0)),
  "guest has no per-user score": (j) => !empty(j.matchScore),
};

export async function runPostDeployChecks({ base = PRODUCTION, fetchImpl = fetch } = {}) {
  if (!allowedBase(base)) throw new Error(`refusing base ${base}: production or localhost only`);
  let requests = 0;
  const results = [];
  const record = (status, name, url, reason) => results.push({ status, name, url, reason });
  const get = async (path) => {
    if (++requests > MAX_REQUESTS) throw new Error("request budget exceeded");
    const url = `${base}${path}`;
    try {
      const r = await fetchImpl(url, { method: "GET", redirect: "follow", headers: { accept: "application/json, text/html" } });
      const text = await r.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* html or not json */ }
      return { url, status: r.status, text, json };
    } catch (e) {
      return { url, status: 0, text: "", json: null, error: String(e?.name || "fetch error") };
    }
  };
  const jobsOf = (res) => (Array.isArray(res.json?.jobs) ? res.json.jobs : null);
  const applyRules = (label, res, jobs) => {
    for (const [name, bad] of Object.entries(GUEST_JOB_RULES)) {
      const offenders = jobs.filter((j) => bad(j));
      record(offenders.length ? "FAIL" : "PASS", `${label}: ${name}`, res.url,
        offenders.length ? `${offenders.length} of ${jobs.length} jobs break it: ${ids(offenders)}` : `${jobs.length} jobs checked`);
    }
  };

  // 1-2. Guest list, pages 1 and 2.
  const p1 = await get("/api/jobs/search?page=1&pageSize=20");
  const p2 = await get("/api/jobs/search?page=2&pageSize=20");
  const j1 = jobsOf(p1), j2 = jobsOf(p2);
  if (p1.status !== 200 || !j1 || j1.length === 0) {
    record("FAIL", "guest search list returns jobs", p1.url, `status ${p1.status}${p1.error ? ` (${p1.error})` : ""}, ${j1 ? j1.length : "no"} jobs`);
  } else {
    record(p1.json.isPro === false ? "PASS" : "FAIL", "guest search list: isPro is false", p1.url, `isPro ${JSON.stringify(p1.json.isPro)}`);
    applyRules("guest list", p1, j1.concat(j2 ?? []));
  }
  if (j1 && j2) {
    const seen = new Set(j1.map((j) => j.id));
    const dup = j2.filter((j) => seen.has(j.id));
    record(dup.length ? "FAIL" : "PASS", "row 86 (API side): no job repeats across pages 1-2", p2.url, dup.length ? `repeated: ${ids(dup)}` : `${j1.length + j2.length} ids distinct`);
  } else {
    record("SKIPPED", "row 86 (API side): no job repeats across pages 1-2", p2.url, `page 2 status ${p2.status} or no jobs`);
  }

  // 3. Guest detail (single job via search ?id=).
  const firstId = j1?.[0]?.id;
  if (firstId) {
    const d = await get(`/api/jobs/search?id=${encodeURIComponent(firstId)}`);
    const dj = jobsOf(d);
    if (d.status === 200 && dj && dj.length) applyRules("guest detail", d, dj);
    else record("FAIL", "guest detail returns the job", d.url, `status ${d.status}, ${dj ? dj.length : "no"} jobs`);
  } else {
    record("SKIPPED", "guest detail", `${base}/api/jobs/search?id=`, "no job id from the list");
  }

  // 4. Guest recommended.
  const rec = await get("/api/jobs/recommended?pageSize=10");
  const rj = jobsOf(rec);
  if (rec.status === 200 && rj && rj.length) applyRules("guest recommended", rec, rj);
  else record("SKIPPED", "guest recommended", rec.url, `status ${rec.status}, ${rj ? rj.length : "no"} jobs (nothing to check)`);

  // 5. Pro gate.
  const pro = await get(`/api/jobs/pro?id=${encodeURIComponent(firstId ?? "x")}`);
  record(pro.status === 401 ? "PASS" : "FAIL", "Pro detail refuses a guest (401)", pro.url, `status ${pro.status}`);

  // 6. Stats: public keys only.
  const st = await get("/api/stats");
  if (st.status === 200 && st.json && typeof st.json === "object") {
    const extra = Object.keys(st.json).filter((k) => !STATS_PUBLIC_KEYS.includes(k));
    record(extra.length ? "FAIL" : "PASS", "stats exposes only public keys", st.url, extra.length ? `extra keys: ${extra.join(", ")}` : `keys: ${Object.keys(st.json).join(", ")}`);
  } else {
    record("FAIL", "stats exposes only public keys", st.url, `status ${st.status}`);
  }

  // 7. Radar: no real employer names for guests.
  const rd = await get("/api/radar");
  if (rd.status === 200 && rd.json) {
    const lists = [...(Array.isArray(rd.json.cities) ? rd.json.cities : []).map((c) => c?.topCompanies), rd.json.worldwideRemote?.topCompanies].filter(Array.isArray);
    const names = lists.flat().filter((n) => !isMaskedCompany(n));
    record(names.length ? "FAIL" : "PASS", "row 47 radar shows no real employers", rd.url, names.length ? `${names.length} employer names present` : `${lists.length} lists checked`);
  } else {
    record("SKIPPED", "row 47 radar shows no real employers", rd.url, `status ${rd.status}`);
  }

  // 8. /jobs page HTML carries no unmasked apply URL or employer domain.
  const pg = await get("/jobs");
  if (pg.status === 200) {
    const leak = /"applyUrl":"https?:|"companyDomain":"[^"]/.test(pg.text);
    record(leak ? "FAIL" : "PASS", "/jobs HTML has no apply URL or employer domain", pg.url, leak ? "found an unmasked applyUrl or companyDomain in the page" : `${pg.text.length} bytes scanned`);
  } else {
    record("FAIL", "/jobs page renders", pg.url, `status ${pg.status}`);
  }

  // Signed-in checks: manual (docs/verify/post-deploy.md, section "Manual").
  for (const [name, why] of [
    ["rows 9/11 Free salary shown when present, \"\" when absent", "needs a Free sign-in (manual M1)"],
    ["rows 9/11 Free UI reads \"Not disclosed\" when no salary", "needs a Free sign-in (manual M2)"],
    ["row 47 Pro positive control (real company)", "needs a Pro sign-in (manual M3)"],
    ["row 44 Pro logo hide policy (no-source logos hidden)", "needs a Pro sign-in (manual M4)"],
    ["row 86 hidden jobs view: unhide without duplicates", "needs a sign-in with hidden jobs (manual M5)"],
  ]) record("SKIPPED", name, `${base}/jobs`, why);

  return { results, requests };
}

export function format(r) {
  return `${r.status.padEnd(7)} ${r.name} | ${r.url} | ${r.reason}`;
}

const isMain = typeof process !== "undefined" && process.argv[1] && /post-deploy\.check\.mjs$/.test(process.argv[1]);
if (isMain) {
  const i = process.argv.indexOf("--base");
  const base = i >= 0 ? process.argv[i + 1] : PRODUCTION;
  runPostDeployChecks({ base }).then(({ results, requests }) => {
    for (const r of results) console.log(format(r));
    const n = (s) => results.filter((r) => r.status === s).length;
    console.log(`\n${n("PASS")} PASS, ${n("FAIL")} FAIL, ${n("SKIPPED")} SKIPPED, ${requests} GET requests`);
    process.exit(n("FAIL") ? 1 : 0);
  }, (e) => { console.error(`error: ${e.message}`); process.exit(2); });
}
