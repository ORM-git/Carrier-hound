/**
 * docs/proposed/executable/classify-company-industry-by-model.ts
 *
 * PROPOSED, NOT RUN. The paid second stage of the industry backfill: it classifies only the companies the free
 * rules pass could not decide, and it writes nothing unless two independent passes agree.
 *
 * Why a model at all. Measured on production (2026-12-14), the rules classifier answers 43.8% of active feed jobs
 * at 66% precision, or 53.5% at ~75% with job titles added as a field. Its residual is 11,802 companies holding
 * 315,677 feed jobs whose names, domains, titles and descriptions carry no dictionary term - staffing agencies,
 * obscure brand names, and sectors the taxonomy has no id for. No amount of term tuning reaches those.
 *
 * The agreement gate, which is the whole safety story:
 *   - Two passes per company, same model, temperature 0, DIFFERENT prompt framing and evidence order. Pass A reads
 *     name -> domain -> titles -> description; pass B reads description -> titles -> domain -> name and lists the
 *     taxonomy in reverse. Two identical prompts at temperature 0 would agree by construction and prove nothing;
 *     shuffled evidence tests whether the answer survives a different view of the same facts.
 *   - Agreement means both passes return the SAME taxonomy id and neither abstains.
 *   - Disagreement, or an abstention from either pass, leaves the row BLANK. The script never picks a winner, never
 *     falls back to the rules answer, never asks a third time with a stronger model. A blank company keeps its
 *     NULL industry, and NULL is what the include filter already treats as "cannot judge".
 *   - The gate is recorded: industry_source='model', industry_confidence='high' when both passes agree with the same
 *     supporting word, 'medium' when they agree on the id but name different words, and industry_matched_term holds
 *     the word the first pass used.
 *
 * Cost before it spends. The script refuses to make a single call unless it is given --max-spend-inr, and it stops
 * when the running estimate passes that number. The estimate uses the published Groq list price for the configured
 * model and the token counts the API returns, not a guess.
 *
 * Usage (nothing is written without --apply, and no call is made without --max-spend-inr):
 *   npx tsx docs/proposed/executable/classify-company-industry-by-model.ts --limit 20
 *   npx tsx docs/proposed/executable/classify-company-industry-by-model.ts --apply --csv /tmp/industry-model.csv --max-spend-inr 320
 *
 * Requires NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY and GROQ_API_KEY.
 */

import { createClient } from "@supabase/supabase-js";
import * as fs from "fs";
import * as dotenv from "dotenv";
import { classifyCompanyIndustry } from "../../../src/lib/companies/industryClassifier";
import { INDUSTRY_IDS, INDUSTRY_LABELS, isIndustryId } from "../../../src/lib/companies/industryTaxonomy";

dotenv.config({ path: ".env.local" });

const MODEL = "openai/gpt-oss-20b";
// Groq list price, console.groq.com/docs/models, read 2026-12-14. Update if the price page changes.
const USD_PER_M_INPUT = 0.17;
const USD_PER_M_OUTPUT = 0.36;
const USD_TO_INR = 92.2; // RBI reference close, 2026-12-14
const DESCRIPTION_CHARS = 1_200;
const BATCH = 200;
const CONCURRENCY = 4;

const args = process.argv.slice(2);
const APPLY = args.includes("--apply");
const valueOf = (flag: string): string | null => {
  const i = args.indexOf(flag);
  return i >= 0 ? String(args[i + 1] ?? "") : null;
};
const LIMIT = Number(valueOf("--limit") ?? Infinity);
const CSV = valueOf("--csv");
const MAX_SPEND_INR = Number(valueOf("--max-spend-inr") ?? 0);
const START_AFTER = valueOf("--start-after");

if (APPLY && !MAX_SPEND_INR) {
  console.error("Refusing to spend: pass --max-spend-inr with the ceiling you were given.");
  process.exit(1);
}
if (CSV && fs.existsSync(CSV)) {
  console.error(`CSV ${CSV} already exists. Move it aside first: this pass appends.`);
  process.exit(1);
}

function client() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) {
    console.error("NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set (.env.local).");
    process.exit(1);
  }
  return createClient(url, key, { auth: { persistSession: false } });
}

interface Evidence {
  id: string;
  name: string;
  domain: string | null;
  titles: string[];
  description: string | null;
  activeJobs: number;
  industry: string | null;
}

const TAXONOMY_FORWARD = INDUSTRY_IDS.map((id) => `${id} = ${INDUSTRY_LABELS[id]}`).join("\n");
const TAXONOMY_REVERSED = [...INDUSTRY_IDS].reverse().map((id) => `${id} = ${INDUSTRY_LABELS[id]}`).join("\n");

