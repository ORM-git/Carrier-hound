/**
 * Source-by-country inventory (86-list row 13). READ-ONLY: one paginated SELECT on jobs_public, no writes.
 *
 *   npx tsx scripts/source-country-inventory.ts            # JSON to stdout
 *   npx tsx scripts/source-country-inventory.ts --markdown # docs/country-coverage.md table body
 *
 * Needs NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY already in the caller's environment (this script
 * never sets them). jobs_public is the active-jobs view (is_active OR status='active'), so every row counts as active.
 * Prints aggregate counts only: no titles, companies or ids.
 * "Zero" means a country offered in SUPPORTED_COUNTRIES with no active VISIBLE job (hidden jobspy rows do not
 * cover a country; src/lib/jobs/sourcePolicy.ts). Worldwide ("") is not a country.
 * jobs_public exposes source_type (ats / aggregator / jobspy ...), not the per-board `source` column; the per-board
 * split is query B in docs/proposed/row13_source_country_inventory.READONLY.sql, owner-run.
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { SUPPORTED_COUNTRIES, COUNTRY_CODE_TO_NAME } from "../src/lib/countries";
import { isHiddenSource } from "../src/lib/jobs/sourcePolicy";

export const PAGE_SIZE = 1000;
const NONE = "NULL"; // job row with no source_type / country_code

export interface InventoryRow { source_type: string | null; country_code: string | null }
export interface Inventory {
  totalActive: number;
  bySource: Record<string, number>;
  byCountry: Record<string, number>;
  bySourceCountry: Record<string, Record<string, number>>; // country -> source -> count
  offeredWithZeroJobs: string[];
}

const bump = (m: Record<string, number>, k: string) => { m[k] = (m[k] ?? 0) + 1; };

/** Pure aggregation, unit tested. Country codes are upper-cased; blanks count as NULL. */
export function aggregate(rows: InventoryRow[], offered: string[]): Inventory {
  const bySource: Record<string, number> = {};
  const byCountry: Record<string, number> = {};
  const bySourceCountry: Record<string, Record<string, number>> = {};
  for (const r of rows) {
    const src = r.source_type?.trim() || NONE;
    const cc = r.country_code?.trim().toUpperCase() || NONE;
    bump(bySource, src);
    bump(byCountry, cc);
    bump((bySourceCountry[cc] ??= {}), src);
  }
  const visible = new Set(rows.filter((r) => !isHiddenSource(r)).map((r) => r.country_code?.trim().toUpperCase()));
  const offeredWithZeroJobs = Array.from(new Set(offered.filter(Boolean).map((c) => c.toUpperCase())))
    .filter((c) => !visible.has(c)).sort();
  return { totalActive: rows.length, bySource, byCountry, bySourceCountry, offeredWithZeroJobs };
}

/** Reads every active row's (source_type, country_code), ordered by id so pages never overlap. */
export async function fetchRows(supabase: SupabaseClient<any, any, any>, pageSize = PAGE_SIZE): Promise<InventoryRow[]> {
  const rows: InventoryRow[] = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await supabase.from("jobs_public").select("source_type,country_code")
      .order("id", { ascending: true }).range(from, from + pageSize - 1);
    if (error) throw new Error(`jobs_public read failed: ${error.message ?? "unknown"}`);
    rows.push(...((data ?? []) as InventoryRow[]));
    if (!data || data.length < pageSize) return rows;
  }
}

export async function collectInventory(supabase: SupabaseClient<any, any, any>, pageSize = PAGE_SIZE): Promise<Inventory> {
  return aggregate(await fetchRows(supabase, pageSize), SUPPORTED_COUNTRIES.map((c) => c.code));
}

const sortDesc = (m: Record<string, number>) => Object.entries(m).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));

export function toMarkdown(inv: Inventory, asOf: string): string {
  const name = (c: string) => (c === NONE ? "(no country_code)" : COUNTRY_CODE_TO_NAME[c] ?? c);
  const lines = [
    `Captured ${asOf} from jobs_public. Active jobs: ${inv.totalActive}.`, "",
    "| Code | Country | Active jobs | Sources (jobs) |", "|---|---|---|---|",
    ...sortDesc(inv.byCountry).map(([cc, n]) =>
      `| ${cc} | ${name(cc)} | ${n} | ${sortDesc(inv.bySourceCountry[cc] ?? {}).map(([s, k]) => `${s} (${k})`).join(", ")} |`),
    "", "| Source | Active jobs |", "|---|---|",
    ...sortDesc(inv.bySource).map(([s, n]) => `| ${s} | ${n} |`),
    "", `Offered countries with zero active jobs: ${inv.offeredWithZeroJobs.length ? inv.offeredWithZeroJobs.join(", ") : "none"}.`,
  ];
  return lines.join("\n") + "\n";
}

async function main(): Promise<void> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) { console.error("Supabase configuration missing (values redacted)."); process.exitCode = 1; return; }
  const inv = await collectInventory(createClient(url, key, { auth: { persistSession: false } }));
  console.log(process.argv.includes("--markdown") ? toMarkdown(inv, new Date().toISOString()) : JSON.stringify(inv, null, 2));
}

if (process.argv[1]?.replace(/\\/g, "/").endsWith("scripts/source-country-inventory.ts")) {
  main().catch((e) => { console.error(e instanceof Error ? e.message : "inventory failed"); process.exitCode = 1; });
}
