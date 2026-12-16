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
import { writeFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const SAMPLE_SIZE = 25;
const CATEGORIES = ["engineering", "healthcare", "sales", "marketing", "ai", "devops", "construction", "operations"];

const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
if (!url || !key) {
  console.error("generate-demo-sample: SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required");
  process.exit(1);
}

// Exactly the columns toDemoCard reads, so the stored row can rebuild the card field for field. apply_url is fetched
// only so it can be deleted before the row is written; nothing else here is optional padding.
const query =
  `/rest/v1/jobs?select=id,title,company,company_id,location,category,posted_at,first_seen_at,salary_min,salary_max,` +
  `salary_text,salary_period,currency,apply_url,logo_url,remote,is_remote,remote_scope,remote_eligibility,job_type,` +
  `country_code,country,role_category,top_keywords,` +
  `companies(logo_url,domain)&status=eq.active&is_active=eq.true&company=not.is.null&location=not.is.null` +
  `&order=posted_at.desc.nullslast&limit=400`;

const res = await fetch(url + query, { headers: { apikey: key, Authorization: `Bearer ${key}` } });
if (!res.ok) {
  console.error(`generate-demo-sample: query failed ${res.status} ${await res.text().catch(() => "")}`);
  process.exit(1);
}
const rows = await res.json();

const seen = new Set();
const byCategory = new Map();
for (const row of rows) {
  const company = String(row.company || "").trim();
  if (!company || seen.has(company.toLowerCase())) continue;
  seen.add(company.toLowerCase());
  const category = String(row.category || "").trim();
  const list = byCategory.get(category) || [];
  list.push(row);
  byCategory.set(category, list);
}

const picked = [];
for (const category of CATEGORIES) {
  const list = byCategory.get(category);
  if (list && list.length) picked.push(list.shift());
}
// Top up round-robin, one per category per round, rather than exhausting the first queue. Exhausting it made 19 of the
// 25 engineering, which reads as an engineering feed instead of a product demo. Order within a category is untouched
// (newest first, from the query), and the one-per-company rule was already applied when the buckets were built.
let toppedUp = true;
while (picked.length < SAMPLE_SIZE && toppedUp) {
  toppedUp = false;
  for (const category of CATEGORIES) {
    if (picked.length >= SAMPLE_SIZE) break;
    const list = byCategory.get(category);
    if (list && list.length) {
      picked.push(list.shift());
      toppedUp = true;
    }
  }
}

// The stored thing is the row, not a card: the app builds the card at read time through its own builder
// (src/lib/demo/demoCard.ts), which a plain node script cannot import. One builder, so the guest card is the signed-in
// card field for field. apply_url is deleted here, before the write - the committed file cannot leak a link it never
// held.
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
const target = resolve(dirname(fileURLToPath(import.meta.url)), "../src/lib/demo/demoSample.generated.json");
writeFileSync(target, JSON.stringify(out, null, 2) + "\n");
console.log(`generate-demo-sample: wrote ${entries.length} rows to ${target}`);
