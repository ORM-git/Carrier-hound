/**
 * Row 80 guarded-expiry consumer CLI. NOT scheduled, NOT wired to any workflow. Dry-run unless BOTH
 * `--apply` and GUARDED_EXPIRY_APPLY=1 are present. Usage: tsx scripts/guarded-expiry.ts --source greenhouse --board stripe [--n 5]  (jobs.source_id is derived as <source>:<board>, lowercased)
 * Requires the held SQL 20261201d/f/h to be applied; if the tables are missing every read fails and nothing expires.
 */
import { createClient } from "@supabase/supabase-js";
import { loadFetchWindow, loadCandidates, planExpiry, applyExpiryPlan, boardSourceId, PROPOSED_EXPIRY_N } from "../src/lib/ingestion/guardedExpiryConsumer";

export function parseArgs(argv: string[], env: Record<string, string | undefined>) {
  const get = (k: string) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
  return {
    source: get("--source"), board: get("--board"),
    n: get("--n") ? Number(get("--n")) : PROPOSED_EXPIRY_N,
    apply: argv.includes("--apply") && env.GUARDED_EXPIRY_APPLY === "1",
  };
}

async function main() {
  const a = parseArgs(process.argv.slice(2), process.env);
  if (!a.source || !a.board || !Number.isInteger(a.n) || a.n < 1) { console.error("usage: --source S --board B [--n N] [--apply]"); process.exit(2); }
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) { console.error("missing Supabase env"); process.exit(2); }
  const db: any = createClient(url, key);
  const window = await loadFetchWindow(db, a.source, a.board, a.n);
  const candidates = await loadCandidates(db, a.source, boardSourceId(a.source, a.board));
  const plan = planExpiry(window, candidates ?? [], { n: a.n });
  console.log(JSON.stringify({ vetoes: plan.qualified.vetoes, candidates: candidates?.length ?? null, wouldExpire: plan.toExpire.length, massDropBlocked: plan.massDropBlocked }));
  const res = await applyExpiryPlan(db, plan, { dryRun: !a.apply });
  res.log.slice(0, 50).forEach((l) => console.log(l));
  console.log(JSON.stringify({ ...res, log: undefined }));
}
if (process.argv[1] && /guarded-expiry\.ts$/.test(process.argv[1])) main();
