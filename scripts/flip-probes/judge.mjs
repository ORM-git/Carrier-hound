// Pure PASS/FAIL judges for the flip-day probes. No I/O; probe.mjs fetches, these decide.
// Expected signals come from docs/proposed/edge_cases_flip_rehearsal.md (steps 0-8) and #1003's checklists.
// Live data drifts and `date` is relative ("2 hours ago"), so bodies are compared on job ids, order, matchScore,
// totalCount and field shape, never byte-for-byte.

/** Same row 49 detector as the flag matrix and edge suites. */
export const END = /end.?of.?results|no more (results|jobs)|endMessage|end_message|isEnd|reachedEnd|exhausted|broadened/i;
/** Row 50: unknown requirements are never labeled. */
export const LABEL = /not.?verified|unverified|requirements.?unknown|unknown.?requirements/i;
const ORDER = ["geography", "occupation"];

const check = (name, ok, detail = "") => ({ name, ok: Boolean(ok), detail });
const proj = (b) => b.jobs.map((j) => [j.id, j.matchScore ?? null]);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const firstDiff = (a, b) => { const i = a.findIndex((x, k) => !same(x, b[k])); return i < 0 ? (a.length === b.length ? "" : `length ${a.length} vs ${b.length}`) : `first difference at position ${i}: ${JSON.stringify(a[i])} vs ${JSON.stringify(b[i])}`; };

function shape(body) {
  const ok = body && Array.isArray(body.jobs) && typeof body.totalCount === "number" && body.error === undefined;
  return check("200 body with jobs[] and totalCount, no error", ok, ok ? "" : `got ${JSON.stringify(body)?.slice(0, 160)}`);
}
const noEnd = (b) => check("row 49: no end-of-results message or flag", !END.test(JSON.stringify(b)), (JSON.stringify(b).match(END) || [""])[0]);
const noLabel = (b) => check("row 50: no 'not verified' label", !LABEL.test(JSON.stringify(b)), (JSON.stringify(b).match(LABEL) || [""])[0]);
const verdict = (checks) => ({ pass: checks.every((c) => c.ok), checks });

/** Flag-OFF baseline (rehearsal step 0 / 995.1): no tierProvenance anywhere, no end message, no label. */
export function judgeBaseline(body) {
  const s = shape(body);
  if (!s.ok) return verdict([s]);
  const withProv = body.jobs.filter((j) => "tierProvenance" in j).map((j) => j.id);
  return verdict([s, check("no tierProvenance on any job (tiers off)", withProv.length === 0, withProv.slice(0, 5).join(", ")), noEnd(body), noLabel(body)]);
}

/** Tiers on (rehearsal step 1 / 995.2-995.5). `baseline` is a body saved by the baseline probe just before the flip. */
export function judgeTiers(body, baseline = null) {
  const s = shape(body);
  if (!s.ok) return verdict([s]);
  const prov = body.jobs.map((j) => j.tierProvenance);
  const checks = [s,
    check("every job carries tierProvenance (tiers on)", prov.every((p) => p && Number.isInteger(p.tier) && Array.isArray(p.relaxations)), body.jobs.filter((j) => !j.tierProvenance).map((j) => j.id).slice(0, 5).join(", ")),
  ];
  if (!checks[1].ok) return verdict(checks);
  const tiers = prov.map((p) => p.tier);
  checks.push(check("strict jobs first, then widened tiers in order", tiers.every((t, i) => i === 0 || t >= tiers[i - 1]), tiers.join(",")));
  // Tier k adds exactly one relaxation; geography (saved country) always comes before occupation (role), and tier 0 is strict.
  const bad = prov.filter((p) => p.relaxations.length !== p.tier || p.relaxations.some((r, i) => !ORDER.includes(r) || (i > 0 && ORDER.indexOf(r) <= ORDER.indexOf(p.relaxations[i - 1]))));
  const byTier = new Map();
  for (const p of prov) { const k = JSON.stringify(p.relaxations); if (!byTier.has(p.tier)) byTier.set(p.tier, k); else if (byTier.get(p.tier) !== k) bad.push(p); }
  checks.push(check('relaxations: tier 0 [], tier 1 ["geography"] (or ["occupation"] with no saved country), tier 2 ["geography","occupation"]', bad.length === 0, bad.slice(0, 3).map((p) => JSON.stringify(p)).join(" ")));
  checks.push(noEnd(body), noLabel(body));
  if (baseline) {
    const strict = body.jobs.filter((j) => j.tierProvenance.tier === 0).map((j) => [j.id, j.matchScore ?? null]);
    checks.push(check("tier 0 equals the flag-off list (ids, order, scores)", same(strict, proj(baseline)), firstDiff(strict, proj(baseline))));
    checks.push(check("totalCount grew or stayed (widened jobs added)", body.totalCount >= baseline.totalCount, `${baseline.totalCount} -> ${body.totalCount}`));
    const base = new Map(proj(baseline));
    const moved = body.jobs.filter((j) => base.has(j.id) && base.get(j.id) !== (j.matchScore ?? null)).map((j) => `${j.id}: ${base.get(j.id)} -> ${j.matchScore}`);
    checks.push(check("same matchScore for every job present in both responses (scorer untouched)", moved.length === 0, moved.slice(0, 3).join("; ")));
  }
  return verdict(checks);
}

/** Cache on, tiers off (rehearsal steps 3-6 / 1000.1-1000.3): two back-to-back loads agree and match the flag-off list. */
export function judgeCache(first, second, baseline = null) {
  const s1 = shape(first), s2 = shape(second);
  if (!s1.ok || !s2.ok) return verdict([s1, s2]);
  const prov = [...first.jobs, ...second.jobs].some((j) => "tierProvenance" in j);
  const checks = [s1,
    check("tiers off (with tiers on the cache is bypassed by design; unset TIER_CONTINUATION_ENABLED first)", !prov),
    check("second load equals the first (ids, order, scores, totalCount)", same(proj(first), proj(second)) && first.totalCount === second.totalCount, firstDiff(proj(first), proj(second))),
    check("no field added or removed between loads", same(first.jobs.map((j) => Object.keys(j).sort()), second.jobs.map((j) => Object.keys(j).sort()))),
    noEnd(first),
  ];
  if (baseline) checks.push(check("responses unchanged vs the flag-off list (ids, order, scores)", same(proj(first), proj(baseline)), firstDiff(proj(first), proj(baseline))));
  return verdict(checks);
}

export function render(mode, v) {
  return [...v.checks.map((c) => `${c.ok ? "PASS" : "FAIL"}  ${c.name}${!c.ok && c.detail ? `  (${c.detail})` : ""}`), `${v.pass ? "PASS" : "FAIL"}: ${mode}`].join("\n");
}
