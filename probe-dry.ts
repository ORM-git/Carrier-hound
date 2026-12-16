import { createClient } from "@supabase/supabase-js";
import { deriveScoringInputs, SCORING_INPUTS_VERSION } from "./src/lib/jobs/scoringInputs";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY!;
const supabase = createClient(url, key, { auth: { persistSession: false } });
const LIMIT = Number(process.env.LIMIT || 20000);
const BATCH = 500;

async function main() {
  const buckets = { noDescription: 0, shortDescription: 0, fullDescription: 0, withYears: 0 };
  let scanned = 0;
  let lastId: string | null = null;
  const t0 = Date.now();
  while (scanned < LIMIT) {
    let q = supabase
      .from("jobs")
      .select("id, title, description, skills, category")
      .is("scoring_inputs", null)
      .eq("status", "active")
      .order("id", { ascending: true })
      .limit(Math.min(BATCH, LIMIT - scanned));
    if (lastId) q = q.gt("id", lastId);
    const { data, error } = await q;
    if (error) { console.error("Read failed:", error.message); process.exit(1); }
    const rows = (data || []) as any[];
    if (!rows.length) break;
    scanned += rows.length;
    lastId = rows[rows.length - 1].id;
    for (const row of rows) {
      const text = (row.description || "").trim();
      if (text.length === 0) buckets.noDescription += 1;
      else if (text.length < 60) buckets.shortDescription += 1;
      else buckets.fullDescription += 1;
      const inputs = deriveScoringInputs({ title: row.title ?? "", description: row.description ?? "", skills: row.skills ?? [], category: row.category ?? "" });
      if (inputs.requiredYearsMin !== null) buckets.withYears += 1;
    }
  }
  console.log(JSON.stringify({ version: SCORING_INPUTS_VERSION, rows: scanned, buckets, seconds: ((Date.now()-t0)/1000).toFixed(1) }));
}
main();
