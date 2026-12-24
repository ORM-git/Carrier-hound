#!/usr/bin/env node
/**
 * scripts/job-function-pill-map.mjs
 *
 * Fills public.job_function_pill_map: one row per title that resolves to a Jobright pill.
 * Nothing in public.jobs is read or written, and public.job_function_title_map is never updated.
 *
 * Why this exists
 * ---------------
 * The job-function classifier tests pills only AFTER the section rules (OVER/EXTRA/FAMILY). Any title
 * caught by a section rule therefore never reaches the pill layer, even when Jobright lists a pill for
 * that section. Measured on 20 Dec 2026: 215,924 of 434,091 titles in the title map are section-rule
 * matches, and the pill layer had fired on only 18,045 of them. Pills were never missing; they were
 * consulted too late.
 *
 * What this pass does instead: it takes the section a title was already assigned and tests that
 * section's own pills against the title. It also carries a small list of explicit rules (EXTRA_RULES)
 * for sections whose Jobright pill wording never matches real titles (for example "K-12 Teaching"
 * against "High School Biology Teacher").
 *
 * Measured effect, before the pass ran on production:
 *   - the 21 sections whose titles had no pill at all: 11,679 of 36,357 titles (32.1%) and
 *     20,396 of 65,059 active jobs (31.4%) resolve to a pill, up from zero;
 *   - across all sections, 26.0% of non-pill titles resolve (1,301 of a 5,000-title random sample).
 *
 * The pill is resolved at query time. A job with no row here has no pill and the filter sheet falls
 * back to its section. That is deliberate: a pill invented for a role Jobright has no pill for would
 * be a filter value that matches nothing real.
 *
 * Ambiguous pills: five pill texts exist under two different categories (Network Engineer, Paralegal,
 * Project/Program Manager, Risk Analyst, Sales Engineer). A reader must resolve the pill against the
 * JOB's own job_function_category, never against this table's category, because the two can differ.
 *
 * Usage:
 *   node scripts/job-function-pill-map.mjs                       # dry run against the database, counts only
 *   node scripts/job-function-pill-map.mjs --apply               # write the table
 *   node scripts/job-function-pill-map.mjs --input rows.json     # offline: array of {title_key,category,section,jobs}
 *   node scripts/job-function-pill-map.mjs --emit /tmp/pills.jsonl --apply
 *   node scripts/job-function-pill-map.mjs --title-filter director --apply   # one slice, minutes -> seconds
 *
 * Chunking (24 Dec 2026): the whole-table read is ~434k titles in pages of `--page-size`, which is hundreds of round
 * trips and runs for minutes - past any two-minute cap a runner puts on it. `--title-filter` and `--section` push the
 * slice into the query, so a run is one slice of the table and finishes well inside a minute. Slices are independent
 * and idempotent (the write is an upsert on title_key), so a stalled run costs only its own slice.
 *
 * Requires NEXT_PUBLIC_SUPABASE_URL (or SUPABASE_URL) and SUPABASE_SERVICE_ROLE_KEY (or SUPABASE_SERVICE_KEY).
 * The write is an upsert on title_key, so a re-run is idempotent and an interrupted run resumes by re-running.
 */
import fs from "node:fs";
import { pathToFileURL } from "node:url";

const TAXONOMY_PATH = new URL("../data/jobright-job-function-taxonomy.json", import.meta.url);

// ---------------------------------------------------------------------------
// Title normaliser - a faithful port of the Python classifier's normalize(),
// so this pass sees the same tokens the section assignment was made from.
// ---------------------------------------------------------------------------
const GENERIC = new Set(["business","strategy","marketing","management","engineering","sales","support","services","development","analyst","engineer","manager","specialist","consultant","design","data","product","operations","technology","technical","lead","associate","assistant","officer"]);

const NOISE = new Set(["remote","hybrid","onsite","on","site","full","part","time","contract","contractor","temporary","temp","seasonal","internship","intern","trainee","apprentice","entry","level","junior","jr","senior","sr","lead","principal","staff","chief","head","of","i","ii","iii","iv","v","vi","1","2","3","4","5","opening","openings","urgent","immediate","start","now","hiring","apply","w2","new","multiple","positions","position","role","job","vacancy","wanted","needed","available","day","night","shift","weekend","weekdays"]);
for (const keep of ["full","part","on","site","time"]) NOISE.delete(keep);

