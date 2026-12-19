#!/usr/bin/env node
/**
 * Generates the guest demo's pinned sample.
 *
 * Run once tonight, and again whenever the sample should move. Needs the service-role key in the environment, which is
 * why it is a script rather than something a page can trigger:
 *
 *   SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... node scripts/generate-demo-sample.mjs
 *
 * It reads the newest active rows, keeps one per company, covers the categories the chooser offers and writes them to
 * src/lib/demo/demoSample.generated.json as rows. The app builds each card from those rows at read time through its own
 * builder (src/lib/demo/demoCard.ts) - a node script cannot import that TypeScript module, and a second card mapper here
 * is the drift the design forbids. The apply link is removed from each row before it is written, so the committed file
 * cannot leak it.
 *
 * This is the only place the corpus is read for the demo. The guest route reads the committed file and nothing else.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The categories the picker can submit, read from the committed list rather than hard-coded here.
 *
 * This used to be eight names typed into this file, and the demo paid for it: the picker offers seventeen, so a reader
 * who picked finance, product, design, HR, legal, customer support, retail, hospitality, logistics, construction-trades
 * or education got a tour made of other functions' jobs - the demo-side version of the owner's 19 Dec report that he
 * picked Sales and the feed answered with Engineering. One of the old eight, `devops`, is not even a picker value.
 *
 * `src/lib/demo/pickerCategories.json` is asserted equal to JOB_FUNCTION_VALUES by a test, so a taxonomy change fails
 * the suite instead of leaving a category uncovered. Do not parse the TypeScript here: a parser would be a second
 * source of truth for the taxonomy.
 */
const CATEGORIES = JSON.parse(
  readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../src/lib/demo/pickerCategories.json"), "utf8"),
);
if (!Array.isArray(CATEGORIES) || CATEGORIES.length === 0) {
  console.error("generate-demo-sample: pickerCategories.json is empty or unreadable");
  process.exit(1);
}

/**
 * How many rows one category's query asks for.
 *
 * The window is PER CATEGORY, not global (main, 19 Dec 2026). It used to be one global `limit=400` over the newest
 * active rows, and the demo paid for it twice: the newest rows are dominated by the highest-volume sources, so a
 * low-volume category got whatever happened to fall inside that window - finance came back with one row - and the
 * coverage line then read like a statement about the corpus when it was a statement about the window. Seventeen
 * queries, one per picker category, is the instrument that measures supply instead of luck.
 */
const PER_CATEGORY_ROWS = 60;

/**
 * The country the sample is drawn from.
 *
 * Owner, 19 Dec 2026, 12:25: "Kardoo india": the feed defaults to India for a reader who picks nothing, and the demo
 * runs through the same client-side country filter. So a sample drawn from the whole corpus would leave the guest demo
 * empty - India is 4.9% of 7,46,382 active jobs, so roughly one row in twenty, and the demo shows three cards.
 *
 * India-only rather than India-first: a card from anywhere else would be filtered out before it reached the reader, so
 * topping a thin category up with one would only hide the gap. A category that cannot fill three from India is reported
 * as short, and that list is the owner's to decide on.
 */
const SAMPLE_COUNTRY_CODE = "IN";

/** Cards the demo can show per category: the guest's three, so every picker category can fill a whole demo. */
const PER_CATEGORY = 3;

const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
if (!url || !key) {
  console.error("generate-demo-sample: SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required");
  process.exit(1);
}

// Exactly the columns toDemoCard reads, so the stored row can rebuild the card field for field. apply_url is fetched
// only so it can be deleted before the row is written; nothing else here is optional padding.
const COLUMNS =
  `select=id,title,company,company_id,location,category,posted_at,first_seen_at,salary_min,salary_max,` +
  `salary_text,salary_period,currency,apply_url,logo_url,remote,is_remote,remote_scope,remote_eligibility,job_type,` +
  `country_code,country,role_category,top_keywords,companies(logo_url,domain)`;