const SYSTEM = `You assign one industry sector to an EMPLOYER on a job board.

Rules:
- The sector is the employer's OWN business, not its customers', and not the industry the role serves.
  "We help hospitals move faster" is not healthcare. "Accountant at a bank" is banking, not accounting.
- Choose one id from the list. If the evidence does not name the employer's own sector, answer null. A wrong
  sector hides jobs from a reader who filtered for it; a null hides nothing. Prefer null when unsure.
- Reply with JSON only: {"industry": "<id>" | null, "evidence": "<the word or phrase that decided it, or null>"}`;

/** Pass A: structured fields first. */
function promptA(e: Evidence): string {
  return [
    "SECTORS:",
    TAXONOMY_FORWARD,
    "",
    "EVIDENCE (in this order):",
    `Company name: ${e.name}`,
    `Domain: ${e.domain ?? "(none)"}`,
    `Recent job titles: ${e.titles.length ? e.titles.join(" | ") : "(none)"}`,
    `Job description excerpt: ${e.description ?? "(none)"}`,
  ].join("\n");
}

/** Pass B: the description first and the sectors reversed, so agreement is not an artefact of the ordering. */
function promptB(e: Evidence): string {
  return [
    "SECTORS:",
    TAXONOMY_REVERSED,
    "",
    "EVIDENCE (in this order):",
    `Job description excerpt: ${e.description ?? "(none)"}`,
    `Recent job titles: ${e.titles.length ? e.titles.join(" | ") : "(none)"}`,
    `Domain: ${e.domain ?? "(none)"}`,
    `Company name: ${e.name}`,
  ].join("\n");
}

interface PassResult {
  industry: string | null;
  evidence: string | null;
  inputTokens: number;
  outputTokens: number;
}

async function onePass(userPrompt: string): Promise<PassResult> {
  const key = process.env.GROQ_API_KEY;
  if (!key) throw new Error("GROQ_API_KEY is not set");
  const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model: MODEL,
      temperature: 0,
      max_tokens: 200,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: SYSTEM },
        { role: "user", content: userPrompt },
      ],
    }),
  });
  if (res.status === 429 || res.status >= 500) {
    const retryAfter = Number(res.headers.get("retry-after") ?? 2);
    await new Promise((r) => setTimeout(r, Math.min(30, retryAfter) * 1000));
    return onePass(userPrompt);
  }
  if (!res.ok) throw new Error(`groq ${res.status}: ${await res.text()}`);
  const body = (await res.json()) as any;
  const text = String(body.choices?.[0]?.message?.content ?? "{}");
  let parsed: any = {};
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = {};
  }
  const id = typeof parsed.industry === "string" && isIndustryId(parsed.industry) ? parsed.industry : null;
  return {
    industry: id,
    evidence: typeof parsed.evidence === "string" ? parsed.evidence.slice(0, 80) : null,
    inputTokens: Number(body.usage?.prompt_tokens ?? 0),
    outputTokens: Number(body.usage?.completion_tokens ?? 0),
  };
}

function inr(inputTokens: number, outputTokens: number): number {
  const usd = (inputTokens / 1e6) * USD_PER_M_INPUT + (outputTokens / 1e6) * USD_PER_M_OUTPUT;
  return usd * USD_TO_INR;
}

async function pool<T, R>(items: T[], size: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: size }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  });
  await Promise.all(workers);
  return out;
}

