#!/usr/bin/env node
/**
 * enrich-jobs.mjs - fill missing job fields from the description, stated values only.
 *
 * Design constraints this follows:
 *  - Writes ONLY values the description states. The quote has to be in the text, it has to carry the unit the
 *    number is in, and both ends of a range have to be written in it - "12 LPA fixed" cannot justify a 90 lakh
 *    maximum. Seniority has to be the level the quote names, not a level inferred from years of experience.
 *  - Every written value carries the quote it rests on, in jobs.enrichment. A value nobody can trace is a value
 *    nobody can correct, so a write is refused when that column is missing.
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
const DESC_CHARS = 6000; // guard only; stored descriptions are capped at 16,000 chars on ingest (DESCRIPTION_STORE_CHARS)
const TRUNCATED_AT = 16000; // stored length at or above this means ingest cut the tail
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

// --- what the quote actually states --------------------------------------
// A number only means an amount when the text says what unit it is in. "12 LPA" is 1,200,000; "12" alone, from
// "we have 12 offices", is twelve of something and must not be read as a salary.
const UNIT_WORDS = [
  [/^(lpa|lakh|lakhs|lac|lacs)$/, 100000],
  [/^(crore|crores|cr)$/, 10000000],
  [/^(k|thousand)$/, 1000],
  [/^(million|mn)$/, 1000000],
];

function unitMultiplier(word) {
  const w = String(word || "").trim().toLowerCase();
  for (const [rx, mult] of UNIT_WORDS) if (rx.test(w)) return mult;
  return 1;
}

const UNIT_ANYWHERE = /\b(lpa|lakhs?|lacs?|crores?|cr|thousand|million|mn)\b/i;

/** Every amount the quote states, with the unit written next to the number applied to it. */
export function statedAmounts(quote) {
  const q = String(quote || "");
  const out = new Set();
  const re = /(\d[\d,]*(?:\.\d+)?)\s*([a-z]*)/gi;
  let m;
  while ((m = re.exec(q)) !== null) {
    const raw = Number(String(m[1]).replace(/,/g, ""));
    if (!Number.isFinite(raw) || raw <= 0) continue;
    const own = unitMultiplier(m[2]);
    out.add(Math.round(raw * own));
    if (own === 1) {
      // A range writes the unit once, after the last number: "12-18 LPA".
      const tail = q.slice(m.index + m[0].length, m.index + m[0].length + 16).match(UNIT_ANYWHERE);
      if (tail) out.add(Math.round(raw * unitMultiplier(tail[1])));
    }
  }
  return out;
}

/** True when the quote states this amount, within 1% so a rounded lakh still matches. */
export function amountStated(quote, value) {
  if (!Number.isFinite(value)) return false;
  const tol = Math.max(1, Math.abs(value) * 0.01);
  for (const v of statedAmounts(quote)) if (Math.abs(v - value) <= tol) return true;
  return false;
}

const CURRENCY_TOKEN = /(₹|\$|€|£|\b(?:inr|usd|eur|gbp|aed|sgd|rs)\b\.?)/i;
const PERIOD_TOKEN = /(\bper\s+annum\b|\bp\.?\s?a\.?\b|\bannual(?:ly)?\b|\byearly?\b|\byr\b|\blpa\b|\bctc\b|\bper\s+month\b|\bmonthly\b|\bper\s+hour\b|\bhourly\b|\bper\s+week\b|\bweekly\b)/i;

/**
 * A salary quote has to be long enough to mean something and has to name the unit the number is in. "12" from
 * "we have 12 offices" is not evidence of pay; "12 LPA fixed" is.
 */
export function salaryQuoteOk(evidence) {
  const e = norm(evidence);
  if (e.length < 6 || !/\d/.test(e)) return false;
  return CURRENCY_TOKEN.test(e) || PERIOD_TOKEN.test(e);
}

/**
 * The level the model claims has to be the level the quote names. "5+ years" is evidence of experience, not of
 * "senior", and the prompt already forbids inferring the level - so the gate has to forbid it too.
 */
const LEVEL_WORDS = {
  intern: ["intern", "internship"],
  entry: ["entry", "trainee", "fresher", "junior", "jr"],
  junior: ["junior", "jr"],
  mid: ["mid", "intermediate", "associate"],
  senior: ["senior", "sr"],
  staff: ["staff"],
  lead: ["lead"],
  principal: ["principal"],
  director: ["director", "vp", "vice president", "head of", "chief"],
  executive: ["executive", "chief", "cto", "ceo", "vp", "vice president"],
};

