/**
 * scripts/build-ai-category-fixture.ts
 *
 * Builds the fixture scripts/ai-enrichment-dry-run.ts reads, from the rows that pass actually sees: active jobs the
 * rules left in 'other'. Nothing is written to the database; the output is a JSON file.
 *
 * Why a script and not the SQL in the dry-run's header: the query there is `order by random()`, which PostgREST
 * cannot express, so the sample is taken by a random offset into the id order instead. Same population, same shape
 * ({"title","description","company"}), one extra round trip to learn the row count.
 *
 * Usage:
 *   npx tsx scripts/build-ai-category-fixture.ts --limit 300 --out /tmp/sample.json
 *
 * Requires NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (or SUPABASE_SERVICE_KEY).
 */
import { createClient } from "@supabase/supabase-js";
import * as fs from "fs";
import * as dotenv from "dotenv";

dotenv.config({ path: ".env.local" });

const args = process.argv.slice(2);
const limitArg = args.indexOf("--limit");
const LIMIT = limitArg >= 0 ? Math.max(1, Number(args[limitArg + 1]) || 300) : 300;
const outArg = args.indexOf("--out");
const OUT = outArg >= 0 ? String(args[outArg + 1] || "/tmp/sample.json") : "/tmp/sample.json";

function client() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) {
    console.error("NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set (.env.local).");
    process.exit(1);
  }
  return createClient(url, key, { auth: { persistSession: false } });
}

async function main() {
  const supabase = client();

  const { count, error: countError } = await supabase
    .from("jobs")
    .select("id", { count: "exact", head: true })
    .eq("is_active", true)
    .eq("category", "other");
  if (countError) throw new Error(`Count failed: ${countError.message}`);
  const total = count || 0;
  console.log(`active rows with category=other: ${total}`);

  // A random offset into the id order, so repeated runs read different rows and nobody can tune to one slice.
  const maxOffset = Math.max(0, total - LIMIT);
  const offset = Math.floor(Math.random() * (maxOffset + 1));

  const { data, error } = await supabase
    .from("jobs")
    .select("id, title, description, company")
    .eq("is_active", true)
    .eq("category", "other")
    .order("id", { ascending: true })
    .range(offset, offset + LIMIT - 1);
  if (error) throw new Error(`Read failed: ${error.message}`);

  const rows = (data || []).map((r: any) => ({
    title: r.title || "",
    description: r.description || "",
    company: r.company || "",
  }));
  fs.writeFileSync(OUT, JSON.stringify(rows, null, 0));
  console.log(`wrote ${rows.length} row(s) to ${OUT} (offset ${offset} of ${total})`);
  const withDescription = rows.filter((r) => r.description.length > 0).length;
  console.log(`rows carrying a description: ${withDescription}/${rows.length}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