/**
 * One category's rows: active, with a company and a location, in a fixed id order, one row per company.
 *
 * Ordering, three constraints and one choice (owner, 19 Dec 2026: "Newest nhi chyiye"):
 * - not recency: `posted_at.desc` let the highest-volume sources own the sample, which is why a low-volume category
 *   came back nearly empty and why the owner rejected the ordering outright;
 * - deterministic: the same corpus on the same day must produce the same file, so a regeneration that changes nothing
 *   shows a zero diff - no random, no seed to keep;
 * - representative rather than arbitrary: ids are UUID v4, uniform over the corpus and unrelated to posting time,
 *   source or employer, so `order=id.asc` takes a stable, evenly-spread slice instead of the newest or the
 *   alphabetically first. Alphabetical by company was the alternative and it clusters the demo on a handful of
 *   letters forever; this has no such bias and is the same one line of code.
 *
 * The one-per-company rule is per category (main, 19 Dec 2026): seventeen categories each need three distinct
 * companies, so a company that dominates one category cannot take another's share, and the same employer may appear
 * once in two different categories, which is what the demo needs to fill both.
 */
async function rowsForCategory(category) {
  const query =
    `/rest/v1/jobs?${COLUMNS}&status=eq.active&is_active=eq.true&company=not.is.null&location=not.is.null` +
    `&country_code=eq.${SAMPLE_COUNTRY_CODE}&category=eq.${encodeURIComponent(category)}` +
    `&order=id.asc&limit=${PER_CATEGORY_ROWS}`;
  const res = await fetch(url + query, { headers: { apikey: key, Authorization: `Bearer ${key}` } });
  if (!res.ok) {
    console.error(`generate-demo-sample: ${category} query failed ${res.status} ${await res.text().catch(() => "")}`);
    process.exit(1);
  }
  const rows = await res.json();
  if (!Array.isArray(rows)) return { returned: 0, companies: 0, kept: [] };
  const seenCompanies = new Set();
  const kept = [];
  for (const row of rows) {
    const company = String(row.company || "").trim();
    if (!company) continue;
    const key2 = company.toLowerCase();
    if (seenCompanies.has(key2)) continue;
    seenCompanies.add(key2);
    if (kept.length < PER_CATEGORY) kept.push(row);
  }
  return { returned: rows.length, companies: seenCompanies.size, kept };
}

const picked = [];
const coverage = [];
for (const category of CATEGORIES) {
  const { returned, companies, kept } = await rowsForCategory(category);
  picked.push(...kept);
  coverage.push({ category, returned, companies, kept: kept.length });
}

// The stored thing is the row, not a card: the app builds the card at read time through its own builder
// (src/lib/demo/demoCard.ts), which a plain node script cannot import. One builder, so the guest card is the signed-in
// card field for field. apply_url is deleted here, before the write - the committed file cannot leak a link it never
// held.
const target = resolve(dirname(fileURLToPath(import.meta.url)), "../src/lib/demo/demoSample.generated.json");
const entries = picked.map((row) => {
  const stored = { ...row };
  delete stored.apply_url;
  return { id: row.id, category: row.category ?? "", postedAt: row.posted_at ?? null, row: stored };
});

const out = {
  version: 1,
  generatedAt: new Date().toISOString(),
  rows: entries,
};

// Per-category supply, printed rather than assumed: how many rows that category's own query returned, how many
// distinct companies those rows held, and how many the sample kept. A category short of three here is a real supply
// answer - it is that category's own query, not a shared window - and it is the list that goes to the owner rather
// than being filled with another function's jobs.
const previous = (() => {
  try {
    return JSON.parse(readFileSync(target, "utf8")).rows?.length ?? 0;
  } catch {
    return 0;
  }
})();
const short = coverage.filter((c) => c.kept < PER_CATEGORY);
console.log(`generate-demo-sample: rows ${previous} -> ${entries.length} (${CATEGORIES.length} picker categories, up to ${PER_CATEGORY} each)`);
console.log(
  `generate-demo-sample: coverage <kept>/<distinct companies>/<rows returned>, each from that category's own query ` +
    `(${PER_CATEGORY_ROWS} active ${SAMPLE_COUNTRY_CODE} rows with a company and a location, in id order - not newest first)`,
);
console.log(
  "generate-demo-sample: coverage " +
    coverage.map((c) => `${c.category}=${c.kept}/${c.companies}/${c.returned}`).join(" "),
);
if (short.length) {
  console.log("generate-demo-sample: short of three -> " + short.map((c) => `${c.category} (${c.kept})`).join(", "));
} else {
  console.log("generate-demo-sample: every picker category fills three");
}
writeFileSync(target, JSON.stringify(out, null, 2) + "\n");
console.log(`generate-demo-sample: wrote ${entries.length} rows to ${target}`);
