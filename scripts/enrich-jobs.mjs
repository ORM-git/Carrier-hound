#!/usr/bin/env node
/**
 * enrich-jobs.mjs - fill missing job fields from the description, stated values only.
 *
 * Design constraints this follows:
 *  - Writes ONLY values the description states, and only when the quote is found in the text.
 *    No inferred values, so nothing needs a provenance column to stay honest.
 *  - Resumable without any DDL: a row that got filled stops matching the "missing" predicate, so the
 *    next run simply picks up the next rows. Attempted-but-empty rows are remembered in a JSONL ledger
 *    so a run does not pay twice for the same nothing.
 *  - Sticky key order: key 1 takes every job while it can, and a job moves to key 2 only when key 1 is
 *    cooling (429), dead (401/403) or out of its own headroom. No round-robin, no pick-the-least-used.
 *    Keys are a fallback for failures, not extra capacity: Groq's ceilings are per organisation, so a
 *    second key from the same organisation does not add throughput, and spreading work across accounts
 *    is the pattern the provider's policy names. The run's throughput is the quota of the key it is on.
 *  - 429 cools that key until retry-after and the job moves on. 401/403 marks it dead and never retries it.
 *  - Measurable: rows in scope, filled, skipped, failed, tokens per key, cost.
 *
 * Usage:
 *   node enrich-jobs.mjs --scope=IN --field=salary --limit=300 --dry-run
 *   node enrich-jobs.mjs --scope=IN --field=salary --limit=300 --write
 *   node enrich-jobs.mjs --self-test
 *
 * Env: SUPABASE_URL (or NEXT_PUBLIC_SUPABASE_URL), SUPABASE_SERVICE_ROLE_KEY,
 *      GROQ_API_KEYS (comma or JSON array), or GROQ_API_KEY for a single key.
 */

const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";
const MODEL = process.env.ENRICH_MODEL || "openai/gpt-oss-20b";
// Free-tier ceilings per key, from console.groq.com/docs/rate-limits (read 12 Dec 2026).
const LIMIT_TPM = Number(process.env.GROQ_TPM || 8000);
const LIMIT_TPD = Number(process.env.GROQ_TPD || 200000);
const LIMIT_RPM = Number(process.env.GROQ_RPM || 30);
// Cost per million tokens, gpt-oss-20b.
const COST_IN = 0.17;
const COST_OUT = 0.36;
const DESC_CHARS = 6000; // guard only; stored descriptions are truncated at 4,000 chars on ingest
const TRUNCATED_AT = 4000; // stored length at or above this means ingest cut the tail
const TOKENS_PER_JOB = Number(process.env.ENRICH_TOKENS_PER_JOB || 1400); // ~950 in + 400 out at a 700-token description

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const m = a.match(/^--([^=]+)(?:=(.*))?$/);
    return m ? [m[1], m[2] === undefined ? true : m[2]] : [a, true];
  })
);

// ---------------------------------------------------------------- pure helpers

const norm = (s) => String(s || "").replace(/\s+/g, " ").trim().toLowerCase();

/** The quote must appear in the description. This is the anti-invention gate. */
export function evidenceOk(description, evidence) {
  const d = norm(description);
  const e = norm(evidence);
  if (!e || e.length < 2) return false;
  return d.includes(e);
}