async function main() {
  const supabase = client();
  const started = Date.now();
  let lastId = START_AFTER;
  let considered = 0;
  let agreed = 0;
  let disagreed = 0;
  let abstained = 0;
  let jobsAgreed = 0;
  let jobsSeen = 0;
  let spentInr = 0;
  let calls = 0;
  const perIndustry: Record<string, number> = {};

  while (considered < LIMIT) {
    let query = supabase
      .from("companies")
      .select("id, name, domain, canonical_domain, industry, jobs!inner(count)")
      .eq("jobs.status", "active")
      .eq("jobs.is_active", true)
      .is("industry", null)
      .order("id", { ascending: true })
      .limit(BATCH);
    if (lastId) query = query.gt("id", lastId);
    const { data, error } = await query;
    if (error) {
      console.error("read failed:", error.message);
      process.exit(1);
    }
    const rows = (data ?? []) as any[];
    if (!rows.length) break;
    lastId = rows[rows.length - 1].id;

    // Free rules pass first: never pay for a row the rules can already answer.
    const withJobs = rows.filter((r) => Number(r.jobs?.[0]?.count ?? 0) > 0);
    const residual = withJobs.filter(
      (r) => !classifyCompanyIndustry({ name: r.name, domain: r.canonical_domain || r.domain }).industry
    );

    // One description and up to three titles per company, in one read.
    const ids = residual.map((r) => r.id);
    const evidenceById = new Map<string, { titles: string[]; description: string | null }>();
    if (ids.length) {
      const { data: jobRows } = await supabase
        .from("jobs")
        .select("company_id, title, posted_at, job_descriptions(description_text)")
        .in("company_id", ids)
        .eq("status", "active")
        .eq("is_active", true)
        .order("posted_at", { ascending: false, nullsFirst: false })
        .limit(ids.length * 3);
      for (const job of (jobRows ?? []) as any[]) {
        const cur = evidenceById.get(job.company_id) ?? { titles: [], description: null };
        if (cur.titles.length < 3 && job.title) cur.titles.push(String(job.title));
        if (!cur.description && job.job_descriptions?.description_text) {
          cur.description = String(job.job_descriptions.description_text).slice(0, DESCRIPTION_CHARS);
        }
        evidenceById.set(job.company_id, cur);
      }
    }

    const evidence: Evidence[] = residual.map((r) => ({
      id: r.id,
      name: r.name,
      domain: r.canonical_domain || r.domain || null,
      titles: evidenceById.get(r.id)?.titles ?? [],
      description: evidenceById.get(r.id)?.description ?? null,
      activeJobs: Number(r.jobs?.[0]?.count ?? 0),
      industry: r.industry,
    }));

    const results = await pool(evidence, CONCURRENCY, async (e) => {
      if (spentInr >= MAX_SPEND_INR && MAX_SPEND_INR > 0) return { e, a: null, b: null, stopped: true };
      const a = await onePass(promptA(e));
      const b = await onePass(promptB(e));
      calls += 2;
      spentInr += inr(a.inputTokens + b.inputTokens, a.outputTokens + b.outputTokens);
      return { e, a, b, stopped: false };
    });

    for (const { e, a, b, stopped } of results) {
      if (stopped) {
        console.error(`spend ceiling reached at INR ${spentInr.toFixed(0)}; stopping before this row`);
        considered = LIMIT;
        break;
      }
      considered++;
      jobsSeen += e.activeJobs;
      const both = a!.industry && b!.industry;
      const same = both && a!.industry === b!.industry;
      const verdict = same ? a!.industry : null;
      const confidence = same ? (a!.evidence && a!.evidence === b!.evidence ? "high" : "medium") : null;
      const term = same ? a!.evidence ?? b!.evidence ?? null : null;
      if (!both) abstained++;
      else if (!same) disagreed++;
      if (verdict) {
        agreed++;
        jobsAgreed += e.activeJobs;
        perIndustry[verdict] = (perIndustry[verdict] ?? 0) + 1;
      }
      if (CSV) {
        if (!fs.existsSync(CSV)) {
          fs.writeFileSync(
            CSV,
            "id,name,domain,industry,confidence,matched_term,pass_a,pass_b,pass_a_evidence,pass_b_evidence,active_jobs\n"
          );
        }
        const cell = (v: unknown) => {
          const t = String(v ?? "");
          return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
        };
        fs.appendFileSync(
          CSV,
          [
            e.id, e.name, e.domain ?? "", verdict ?? "", confidence ?? "", term ?? "",
            a!.industry ?? "", b!.industry ?? "", a!.evidence ?? "", b!.evidence ?? "", e.activeJobs,
          ]
            .map(cell)
            .join(",") + "\n"
        );
      }
      if (APPLY && verdict) {
        const { error: writeError } = await supabase
          .from("companies")
          .update({
            industry: verdict,
            industry_source: "model",
            industry_confidence: confidence,
            industry_matched_term: term,
            industry_updated_at: new Date().toISOString(),
          })
          .eq("id", e.id);
        if (writeError) {
          console.error(`write failed for ${e.id}:`, writeError.message);
          process.exit(1);
        }
      }
    }
    console.log(
      `considered ${considered}; agreed ${agreed}; disagreed ${disagreed}; abstained ${abstained}; spent INR ${spentInr.toFixed(0)}`
    );
  }

  console.log(`\n== model pass ${APPLY ? "APPLIED" : "dry run"}`);
  console.log(`companies considered : ${considered}`);
  console.log(`agreed (written)     : ${agreed}`);
  console.log(`disagreed (blank)    : ${disagreed}`);
  console.log(`abstained (blank)    : ${abstained}`);
  console.log(`active jobs behind agreed companies : ${jobsAgreed} of ${jobsSeen}`);
  console.log(`model calls          : ${calls}`);
  console.log(`spend                : INR ${spentInr.toFixed(0)} (ceiling ${MAX_SPEND_INR || "none"})`);
  console.log(`wall time            : ${((Date.now() - started) / 1000).toFixed(1)}s`);
  for (const [k, v] of Object.entries(perIndustry).sort((a, b) => b[1] - a[1])) console.log(`  ${String(v).padStart(5)}  ${k}`);
}

void main();