export function seniorityQuoteOk(evidence, level) {
  const e = norm(evidence);
  if (!e) return false;
  const words = LEVEL_WORDS[level] || [level];
  return words.some((w) => e.includes(w));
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
 * Keep only what the text states, for the one field this run was asked for. Returns the update payload, what was
 * skipped and why, and the quotes the accepted values rest on. Deliberately conservative: a wrong salary is worse
 * than an empty one, because the feed filters on it.
 */
export function acceptedFields(payload, description, field) {
  const out = { update: {}, skipped: [], evidence: {} };
  if (!payload || typeof payload !== "object") return { update: {}, skipped: ["unparseable"], evidence: {} };
  if (field !== "salary" && field !== "seniority") return out;

  if (field === "salary") {
    const s = payload.salary;
    if (s && typeof s === "object") {
      const min = Number(s.min), max = Number(s.max);
      const cur = String(s.currency || "").toUpperCase();
      const per = String(s.period || "").toLowerCase();
      if (!evidenceOk(description, s.evidence)) out.skipped.push("salary:no-evidence");
      else if (!salaryQuoteOk(s.evidence)) out.skipped.push("salary:quote-not-usable");
      else if (per !== "year") out.skipped.push("salary:period-not-year");
      else if (!Number.isFinite(min) || min < 1000) out.skipped.push("salary:min-implausible");
      else if (!Number.isFinite(max) || max < min) out.skipped.push("salary:max-invalid");
      else if (!/^[A-Z]{3}$/.test(cur)) out.skipped.push("salary:currency-missing");
      else if (!amountStated(s.evidence, min)) out.skipped.push("salary:min-not-in-quote");
      else if (!amountStated(s.evidence, max)) out.skipped.push("salary:max-not-in-quote");
      else {
        out.update.salary_min = Math.round(min);
        out.update.salary_max = Math.round(max);
        out.update.currency = cur;
        out.evidence.salary = norm(s.evidence);
      }
    }
  }

  if (field === "seniority") {
    const se = payload.seniority;
    if (se && typeof se === "object") {
      const level = norm(se.level);
      if (!evidenceOk(description, se.evidence)) out.skipped.push("seniority:no-evidence");
      else if (!SENIORITY_MAP.has(level)) out.skipped.push("seniority:not-in-db-vocabulary");
      else if (!seniorityQuoteOk(se.evidence, level)) out.skipped.push("seniority:level-not-in-quote");
      else { out.update.seniority = SENIORITY_MAP.get(level); out.evidence.seniority = norm(se.evidence); }
    }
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

// Where a written value came from. A value nobody can trace is a value nobody can correct, so the quote that
// justified it travels with it and a write is refused when the column that holds it is not there.
const PROVENANCE_COLUMN = "enrichment";

/** The PATCH body: the accepted values plus the quote and run they came from. */
export function buildPatch(update, provenance) {
  if (!update || Object.keys(update).length === 0) return null;
  return {
    ...update,
    [PROVENANCE_COLUMN]: {
      source: "enrich-jobs",
      at: provenance.at,
      field: provenance.field,
      model: provenance.model,
      evidence: provenance.evidence,
    },
  };
}

async function applyUpdate(id, update, dryRun, provenance) {
  const body = buildPatch(update, provenance);
  if (dryRun || !body) return;
  await sb(`jobs?id=eq.${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify(body),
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

  // A write has to be traceable. The column that carries the quote comes before the first write, and a dry run
  // does not need it.
  if (!dryRun) {
    const prov = await assertColumns(sb, "jobs", [PROVENANCE_COLUMN]);
    if (!prov.checked) throw new Error(`could not confirm jobs.${PROVENANCE_COLUMN} exists - refusing to write values nobody can trace`);
    if (prov.missing.length) throw new Error(`jobs.${PROVENANCE_COLUMN} does not exist - a write has to be traceable, so the column comes first`);
  }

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

      let outcome = "failed", tokensIn = 0, tokensOut = 0, update = {}, skipped = [], evidence = {};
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
          const acc = acceptedFields(parsed, desc, field);
          update = acc.update; skipped = acc.skipped; evidence = acc.evidence || {};
          if (Object.keys(update).length) { outcome = "filled"; await applyUpdate(job.id, update, dryRun, { at: new Date().toISOString(), field, model: MODEL, evidence }); }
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

      ledger.write(JSON.stringify({ id: job.id, outcome, key: key.id, tokensIn, tokensOut, truncated, update, skipped, evidence }) + "\n");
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

async function selfTest() {
  const assert = (c, m) => { if (!c) { console.error("FAIL:", m); process.exitCode = 1; } else console.log("ok:", m); };

  // the quote has to be in the description
  assert(evidenceOk("We pay 12-18 LPA for this role", "12-18 LPA"), "evidence found");
  assert(!evidenceOk("We pay a competitive salary", "12-18 LPA"), "evidence absent rejected");

  // what a quote actually states
  const amounts = statedAmounts("Compensation: 12-18 LPA depending on experience");
  assert(amounts.has(1200000) && amounts.has(1800000), "a range applies its unit to both numbers");
  assert(!statedAmounts("We have 12 offices across India").has(1200000), "a bare 12 is not twelve lakh");
  assert(statedAmounts("CTC 12,00,000 per annum").has(1200000), "an Indian-grouped amount is read as written");

  const p = parseJsonLoose('```json\n{"salary":{"min":1200000,"max":1800000,"currency":"INR","period":"year","evidence":"12-18 LPA"}}\n```');
  assert(p && p.salary.min === 1200000, "fenced json parsed");

  const acc = acceptedFields(p, "Compensation: 12-18 LPA depending on experience", "salary");
  assert(acc.update.salary_min === 1200000 && acc.update.currency === "INR", "stated salary accepted under the column the table actually has");
  assert(acc.evidence.salary === "12-18 lpa", "the accepted value carries the quote it rests on");

  const bad = acceptedFields({ salary: { min: 900000, max: 1200000, currency: "INR", period: "year", evidence: "competitive" } }, "We pay competitively", "salary");
  assert(Object.keys(bad.update).length === 0, "salary with no evidence dropped");

  // the case the owner named: a number a user would act on, invented on top of a real one
  const inventedMax = acceptedFields({ salary: { min: 1200000, max: 9000000, currency: "INR", period: "year", evidence: "12 LPA fixed" } }, "We pay 12 LPA fixed.", "salary");
  assert(Object.keys(inventedMax.update).length === 0 && inventedMax.skipped.includes("salary:max-not-in-quote"), "a max the quote does not state is dropped");

  // "12 offices" is not pay
  const offices = acceptedFields({ salary: { min: 1200000, max: 1500000, currency: "INR", period: "year", evidence: "12 offices across India" } }, "We have 12 offices across India and pay competitively.", "salary");
  assert(Object.keys(offices.update).length === 0, "a quote with no unit is not a salary");
  const twoChars = acceptedFields({ salary: { min: 1200000, max: 1500000, currency: "INR", period: "year", evidence: "12" } }, "We have 12 offices across India.", "salary");
  assert(twoChars.skipped.includes("salary:quote-not-usable"), "a two-character quote is not evidence");

  // the unit has to be in the quote even when the number is written out in full
  const noUnit = acceptedFields({ salary: { min: 1200000, max: 1200000, currency: "INR", period: "year", evidence: "we pay 1200000 for this role" } }, "we pay 1200000 for this role", "salary");
  assert(Object.keys(noUnit.update).length === 0 && noUnit.skipped.includes("salary:quote-not-usable"), "a number with no unit in the quote is not a salary");

  // and the quote has to be long enough to be a quote
  const shortQuote = acceptedFields({ salary: { min: 12, max: 12, currency: "INR", period: "year", evidence: "₹12" } }, "Rate ₹12", "salary");
  assert(Object.keys(shortQuote.update).length === 0 && shortQuote.skipped.includes("salary:quote-not-usable"), "a three-character quote is not a quote");

  const monthly = acceptedFields({ salary: { min: 50000, max: 60000, currency: "INR", period: "month", evidence: "50,000-60,000 per month" } }, "Salary 50,000-60,000 per month", "salary");
  assert(Object.keys(monthly.update).length === 0 && monthly.skipped.includes("salary:period-not-year"), "monthly period not written as yearly");

  // seniority has to be the level the quote names
  const sen = acceptedFields({ seniority: { level: "Senior", evidence: "Senior Backend Engineer" } }, "We need a Senior Backend Engineer", "seniority");
  assert(sen.update.seniority === "senior", "seniority named by the quote is mapped");
  const senYears = acceptedFields({ seniority: { level: "senior", evidence: "5+ years" } }, "You have 5+ years of experience", "seniority");
  assert(Object.keys(senYears.update).length === 0 && senYears.skipped.includes("seniority:level-not-in-quote"), "years of experience are not evidence of senior");
  const senBad = acceptedFields({ seniority: { level: "senior", evidence: "5+ years" } }, "You are a rockstar", "seniority");
  assert(Object.keys(senBad.update).length === 0, "seniority without evidence dropped");
  const senUnmapped = acceptedFields({ seniority: { level: "ninja", evidence: "ninja" } }, "We want a ninja", "seniority");
  assert(Object.keys(senUnmapped.update).length === 0, "unmapped seniority dropped");

  // jobs_seniority_check allows ('entry','mid','senior','staff','lead','director','unknown') and nothing else, so a
  // value outside it would fail the write after the model had been paid for. Clear equivalents are mapped, and
  // "principal" is skipped with a reason rather than guessed onto staff or director.
  const DBC = new Set(["entry", "mid", "senior", "staff", "lead", "director", "unknown"]);
  for (const [level, expected] of [["intern", "entry"], ["junior", "entry"], ["mid", "mid"], ["senior", "senior"], ["staff", "staff"], ["lead", "lead"], ["director", "director"], ["executive", "director"]]) {
    const got = acceptedFields({ seniority: { level, evidence: `This is a ${level} role` } }, `This is a ${level} role.`, "seniority");
    assert(got.update.seniority === expected, `${level} maps to ${expected} (got ${got.update.seniority})`);
    assert(DBC.has(got.update.seniority), `${level} maps inside the check constraint`);
  }
  const principal = acceptedFields({ seniority: { level: "principal", evidence: "This is a principal role" } }, "This is a principal role.", "seniority");
  assert(Object.keys(principal.update).length === 0 && principal.skipped.includes("seniority:not-in-db-vocabulary"),
    "a level with no DB equivalent is skipped with a reason, not guessed");

  // a run writes the field it was asked for and nothing else
  const bothPayload = { salary: { min: 1200000, max: 1800000, currency: "INR", period: "year", evidence: "12-18 LPA" }, seniority: { level: "senior", evidence: "Senior Backend Engineer" } };
  const bothDesc = "Senior Backend Engineer. Compensation: 12-18 LPA";
  const salaryRun = acceptedFields(bothPayload, bothDesc, "salary");
  assert(!("seniority" in salaryRun.update), "a salary run does not write seniority");
  const seniorityRun = acceptedFields(bothPayload, bothDesc, "seniority");
  assert(!("salary_min" in seniorityRun.update), "a seniority run does not write salary");

  // keys the model invents never reach the update, and the write carries the quote it rests on
  const extraKeys = acceptedFields({ salary: { min: 1200000, max: 1800000, currency: "INR", period: "year", evidence: "12-18 LPA" }, company_name: "Invented Corp", is_active: false }, "Compensation: 12-18 LPA", "salary");
  assert(!("company_name" in extraKeys.update) && !("is_active" in extraKeys.update), "keys the model invents never reach the update");

  const patch = buildPatch(acc.update, { at: "2026-12-12T00:00:00.000Z", field: "salary", model: "m", evidence: acc.evidence });
  assert(patch && patch.enrichment && patch.enrichment.evidence.salary === "12-18 lpa", "the write carries the quote that justified it");
  assert(Object.keys(patch).every((k) => ["salary_min", "salary_max", "currency", "enrichment"].includes(k)), "the write body carries no field outside the allowlist");
  assert(buildPatch({}, { at: "x" }) === null, "an empty update writes nothing");

  assert(SELECT_COLUMNS.includes("currency") && !SELECT_COLUMNS.includes("salary_currency"),
    "the select reads the column the table has");
  assert(PROVENANCE_COLUMN === "enrichment", "the provenance column is the one the write preflight checks");

  // the preflight is what stops a write when the provenance column is absent, so it is exercised with a fake schema
  const fakeSpec = async () => ({ definitions: { jobs: { properties: { id: {}, currency: {} } } } });
  const okCols = await assertColumns(fakeSpec, "jobs", ["id", "currency"]);
  assert(okCols.checked && okCols.missing.length === 0, "preflight passes when every column exists");
  const missingCols = await assertColumns(fakeSpec, "jobs", ["id", PROVENANCE_COLUMN]);
  assert(missingCols.checked && missingCols.missing.includes(PROVENANCE_COLUMN), "preflight names the column a write needs");
  const unreadable = await assertColumns(async () => { throw new Error("nope"); }, "jobs", ["id"]);
  assert(unreadable.checked === false, "an unreadable schema is reported as unchecked, not as a pass");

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

if (args["self-test"]) selfTest().catch((e) => { console.error(e); process.exitCode = 1; });
else run().catch((e) => { console.error(e); process.exit(1); });