const EXPAND = {eng:"engineer",engs:"engineers",dev:"developer",devs:"developers",mgr:"manager",mgmt:"management",asst:"assistant",rep:"representative",reps:"representatives",coord:"coordinator",spec:"specialist",tech:"technician",admin:"administrative",sr:"senior",jr:"junior",acct:"accountant",exec:"executive",rn:"registered nurse",lpn:"licensed practical nurse",cna:"certified nursing assistant",np:"nurse practitioner",pa:"physician assistant",pt:"physical therapist",ot:"occupational therapist",slp:"speech language pathologist",rbt:"registered behavior technician",bcba:"board certified behavior analyst",msw:"social worker",lcsw:"social worker",lmsw:"social worker",sdr:"sales development representative",bdr:"business development representative",csr:"customer service representative",csm:"customer success manager",sdet:"software development engineer in test",qa:"quality assurance",sre:"site reliability engineer",soc:"security operations center",hris:"human resources information system",ehr:"electronic health records",emr:"electronic medical records",cdl:"commercial drivers license",hvac:"heating ventilation air conditioning",cnc:"computer numerical control",erp:"enterprise resource planning",hse:"health safety environment",ehs:"environment health safety",ap:"accounts payable",ar:"accounts receivable",swe:"software engineer",sde:"software development engineer"};

const KEEP_PAREN = new Set(["rbt","bcba","rn","lpn","lvn","cna","np","aprn","crna","pa","dds","dmd","dvm","pharmd","rph","pt","ot","slp","msw","lcsw","lmsw","cpa","cfa","emt","cdl","hvac","cnc","qa","seo","hr","it","erp","sap","ml","ai","ios","ux","ui","sre","sdet","pr"]);

const PRE_REPL = [["c++"," cpp "],["c#"," csharp "],[".net"," dotnet "],["ui/ux"," ui ux "],["m&a"," m and a "],["r&d"," r and d "],["m/f/d"," "],["m/w/d"," "],["w/m/d"," "],["h/f"," "],["f/h"," "],["h/m"," "],["m/w"," "],["front-end"," front end "],["back-end"," back end "],["full-stack"," full stack "],["e-commerce"," ecommerce "],["co-op"," coop "],["top secret"," "],["full time"," "],["full-time"," "],["part time"," "],["part-time"," "],["on site"," "],["on-site"," "],["full or part time"," "]];