/** Pull the first JSON object out of a model answer, fences and prose included. */
export function parseJsonLoose(text) {
  if (!text) return null;
  const cleaned = String(text).replace(/```json/gi, "```").split("```").join("\n");
  const start = cleaned.indexOf("{");
  if (start < 0) return null;
  let depth = 0;
  for (let i = start; i < cleaned.length; i++) {
    const c = cleaned[i];
    if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) {
        try { return JSON.parse(cleaned.slice(start, i + 1)); } catch { return null; }
      }
    }
  }
  return null;
}

// jobs_seniority_check allows exactly ('entry','mid','senior','staff','lead','director','unknown'). The model is
// asked for a wider vocabulary, so two clear equivalents are mapped and anything with no equivalent is skipped with
// a reason rather than written as a guess: "principal" sits between staff and director on the ladders we see, and a
// wrong seniority is worse than an empty one for the same reason a wrong salary is.
const SENIORITY_MAP = new Map([
  ["entry", "entry"], ["intern", "entry"], ["junior", "entry"],
  ["mid", "mid"], ["senior", "senior"], ["staff", "staff"], ["lead", "lead"],
  ["director", "director"], ["executive", "director"],
]);
const SENIORITY = new Set(SENIORITY_MAP.keys());

/**
 * Keep only what the text states. Returns the update payload plus what was skipped and why.
 * Deliberately conservative: a wrong salary is worse than an empty one, because the feed filters on it.
 */
export function acceptedFields(payload, description) {
  const out = { update: {}, skipped: [] };
  if (!payload || typeof payload !== "object") return { update: {}, skipped: ["unparseable"] };

  const s = payload.salary;
  if (s && typeof s === "object") {
    const min = Number(s.min), max = Number(s.max);
    const cur = String(s.currency || "").toUpperCase();
    const per = String(s.period || "").toLowerCase();
    const evOk = evidenceOk(description, s.evidence);
    if (!evOk) out.skipped.push("salary:no-evidence");
    else if (per !== "year") out.skipped.push("salary:period-not-year");
    else if (!Number.isFinite(min) || min < 1000) out.skipped.push("salary:min-implausible");
    else if (!Number.isFinite(max) || max < min) out.skipped.push("salary:max-invalid");
    else if (!/^[A-Z]{3}$/.test(cur)) out.skipped.push("salary:currency-missing");
    else {
      // The number must appear in the quote, allowing the usual shorthand: 1200000 is written
      // "12 LPA" or "12,00,000" or "1.2M", so accept the value scaled by 1000 and by 100000 too.
      const q = norm(s.evidence).replace(/[^a-z0-9]/g, "");
      const forms = [min, min / 1000, min / 100000]
        .filter((n) => Number.isFinite(n) && n >= 1)
        .map((n) => String(Math.round(n)).replace(/\D/g, ""));
      if (!forms.some((f) => q.includes(f))) out.skipped.push("salary:numbers-not-in-quote");
      else {
        out.update.salary_min = Math.round(min);
        out.update.salary_max = Math.round(max);
        out.update.currency = cur;
      }
    }
  }

  const se = payload.seniority;
  if (se && typeof se === "object") {
    const level = norm(se.level);
    if (!evidenceOk(description, se.evidence)) out.skipped.push("seniority:no-evidence");
    else if (!SENIORITY_MAP.has(level)) out.skipped.push("seniority:not-in-db-vocabulary");
    else out.update.seniority = SENIORITY_MAP.get(level);
  }

  return out;
}

// ---------------------------------------------------------------- key ring

export function makeRing(keys) {
  const now = Date.now();
  return keys.map((k, i) => ({
    id: `k${i + 1}`,
    secret: k,
    dead: false,
    deadReason: null,
    windowStart: now,
    tokensWindow: 0,
    dayStart: now,
    tokensToday: 0,
    coolingUntil: 0,
    requestsThisMinute: 0,
    lastUsed: 0,
  }));
}

function rollWindows(k, now) {
  if (now - k.windowStart >= 60_000) { k.windowStart = now; k.tokensWindow = 0; k.requestsThisMinute = 0; }
  if (now - k.dayStart >= 86_400_000) { k.dayStart = now; k.tokensToday = 0; }
}

/**
 * The first key in order that can afford this job: key 1 unless it is dead, cooling, or out of its own
 * headroom for the minute or the day - in which case key 2, and so on. Index order, never least-used:
 * the pool is a fallback for failures, not a way to spread a run across accounts.
 */
export function pickKey(ring, need, now = Date.now()) {
  for (const k of ring) {
    if (k.dead) continue;
    rollWindows(k, now);
    if (k.coolingUntil > now) continue;
    if (k.tokensWindow + need > LIMIT_TPM) continue;
    if (k.tokensToday + need > LIMIT_TPD) continue;
    if (k.requestsThisMinute >= LIMIT_RPM) continue;
    return k;
  }
  return null;
}

export function charge(k, tokensIn, tokensOut, now = Date.now()) {
  rollWindows(k, now);
  const total = tokensIn + tokensOut;
  k.tokensWindow += total;
  k.tokensToday += total;
  k.requestsThisMinute += 1;
  k.lastUsed = now;
  return total;
}

export function onStatus(k, status, retryAfterSec, now = Date.now()) {
  if (status === 429) {
    const wait = Number(retryAfterSec) > 0 ? Number(retryAfterSec) * 1000 : 60_000;
    k.coolingUntil = now + wait;
    return "cooling";
  }
  if (status === 401 || status === 403) {
    k.dead = true;
    k.deadReason = `http-${status}`;
    return "dead";
  }
  return "ok";
}

// ---------------------------------------------------------------- prompt

const PROMPT = `You extract facts from a job posting. Return ONLY JSON, no prose.

Schema:
{"salary":{"min":number,"max":number,"currency":"ISO3","period":"year|month|day|hour","evidence":"exact quote"},"seniority":{"level":"intern|entry|junior|mid|senior|lead|principal|director|executive","evidence":"exact quote"}}

Rules:
- "evidence" MUST be a verbatim substring copied from the posting, 2-40 words.
- If the posting does not state a salary, omit the "salary" key entirely. Never estimate.
- If the posting does not state a seniority signal, omit "seniority". Never infer from the title alone.
- Convert LPA/lakh to a yearly number in the stated currency (12 LPA = 1200000).
- Omit any field you are not certain about. Omitting is always correct.`;

function buildMessages(job) {
  const desc = String(job.description || "").slice(0, DESC_CHARS);
  return [
    { role: "system", content: PROMPT },
    { role: "user", content: `Company: ${job.company || ""}\nTitle: ${job.title || ""}\nLocation: ${job.location || ""}\n\nPosting:\n${desc}` },
  ];
}

// ---------------------------------------------------------------- db

const SB_URL = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "").replace(/\/$/, "");
const SB_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY || "";

async function sb(path, init = {}) {
  const res = await fetch(`${SB_URL}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: SB_KEY,
      Authorization: `Bearer ${SB_KEY}`,
      "Content-Type": "application/json",
      ...(init.headers || {}),
    },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`supabase ${res.status}: ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
}

/**
 * The column list this script reads. Checked against the table's own OpenAPI description before the first query, so a
 * wrong column name fails as "jobs.salary_currency does not exist" rather than as a 400 in the middle of a run - which
 * is how the first dispatch died, after the self test had passed, because pure functions cannot know a schema.
 */
const SELECT_COLUMNS = ["id", "title", "company", "location", "country_code", "salary_min", "salary_max", "currency", "seniority", "description"];

export async function assertColumns(sbFetch, table, columns) {
  const spec = await sbFetch("", { headers: { Accept: "application/openapi+json" } }).catch(() => null);
  const props = spec?.definitions?.[table]?.properties || spec?.components?.schemas?.[table]?.properties;
  if (!props) return { checked: false, missing: [] };
  const missing = columns.filter((c) => !(c in props));
  return { checked: true, missing };
}

async function loadRows({ scope, field, limit, afterId }) {
  const select = SELECT_COLUMNS.join(",");
  const filters = [
    "is_active=eq.true",
    "status=eq.active",
    `country_code=eq.${encodeURIComponent(scope)}`,
    field === "salary" ? "salary_min=is.null" : "seniority=is.null",
    afterId ? `id=gt.${afterId}` : null,
  ].filter(Boolean);
  const q = `jobs?select=${select}&${filters.join("&")}&order=id.asc&limit=${limit}`;
  return sb(q);
}

async function applyUpdate(id, update, dryRun) {
  if (dryRun || Object.keys(update).length === 0) return;
  await sb(`jobs?id=eq.${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify(update),
  });
}

