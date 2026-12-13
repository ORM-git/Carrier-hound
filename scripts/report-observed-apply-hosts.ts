/**
 * Regenerate `data/observed-apply-hosts.json`: the hosts the corpus actually uses for apply/source URLs, kept where
 * enough distinct employers use them that the host must be a platform rather than one company's own site.
 *
 *   NEXT_PUBLIC_SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... npx tsx scripts/report-observed-apply-hosts.ts
 *
 * Why this exists: the ATS deny-list in src/lib/companies/atsImageHosts.ts is hand-written, so it can only be as
 * complete as whoever last added a vendor. Comeet reached fifty cards on the live feed without being a source type at
 * all, and Manatal's careers-page.com was used by 400 employers and 27,205 jobs while missing from the list. A list
 * derived from observed URLs cannot contain a host nobody saw, and it picks up the next platform the week it starts
 * appearing instead of the week someone remembers it.
 *
 * Regenerate on a schedule, not once. The snapshot is a measurement of a moment: if a vendor's board host stops
 * appearing in the corpus at all, its assertion in observedHostCoverage.test.ts keeps passing for the wrong reason,
 * and a platform that has just started appearing is not in the file until someone re-runs this.
 */
import fs from "node:fs";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";

const THRESHOLD_COMPANIES = 20;
const OUT = path.resolve(__dirname, "../data/observed-apply-hosts.json");

async function main(): Promise<void> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required");

  const supabase = createClient(url, key, { auth: { persistSession: false } });
  const byHost = new Map<string, { companies: Set<string>; jobs: number }>();
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from("jobs")
      .select("apply_url, source_url, company_id")
      .eq("is_active", true)
      .range(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    if (!data || data.length === 0) break;
    for (const row of data as { apply_url: string | null; source_url: string | null; company_id: string | null }[]) {
      const raw = row.apply_url || row.source_url || "";
      let host: string;
      try {
        host = new URL(raw).hostname.toLowerCase();
      } catch {
        continue;
      }
      if (!host) continue;
      const entry = byHost.get(host) ?? { companies: new Set<string>(), jobs: 0 };
      entry.jobs++;
      if (row.company_id) entry.companies.add(row.company_id);
      byHost.set(host, entry);
    }
    if (data.length < PAGE) break;
  }

  const hosts = [...byHost.entries()]
    .map(([host, v]) => ({ host, companies: v.companies.size, jobs: v.jobs }))
    .filter((h) => h.companies >= THRESHOLD_COMPANIES)
    .sort((a, b) => b.companies - a.companies);

  fs.writeFileSync(
    OUT,
    JSON.stringify(
      {
        measured_at: new Date().toISOString().slice(0, 10),
        query: `active jobs, apply_url or source_url host, grouped, count(distinct company_id) >= ${THRESHOLD_COMPANIES}`,
        why: "A host used by this many distinct employers is a platform, not one employer's own site. Every host here must be denied by src/lib/companies/atsImageHosts.ts, so a platform that starts appearing in apply URLs fails a test instead of reaching a card.",
        threshold_companies: THRESHOLD_COMPANIES,
        hosts,
      },
      null,
      2
    ) + "\n"
  );
  console.log(`wrote ${hosts.length} hosts to ${OUT}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