export function normalizeTitle(title) {
  let t = String(title ?? "").toLowerCase();
  for (const [a, b] of PRE_REPL) t = t.split(a).join(b);
  const keep = [];
  for (const m of t.matchAll(/\(([^)]*)\)/g)) {
    for (const tok of (m[1].match(/[a-z0-9+#.]+/g) || [])) if (KEEP_PAREN.has(tok)) keep.push(tok);
  }
  t = t.replace(/\([^)]*\)/g, " ");
  t = t.replace(/\$[\d,.]+\s*[km]?/g, " ");
  t = t.replace(/\b\d{4,}\b/g, " ");
  t = t.replace(/#\d+/g, " ");
  t = t.replace(/[^a-z0-9 ]+/g, " ");
  const toks = t.split(/\s+/).filter(Boolean);
  const out = [];
  for (const tok of [...toks, ...keep]) {
    if (NOISE.has(tok)) continue;
    const expanded = EXPAND[tok] ?? tok;
    for (const x of String(expanded).split(/\s+/)) if (x) out.push(x);
  }
  if (!out.length) for (const x of toks) if (x !== "of") out.push(x);
  return { norm: out.join(" "), toks: new Set(out) };
}

/** Short tokens that are real role words on their own, so a variant made of one of them still counts. */
const SHORT_ROLE_TOKENS = new Set(["vp", "qa", "ux", "ui", "ml", "ai", "hr", "it", "pr", "ar", "ap", "er", "sre", "sde"]);

export function pillVariants(pill) {
  // "C/C++" is one skill, not two alternatives: folding it first keeps the split below from producing a bare "c".
  const source = String(pill).replace(/c\/c\+\+/gi, "cpp");
  const parts = source.split(/[/,]/).map((s) => s.trim()).filter(Boolean);
  if (!parts.length) return [];
  const head = parts[parts.length - 1].toLowerCase().split(/\s+/).pop();
  const out = [];
  for (const p of parts) {
    let toks = [];
    for (const x of p.toLowerCase().split(/\s+/)) {
      if (NOISE.has(x)) continue;
      const expanded = EXPAND[x] ?? x;
      for (const y of String(expanded).split(/\s+/)) if (y) toks.push(y);
    }
    if (!toks.length) toks = p.toLowerCase().split(/\s+/).filter((x) => x && x !== "of");
    if (!toks.length) continue;
    // The head token is appended everywhere EXCEPT across a slash, and that distinction is the whole of this fix
    // (24 Dec 2026). A comma names a qualifier of the same role - "Product Manager, B2B/SaaS" is a Product Manager -
    // so the head still belongs to every part and self-resolution stays intact. A slash names ALTERNATIVES -
    // "Engineering Director/VP" is director OR vp - and appending the head across it made the first variant require
    // "engineering" + "director" + "vp" together, so a title saying "Director of Engineering" matched nothing while a
    // bare "vp" matched anything. Each side of a slash now stands on its own.
    // A slash means alternatives only when the name has no comma. "Product Manager, B2B/SaaS" is a Product Manager
    // with a qualifier that happens to contain a slash, and reading its qualifier as a role of its own is what made
    // the generic pill win the tie and swallow the specific one.
    const hasSlash = String(pill).includes("/") && !String(pill).includes(",");
    if (!hasSlash && !toks.includes(head) && !NOISE.has(head)) toks = [...toks, head];
    if (toks.length === 1 && GENERIC.has(toks[0])) continue;
    // A one-token variant of two characters is a fragment ("c"), not a role; a real short role word still counts.
    if (toks.length === 1 && toks[0].length < 3 && !SHORT_ROLE_TOKENS.has(toks[0])) continue;
    out.push(toks);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Explicit rules for sections whose Jobright pill wording never matches a real
// title. Scoped to one section each, so a rule can never move a title out of
// the section it was assigned.
// ---------------------------------------------------------------------------
const EDU = "Education and Training", PUB = "Public Sector and Government", DES = "Creative & Design", LEG = "Legal Services";
export const EXTRA_RULES = [
  [EDU, "Academic Teaching", /\b(professor|lecturer|postdoc|faculty|adjunct|academic staff)\b/, "Higher Education Teaching"],
  [EDU, "Academic Teaching", /\b(teacher|teaching|k 12|elementary|high school|middle school|kindergarten|educator|preschool)\b/, "K-12 Teaching"],
  [EDU, "Corporate Training and Development", /\b(trainer|training|learning and development|instructional designer|curriculum)\b/, "Corporate Training and Development"],
  [EDU, "Educational Administration", /\b(dean)\b/, "Academic Dean"],
  [EDU, "Educational Administration", /\b(principal|superintendent|registrar|academic advisor|school administrator|head of school)\b/, "Educational Administration"],
  [PUB, "Public Administration", /\b(government relations|public affairs|lobbyist|legislative|policy manager)\b/, "Government Relations Manager"],
  [DES, "Industrial Design", /\b(industrial design)\b/, "Industrial Designer"],
  [DES, "Environmental Design", /\b(interior design)\b/, "Interior Designer"],
  [DES, "Environmental Design", /\b(landscape architect|landscape design)\b/, "Landscape Designer"],
  [LEG, "Legal Practice", /\b(litigation)\b/, "Litigation Lawyer"],
  [LEG, "Legal Practice", /\b(patent|intellectual property)\b/, "Intellectual Property Lawyer"],
  [LEG, "Legal Practice", /\bimmigration\b/, "Immigration Lawyer"],
  [LEG, "Legal Practice", /\bcriminal\b/, "Criminal Lawyer"],
  [LEG, "Legal Practice", /\bfamily law\b/, "Family Lawyer"],
];

const key = (cat, sec) => `${cat}\u0000${sec}`;

/** Every token the pill's own name is made of, deduped - what "the title names the whole pill" is measured against. */
export function pillNameTokens(pill) {
  const set = new Set();
  for (const toks of pillVariants(pill)) for (const t of toks) set.add(t);
  return [...set];
}

export function buildSectionIndex(taxonomy) {
  const index = new Map();
  for (const [cat, sections] of Object.entries(taxonomy)) {
    for (const [sec, pills] of Object.entries(sections)) {
      const list = [];
      for (const pill of pills) for (const toks of pillVariants(pill)) list.push({ tokens: toks, pill });
      list.sort((a, b) => b.tokens.length - a.tokens.length);
      index.set(key(cat, sec), list);
    }
  }
  return index;
}

export function resolvePill(title, category, section, index) {
  const { norm, toks } = normalizeTitle(title);
  if (!norm) return null;
  const spaced = ` ${norm} `;
  for (const [cat, sec, rx, pill] of EXTRA_RULES) {
    if (cat === category && sec === section && rx.test(spaced)) return pill;
  }
  // Specificity, not list order (24 Dec 2026). Once a slash-named pill is allowed to match on either side, a generic
  // "Machine Learning/AI Researcher" and a specific "Machine Learning, Deep Learning" both match a Machine Learning
  // title with the same number of tokens, and whichever sits first in the list wins - which swallowed the specific
  // pills. So every candidate is scored: how much of the PILL's own name the title actually contains, then how many
  // tokens matched, then the longer name. A title that names the whole pill beats one that names half of it.
  let best = null;
  for (const { tokens, pill } of index.get(key(category, section)) || []) {
    if (!tokens.every((t) => toks.has(t))) continue;
    const nameTokens = pillNameTokens(pill);
    const covered = nameTokens.filter((t) => toks.has(t)).length;
    const score = [nameTokens.length ? covered / nameTokens.length : 0, tokens.length, pill.length];
    if (
      !best ||
      score[0] > best.score[0] ||
      (score[0] === best.score[0] && (score[1] > best.score[1] || (score[1] === best.score[1] && score[2] > best.score[2])))
    ) {
      best = { pill, score };
    }
  }
  if (best) return best.pill;
  return null;
}

// ---------------------------------------------------------------------------
// I/O
// ---------------------------------------------------------------------------
function parseArgs(argv) {
  const out = { apply: false, input: null, emit: null, pageSize: 1000, batch: 1000 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--apply") out.apply = true;
    else if (a === "--input") out.input = argv[++i];
    else if (a === "--emit") out.emit = argv[++i];
    else if (a === "--title-filter") out.titleFilter = argv[++i];
    else if (a === "--section") out.section = argv[++i];
    else if (a === "--page-size") out.pageSize = Number(argv[++i]);
    else if (a === "--batch") out.batch = Number(argv[++i]);
  }
  return out;
}

function restConfig() {
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const keyValue = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
  if (!url || !keyValue) throw new Error("SUPABASE_URL/NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required unless --input is used");
  return { url: url.replace(/\/$/, ""), key: keyValue };
}

/**
 * The slice a run is responsible for, as PostgREST query parameters.
 *
 * A filter is applied by the DATABASE, not after the read: the point of chunking is to stop paying for the rows a run
 * does not need. `title_filter` is a case-insensitive substring on the normalised title, which is what a "director"
 * slice means; `section` is an exact match on the section the title was classified into.
 */
function sliceQuery(args) {
  const params = [];
  if (args.titleFilter) params.push(`title_key=ilike.${encodeURIComponent(`*${args.titleFilter}*`)}`);
  if (args.section) params.push(`section=eq.${encodeURIComponent(args.section)}`);
  return params.length ? `&${params.join("&")}` : "";
}

async function fetchMapRows(cfg, pageSize, args = {}) {
  const rows = [];
  const slice = sliceQuery(args);
  for (let offset = 0; ; offset += pageSize) {
    const res = await fetch(`${cfg.url}/rest/v1/job_function_title_map?select=title_key,category,section&order=title_key&limit=${pageSize}&offset=${offset}${slice}`, {
      headers: { apikey: cfg.key, Authorization: `Bearer ${cfg.key}` },
    });
    if (!res.ok) throw new Error(`read failed at offset ${offset}: ${res.status} ${await res.text()}`);
    const page = await res.json();
    rows.push(...page);
    // Progress on the read, because a slice that is silently slow is indistinguishable from a hung one.
    if (rows.length % (pageSize * 10) === 0 || page.length < pageSize) {
      process.stdout.write(`  read ${rows.length} titles\r`);
    }
    if (page.length < pageSize) break;
  }
  if (rows.length) process.stdout.write("\n");
  return rows;
}

async function upsertPills(cfg, rows, batch) {
  for (let i = 0; i < rows.length; i += batch) {
    const chunk = rows.slice(i, i + batch);
    const res = await fetch(`${cfg.url}/rest/v1/job_function_pill_map?on_conflict=title_key`, {
      method: "POST",
      headers: {
        apikey: cfg.key,
        Authorization: `Bearer ${cfg.key}`,
        "Content-Type": "application/json",
        Prefer: "resolution=merge-duplicates,return=minimal",
      },
      body: JSON.stringify(chunk),
    });
    if (!res.ok) throw new Error(`write failed at row ${i}: ${res.status} ${await res.text()}`);
    process.stdout.write(`  wrote ${Math.min(i + batch, rows.length)}/${rows.length}\r`);
  }
  process.stdout.write("\n");
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const taxonomy = JSON.parse(fs.readFileSync(TAXONOMY_PATH, "utf8")).taxonomy;
  const index = buildSectionIndex(taxonomy);

  const rows = args.input
    ? JSON.parse(fs.readFileSync(args.input, "utf8"))
    : await fetchMapRows(restConfig(), args.pageSize, args);

  const per = new Map();
  const out = [];
  for (const r of rows) {
    const cat = r.category ?? null, sec = r.section ?? null;
    const jobs = Number(r.jobs ?? 0);
    const pill = cat && sec ? resolvePill(r.title_key, cat, sec, index) : null;
    const k = key(cat, sec);
    const a = per.get(k) || { cat, sec, titles: 0, titlesPill: 0, jobs: 0, jobsPill: 0 };
    a.titles += 1; a.jobs += jobs;
    if (pill) {
      a.titlesPill += 1; a.jobsPill += jobs;
      out.push({ title_key: r.title_key, category: cat, section: sec, pill });
    }
    per.set(k, a);
  }

  const totals = { titles: 0, titlesPill: 0, jobs: 0, jobsPill: 0 };
  const lines = [...per.values()].sort((a, b) => b.jobsPill - a.jobsPill);
  console.log("section".padEnd(64) + " titles w/pill   jobs jobspill");
  for (const a of lines) {
    totals.titles += a.titles; totals.titlesPill += a.titlesPill; totals.jobs += a.jobs; totals.jobsPill += a.jobsPill;
    console.log(`${`${a.cat} > ${a.sec}`.slice(0, 64).padEnd(64)} ${String(a.titles).padStart(6)} ${String(a.titlesPill).padStart(6)} ${String(a.jobs).padStart(6)} ${String(a.jobsPill).padStart(8)}`);
  }
  console.log(`${"TOTAL".padEnd(64)} ${String(totals.titles).padStart(6)} ${String(totals.titlesPill).padStart(6)} ${String(totals.jobs).padStart(6)} ${String(totals.jobsPill).padStart(8)}`);
  console.log(`\ntitles resolving to a pill: ${out.length} of ${rows.length}`);

  if (args.emit) {
    fs.writeFileSync(args.emit, out.map((r) => JSON.stringify(r)).join("\n") + "\n");
    console.log(`wrote ${out.length} rows to ${args.emit}`);
  }
  if (args.apply) {
    if (!out.length) throw new Error("nothing to write");
    console.log(`upserting ${out.length} rows into public.job_function_pill_map`);
    await upsertPills(restConfig(), out, args.batch);
    console.log("done");
  } else if (!args.input) {
    console.log("dry run: nothing written (pass --apply)");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => { console.error(err); process.exit(1); });
}