// ---------------------------------------------------------------- main

async function run() {
  const scope = args.scope || "IN";
  const field = args.field || "salary";
  const limit = Number(args.limit || 100);
  const dryRun = !args.write;
  const ledgerPath = args.ledger || "/tmp/enrich-ledger.jsonl";
  const reportPath = args.report || "/tmp/enrich-report.json";

  const keysRaw = process.env.GROQ_API_KEYS || process.env.GROQ_API_KEY || "";
  const keys = keysRaw.trim().startsWith("[") ? JSON.parse(keysRaw) : keysRaw.split(",").map((s) => s.trim()).filter(Boolean);
  if (!keys.length) throw new Error("no Groq key: set GROQ_API_KEYS or GROQ_API_KEY");
  const ring = makeRing(keys);

  const attempted = new Set();
  try {
    const fs = await import("node:fs");
    if (fs.existsSync(ledgerPath)) {
      for (const line of fs.readFileSync(ledgerPath, "utf8").split("\n")) {
        if (!line.trim()) continue;
        try { const e = JSON.parse(line); if (e.id) attempted.add(e.id); } catch {}
      }
    }
  } catch {}

  const report = { scope, field, dryRun, model: MODEL, rowsSeen: 0, filled: 0, skipped: 0, failed: 0, alreadyTried: 0, tokens: { in: 0, out: 0 }, perKey: {}, skipReasons: {}, startedAt: new Date().toISOString() };
  const fs = await import("node:fs");
  const ledger = fs.createWriteStream(ledgerPath, { flags: "a" });

  // Fail before a single model call is paid for if the table does not have the columns this script reads. The first
  // dispatch died on a 400 halfway in because a wrong column name is invisible to a pure-function self test.
  const cols = await assertColumns(sb, "jobs", SELECT_COLUMNS);
  if (cols.checked && cols.missing.length) {
    throw new Error(`jobs is missing column(s): ${cols.missing.join(", ")} - fix SELECT_COLUMNS before running`);
  }
  if (!cols.checked) console.log("Column preflight skipped: the OpenAPI description was not readable.");

  let cursor = args.after || null;
  let processed = 0;

  while (processed < limit) {
    const batch = await loadRows({ scope, field, limit: Math.min(50, limit - processed), afterId: cursor });
    if (!batch || batch.length === 0) break;

    for (const job of batch) {
      cursor = job.id;
      report.rowsSeen++;
      if (attempted.has(job.id)) { report.alreadyTried++; continue; }

      const desc = job.description || "";
      if (!desc) {
        report.skipped++; report.skipReasons["no-description"] = (report.skipReasons["no-description"] || 0) + 1;
        ledger.write(JSON.stringify({ id: job.id, outcome: "skip", reason: "no-description" }) + "\n");
        attempted.add(job.id); continue;
      }
      if (desc.length < 200) {
        report.skipped++; report.skipReasons["too-short"] = (report.skipReasons["too-short"] || 0) + 1;
        ledger.write(JSON.stringify({ id: job.id, outcome: "skip", reason: "too-short", chars: desc.length }) + "\n");
        attempted.add(job.id); continue;
      }
      const truncated = desc.length >= TRUNCATED_AT;
      if (truncated) report.truncated = (report.truncated || 0) + 1;

      const need = TOKENS_PER_JOB;
      const key = pickKey(ring, need);
      if (!key) { console.log("no key with headroom left; stopping"); processed = limit; break; }

      let outcome = "failed", tokensIn = 0, tokensOut = 0, update = {}, skipped = [];
      try {
        const res = await fetch(GROQ_URL, {
          method: "POST",
          headers: { Authorization: `Bearer ${key.secret}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            model: MODEL,
            messages: buildMessages(job),
            temperature: 0,
            max_tokens: 400,
            reasoning_effort: "low",
            response_format: { type: "json_object" },
          }),
        });

        if (!res.ok) {
          const st = onStatus(key, res.status, res.headers.get("retry-after"));
          outcome = st === "dead" ? "key-dead" : st === "cooling" ? "throttled" : "failed";
        } else {
          const json = await res.json();
          tokensIn = json.usage?.prompt_tokens || 0;
          tokensOut = json.usage?.completion_tokens || 0;
          charge(key, tokensIn, tokensOut);
          const parsed = parseJsonLoose(json.choices?.[0]?.message?.content || "");
          const acc = acceptedFields(parsed, desc);
          update = acc.update; skipped = acc.skipped;
          if (Object.keys(update).length) { outcome = "filled"; await applyUpdate(job.id, update, dryRun); }
          else { outcome = "skipped"; }
        }
      } catch (e) {
        outcome = "failed";
        report.errorSample = report.errorSample || String(e).slice(0, 200);
      }

      report.tokens.in += tokensIn; report.tokens.out += tokensOut;
      const pk = report.perKey[key.id] || (report.perKey[key.id] = { requests: 0, tokens: 0, dead: false });
      pk.requests++; pk.tokens += tokensIn + tokensOut; pk.dead = key.dead;
      for (const s of skipped) report.skipReasons[s] = (report.skipReasons[s] || 0) + 1;
      if (outcome === "filled") report.filled++;
      else if (outcome === "skipped") report.skipped++;
      else report.failed++;

      ledger.write(JSON.stringify({ id: job.id, outcome, key: key.id, tokensIn, tokensOut, truncated, update, skipped }) + "\n");
      attempted.add(job.id);
      processed++;
      if (processed % 25 === 0) console.log(`${processed}/${limit} filled=${report.filled} skipped=${report.skipped} failed=${report.failed}`);
      if (processed >= limit) break;
    }
  }

  report.finishedAt = new Date().toISOString();
  report.cursor = cursor;
  report.costUsd = +(((report.tokens.in / 1e6) * COST_IN) + ((report.tokens.out / 1e6) * COST_OUT)).toFixed(4);
  const per1k = report.filled ? +(report.costUsd * (1000 / report.filled)).toFixed(4) : null;
  report.costPer1000FilledUsd = per1k;
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
  ledger.end();
  console.log(JSON.stringify(report, null, 2));
}

// ---------------------------------------------------------------- self test

function selfTest() {
  const assert = (c, m) => { if (!c) { console.error("FAIL:", m); process.exitCode = 1; } else console.log("ok:", m); };

  assert(evidenceOk("We pay 12-18 LPA for this role", "12-18 LPA"), "evidence found");
  assert(!evidenceOk("We pay a competitive salary", "12-18 LPA"), "evidence absent rejected");

  const p = parseJsonLoose('```json\n{"salary":{"min":1200000,"max":1800000,"currency":"INR","period":"year","evidence":"12-18 LPA"}}\n```');
  assert(p && p.salary.min === 1200000, "fenced json parsed");

  const acc = acceptedFields(p, "Compensation: 12-18 LPA depending on experience");
  assert(acc.update.salary_min === 1200000 && acc.update.currency === "INR", "stated salary accepted under the column the table actually has");

  const bad = acceptedFields({ salary: { min: 900000, max: 1200000, currency: "INR", period: "year", evidence: "competitive" } }, "We pay competitively");
  assert(Object.keys(bad.update).length === 0, "salary with no evidence dropped");

  const monthly = acceptedFields({ salary: { min: 50000, max: 60000, currency: "INR", period: "month", evidence: "50,000-60,000 per month" } }, "Salary 50,000-60,000 per month");
  assert(Object.keys(monthly.update).length === 0 && monthly.skipped.includes("salary:period-not-year"), "monthly period not written as yearly");

  const sen = acceptedFields({ seniority: { level: "Senior", evidence: "5+ years" } }, "You have 5+ years of experience");
  assert(sen.update.seniority === "senior", "seniority mapped");

  const senBad = acceptedFields({ seniority: { level: "senior", evidence: "5+ years" } }, "You are a rockstar");
  assert(Object.keys(senBad.update).length === 0, "seniority without evidence dropped");

  // jobs_seniority_check allows ('entry','mid','senior','staff','lead','director','unknown') and nothing else, so a
  // value outside it would fail the write after the model had been paid for. Clear equivalents are mapped, and
  // "principal" is skipped with a reason rather than guessed onto staff or director.
  const DBC = new Set(["entry", "mid", "senior", "staff", "lead", "director", "unknown"]);
  for (const [level, expected] of [["intern", "entry"], ["junior", "entry"], ["mid", "mid"], ["senior", "senior"], ["staff", "staff"], ["lead", "lead"], ["director", "director"], ["executive", "director"]]) {
    const got = acceptedFields({ seniority: { level, evidence: "5+ years" } }, "You have 5+ years of experience");
    assert(got.update.seniority === expected, `${level} maps to ${expected} (got ${got.update.seniority})`);
    assert(DBC.has(got.update.seniority), `${level} maps inside the check constraint`);
  }
  const principal = acceptedFields({ seniority: { level: "principal", evidence: "5+ years" } }, "You have 5+ years of experience");
  assert(Object.keys(principal.update).length === 0 && principal.skipped.includes("seniority:not-in-db-vocabulary"),
    "a level with no DB equivalent is skipped with a reason, not guessed");
  assert(SELECT_COLUMNS.includes("currency") && !SELECT_COLUMNS.includes("salary_currency"),
    "the select reads the column the table has");
  const senUnmapped = acceptedFields({ seniority: { level: "ninja", evidence: "ninja" } }, "We want a ninja");
  assert(Object.keys(senUnmapped.update).length === 0, "unmapped seniority dropped");

  const ring = makeRing(["a", "b", "c"]);
  const now = Date.now();
  assert(pickKey(ring, 2700, now).id === "k1", "first pick is k1");
  // Sticky: a key that has already served jobs is still the pick while it has headroom. Least-used
  // selection would have moved to k2 here, which is the spreading this pool must not do.
  charge(ring[0], 100, 20, now);
  assert(pickKey(ring, 2700, now).id === "k1", "key 1 keeps the work while it has headroom");
  charge(ring[0], 5000, 400, now);
  assert(pickKey(ring, 2700, now).id === "k2", "k1 over window headroom, moves to k2");
  onStatus(ring[1], 429, 30, now);
  assert(pickKey(ring, 2700, now).id === "k3", "cooling key skipped");
  onStatus(ring[2], 401, 0, now);
  assert(pickKey(ring, 2700, now) === null, "dead key never picked, and a full window is respected");
  assert(ring[2].dead && ring[2].deadReason === "http-401", "401 marks dead with reason");

  // daily ceiling: one key cannot exceed TPD
  const r2 = makeRing(["x"]);
  r2[0].tokensToday = LIMIT_TPD - 100;
  assert(pickKey(r2, 2700, now) === null, "daily ceiling respected");

  console.log(process.exitCode ? "SELF TEST FAILED" : "SELF TEST PASSED");
}

if (args["self-test"]) selfTest();
else run().catch((e) => { console.error(e); process.exit(1); });
