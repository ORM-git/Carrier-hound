/**
 * Country coverage matrix (86-list row 13). Offline, read-only, rerunnable. Never edits its inputs.
 *
 *   npx tsx scripts/country-coverage-matrix.ts --out docs/country-coverage-matrix.md
 *   npx tsx scripts/country-coverage-matrix.ts --out docs/country-coverage-matrix.md --live <owner-export.csv>
 *
 * Repo inputs (Agent A / backend wave-1 files, read only):
 *   data/ats-company-registry.json      boards with country_hint (ISO code, "remote" or "global")
 *   scripts/config/companies-scheduled.json   boards the scheduled ingest runs (no country field; joined by id)
 *   data/ats-candidates.json            discovery snapshot: job_count / india_job_count / remote_job_count / verified_at
 *   scripts/scraper/company_seeds.json, scripts/config/companies-phase2.json   no country field (counted as unstated)
 * The repo holds NO live job rows, so live job count, distinct live sources/companies and freshest posting are
 * "pending" unless the owner passes --live: a CSV from the read-only SELECT printed in the output doc
 * (header: country_code,live_jobs,distinct_sources,distinct_companies,freshest_posted_at).
 * Emits only what the sources state; a missing value is "pending" with its reason, a zero is stated as 0.
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { SUPPORTED_COUNTRIES, COUNTRY_CODE_TO_NAME } from "../src/lib/countries";

export interface RegistryBoard { id: string; company?: string; name?: string; ats?: string; country_hint?: string | null; enabled?: boolean }
export interface ScheduledBoard { id: string; enabled?: boolean }
export interface Candidate { company?: string; ats?: string; token?: string; job_count?: number; india_job_count?: number; remote_job_count?: number; verified_at?: string }
export interface LiveRow { country_code: string; live_jobs: number; distinct_sources: number; distinct_companies: number; freshest_posted_at: string | null }
export interface Inputs {
  registry: RegistryBoard[];
  scheduled: ScheduledBoard[];
  candidates: Candidate[];
  unstatedBoards: number; // boards in seed/phase2 files that state no country at all
  live?: LiveRow[];
}

export interface CountryRow {
  code: string; // ISO alpha-2, or "remote" / "global"
  registryBoards: number; // enabled registry boards hinted to this code
  registryCompanies: number; // distinct company names among them
  scheduledBoards: number; // of those, boards present+enabled in companies-scheduled.json
  live: LiveRow | null;
}
export interface Matrix {
  rows: CountryRow[];
  unrecognisedHints: Record<string, number>; // hint values that are neither ISO alpha-2 nor remote/global
  missingHint: number; // enabled registry boards with no country_hint
  scheduledWithoutRegistry: number; // scheduled boards with no registry entry, so no stated country
  unstatedBoards: number;
  discovery: { boards: number; jobCount: number; indiaJobCount: number; remoteJobCount: number; boardsWithIndia: number; verifiedFrom: string | null; verifiedTo: string | null };
  liveProvided: boolean;
}

const NON_ISO = new Set(["remote", "global"]);
/** Normalises a hint to an ISO alpha-2 code, "remote"/"global", or null when absent. "UK" is GB. */
export function normaliseHint(hint: string | null | undefined): string | null {
  const h = (hint ?? "").trim();
  if (!h) return null;
  if (NON_ISO.has(h.toLowerCase())) return h.toLowerCase();
  const up = h.toUpperCase();
  return up === "UK" ? "GB" : up;
}
const isIso = (c: string) => /^[A-Z]{2}$/.test(c);

export function buildMatrix(inp: Inputs): Matrix {
  const scheduled = new Set(inp.scheduled.filter((s) => s.enabled !== false).map((s) => s.id));
  const registryIds = new Set(inp.registry.map((r) => r.id));
  const byCode = new Map<string, { boards: number; companies: Set<string>; scheduled: number }>();
  const unrecognisedHints: Record<string, number> = {};
  let missingHint = 0;
  for (const r of inp.registry) {
    if (r.enabled === false) continue;
    const code = normaliseHint(r.country_hint);
    if (!code) { missingHint++; continue; }
    if (!isIso(code) && !NON_ISO.has(code)) { unrecognisedHints[code] = (unrecognisedHints[code] || 0) + 1; continue; }
    const e = byCode.get(code) ?? { boards: 0, companies: new Set<string>(), scheduled: 0 };
    e.boards++;
    const company = (r.company || r.name || "").trim().toLowerCase();
    if (company) e.companies.add(company);
    if (scheduled.has(r.id)) e.scheduled++;
    byCode.set(code, e);
  }
  const live = new Map((inp.live ?? []).map((l) => [normaliseHint(l.country_code) ?? "", l]));
  for (const code of Array.from(live.keys())) if (code && !byCode.has(code)) byCode.set(code, { boards: 0, companies: new Set(), scheduled: 0 });
  const rows = Array.from(byCode.entries())
    .map(([code, e]) => ({ code, registryBoards: e.boards, registryCompanies: e.companies.size, scheduledBoards: e.scheduled, live: live.get(code) ?? null }))
    .sort((a, b) => (b.live?.live_jobs ?? -1) - (a.live?.live_jobs ?? -1) || b.registryBoards - a.registryBoards || a.code.localeCompare(b.code));

  const dates = inp.candidates.map((c) => c.verified_at).filter((d): d is string => Boolean(d)).sort();
  const sum = (k: keyof Candidate) => inp.candidates.reduce((n, c) => n + (Number(c[k]) || 0), 0);
  return {
    rows,
    unrecognisedHints,
    missingHint,
    scheduledWithoutRegistry: Array.from(scheduled).filter((id) => !registryIds.has(id)).length,
    unstatedBoards: inp.unstatedBoards,
    discovery: {
      boards: inp.candidates.length, jobCount: sum("job_count"), indiaJobCount: sum("india_job_count"), remoteJobCount: sum("remote_job_count"),
      boardsWithIndia: inp.candidates.filter((c) => (Number(c.india_job_count) || 0) > 0).length,
      verifiedFrom: dates[0] ?? null, verifiedTo: dates[dates.length - 1] ?? null,
    },
    liveProvided: Boolean(inp.live),
  };
}

export interface UiChoice { code: string; name: string }
export interface Reconciliation {
  choices: Array<{ code: string; name: string; row: CountryRow | null; inventory: "yes" | "no" | "pending" }>;
  zeroInventoryIso: string[]; // dictionary codes with zero boards (and zero live jobs when live data exists)
  inventoryMissingFromUi: string[]; // ISO codes with boards or live jobs that the UI does not offer
}

/** "yes"/"no" only from live job counts; without --live the answer is "pending" (config alone creates no jobs). */
export function reconcile(m: Matrix, ui: UiChoice[], dictionary: string[]): Reconciliation {
  const byCode = new Map(m.rows.map((r) => [r.code, r]));
  const verdict = (live: number | null): "yes" | "no" | "pending" => (!m.liveProvided ? "pending" : (live ?? 0) > 0 ? "yes" : "no");
  const totalLive = m.rows.reduce((n, r) => n + (r.live?.live_jobs ?? 0), 0);
  const choices = ui.map((c) => {
    if (!c.code) {
      // Worldwide = no country filter: every live job; config side = boards hinted remote or global.
      const rem = byCode.get("remote"), glo = byCode.get("global");
      const row: CountryRow = {
        code: "", registryBoards: (rem?.registryBoards ?? 0) + (glo?.registryBoards ?? 0),
        registryCompanies: (rem?.registryCompanies ?? 0) + (glo?.registryCompanies ?? 0),
        scheduledBoards: (rem?.scheduledBoards ?? 0) + (glo?.scheduledBoards ?? 0), live: null,
      };
      return { code: "", name: c.name, row, inventory: verdict(totalLive) };
    }
    const row = byCode.get(c.code) ?? null;
    return { code: c.code, name: c.name, row, inventory: verdict(row?.live?.live_jobs ?? null) };
  });
  const has = (code: string) => {
    const r = byCode.get(code);
    return Boolean(r && (r.registryBoards > 0 || (r.live?.live_jobs ?? 0) > 0));
  };
  const uiCodes = new Set(ui.map((c) => c.code).filter(Boolean));
  return {
    choices,
    zeroInventoryIso: Array.from(new Set([...Array.from(dictionary), ...Array.from(uiCodes)])).filter((c) => !has(c)).sort(),
    inventoryMissingFromUi: m.rows.map((r) => r.code).filter((c) => isIso(c) && has(c) && !uiCodes.has(c)).sort(),
  };
}

/** Parses the owner's CSV export. Rejects a wrong header instead of guessing columns. */
export function parseLiveCsv(text: string): LiveRow[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  const header = (lines.shift() ?? "").split(",").map((h) => h.trim());
  const want = ["country_code", "live_jobs", "distinct_sources", "distinct_companies", "freshest_posted_at"];
  if (header.join(",") !== want.join(",")) throw new Error(`live CSV header must be: ${want.join(",")}`);
  return lines.map((l) => {
    const [cc, j, s, c, f] = l.split(",").map((x) => x.trim());
    const n = (x: string) => { const v = Number(x); if (!Number.isInteger(v) || v < 0) throw new Error(`bad count "${x}" in: ${l}`); return v; };
    return { country_code: cc || "NULL", live_jobs: n(j), distinct_sources: n(s), distinct_companies: n(c), freshest_posted_at: f || null };
  });
}

export const LIVE_SQL = `-- Read-only. Owner-run only. Export as CSV with exactly this header.
SELECT coalesce(upper(country_code), 'NULL') AS country_code,
       count(*) AS live_jobs,
       count(DISTINCT source) AS distinct_sources,
       count(DISTINCT company_id) AS distinct_companies,
       max(posted_at) AS freshest_posted_at
FROM public.jobs
WHERE status = 'active' AND is_active = true
  AND (source_type IS NULL OR source_type <> 'jobspy')   -- VISIBLE_SOURCE_FILTER (src/lib/jobs/sourcePolicy.ts:11)
GROUP BY 1 ORDER BY 2 DESC;`;

const PENDING = "pending (no live rows in repo)";
const fmtLive = (r: CountryRow | null, m: Matrix, k: keyof LiveRow) =>
  r && NON_ISO.has(r.code) ? "n/a (board hint, not a job country_code)"
    : !m.liveProvided ? PENDING : r?.live ? String(r.live[k] ?? "pending (null in export)") : "0";

export function renderMarkdown(m: Matrix, rec: Reconciliation, sources: Array<{ file: string; sha256: string; records: number }>, liveSource: string | null): string {
  const L: string[] = [];
  L.push("# Country coverage matrix (86-list row 13)", "");
  L.push("Generated by `scripts/country-coverage-matrix.ts`. **Do not hand-edit**: rerun the script instead.", "");
  L.push("```bash", "npx tsx scripts/country-coverage-matrix.ts --out docs/country-coverage-matrix.md" + (liveSource ? " --live <owner-export.csv>" : ""), "```", "");
  L.push("## Sources (read-only)", "", "| File | Records | sha256 (first 12) |", "|---|---|---|");
  for (const s of sources) L.push(`| \`${s.file}\` | ${s.records} | \`${s.sha256.slice(0, 12)}\` |`);
  L.push(`| live job export | ${liveSource ? "provided" : "not provided"} | ${liveSource ? `\`${liveSource}\`` : "the repo has no live job rows; owner runs the SELECT below"} |`, "");
  L.push("Column meanings:", "");
  L.push("- **Registry boards** / **companies**: enabled rows in `data/ats-company-registry.json` with this `country_hint`.");
  L.push("- **Scheduled**: how many of those are enabled in `scripts/config/companies-scheduled.json`.");
  L.push("- **Live** columns: from the owner export only.");
  L.push("- A board's hint is a configuration claim, not job inventory.", "");

  L.push("## 1. Matrix by country", "", "| Code | Name | Registry boards | Registry companies | Scheduled | Live jobs | Live sources | Live companies | Freshest posting |", "|---|---|---|---|---|---|---|---|---|");
  for (const r of m.rows) {
    L.push(`| ${r.code} | ${COUNTRY_CODE_TO_NAME[r.code] ?? (isIso(r.code) ? "(not in dictionary)" : r.code === "NULL" ? "(no country_code on the job)" : "(non-country hint)")} | ${r.registryBoards} | ${r.registryCompanies} | ${r.scheduledBoards} | ${fmtLive(r, m, "live_jobs")} | ${fmtLive(r, m, "distinct_sources")} | ${fmtLive(r, m, "distinct_companies")} | ${fmtLive(r, m, "freshest_posted_at")} |`);
  }
  L.push("");
  L.push("Boards with no stated country:", "");
  L.push(`- Enabled registry boards with an empty \`country_hint\`: ${m.missingHint}.`);
  L.push(`- Scheduled boards with no registry entry: ${m.scheduledWithoutRegistry}.`);
  L.push(`- Seed and phase-2 boards (\`company_seeds.json\`, \`companies-phase2.json\`, which have no country field): ${m.unstatedBoards}.`);
  L.push(`- Unrecognised hint values: ${Object.keys(m.unrecognisedHints).length ? JSON.stringify(m.unrecognisedHints) : "none"}.`, "");
  const d = m.discovery;
  L.push("Discovery snapshot from `data/ats-candidates.json` (verified_at " + `${d.verifiedFrom ?? "n/a"} to ${d.verifiedTo ?? "n/a"}). This is a point-in-time board probe, not live inventory. The only country it states is India:`, "");
  L.push(`- ${d.boards} boards and ${d.jobCount} jobs in total.`);
  L.push(`- India: ${d.indiaJobCount} jobs across ${d.boardsWithIndia} boards.`);
  L.push(`- Remote: ${d.remoteJobCount} jobs.`, "");

  L.push("## 2. UI choices vs inventory", "", "UI list: `SUPPORTED_COUNTRIES` (`src/lib/countries.ts:14-30`), 14 countries + Worldwide. Real inventory is yes or no only from live job counts. Without the export it is `pending`.", "");
  L.push("| UI choice | Code | Registry boards | Registry companies | Scheduled | Live jobs | Real inventory |", "|---|---|---|---|---|---|---|");
  for (const c of rec.choices) {
    const r = c.row;
    const liveJobs = !c.code ? (m.liveProvided ? String(m.rows.reduce((n, x) => n + (x.live?.live_jobs ?? 0), 0)) : PENDING) : fmtLive(r, m, "live_jobs");
    L.push(`| ${c.name} | ${c.code || "(none)"} | ${r?.registryBoards ?? 0} | ${r?.registryCompanies ?? 0} | ${r?.scheduledBoards ?? 0} | ${liveJobs} | ${c.inventory} |`);
  }
  L.push("", "Worldwide row: the config columns sum the boards hinted `remote` and `global`; live jobs is the total of all live rows (Worldwide applies no country filter).", "");
  L.push(`**ISO codes with zero inventory evidence** (\`COUNTRY_CODE_TO_NAME\`, \`src/lib/countries.ts:32-76\`, plus the UI codes; zero hinted boards${m.liveProvided ? " and zero live jobs" : ", live counts pending"}): ${rec.zeroInventoryIso.join(", ") || "none"}.`, "");
  L.push(`**Countries with inventory evidence that the UI does not offer** (hinted registry boards${m.liveProvided ? " or live jobs" : ", live counts pending"}): ${rec.inventoryMissingFromUi.join(", ") || "none"}.`, "");
  L.push("## 3. Live export query (owner-run, read-only)", "", "```sql", LIVE_SQL, "```", "");
  L.push("Note: the app's country filter also matches `location` text (`getCountryFilterClause`, `src/lib/countries.ts:93-105`). The filter can therefore show more jobs than the `country_code` count above. That gap stays pending until it is measured.", "");
  L.push("## 4. Owner-pending questions (not decided here)", "");
  L.push("1. Should the zero-evidence dropdown choices above be pruned or kept?");
  L.push("2. Does Worldwide need its own coverage rule? For example: count only jobs whose remote eligibility is worldwide, versus every live job.", "");
  return L.join("\n");
}

function readJson<T>(file: string): T { return JSON.parse(fs.readFileSync(file, "utf8")) as T; }
const sha = (file: string) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");

export function main(argv: string[], root = process.cwd()): string {
  const arg = (k: string) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
  const f = {
    registry: "data/ats-company-registry.json", scheduled: "scripts/config/companies-scheduled.json", candidates: "data/ats-candidates.json",
    seeds: "scripts/scraper/company_seeds.json", phase2: "scripts/config/companies-phase2.json",
  };
  const p = (rel: string) => path.join(root, rel);
  const registry = readJson<RegistryBoard[]>(p(f.registry));
  const scheduled = readJson<ScheduledBoard[]>(p(f.scheduled));
  const candidates = readJson<Candidate[]>(p(f.candidates));
  const seeds = readJson<Record<string, unknown>>(p(f.seeds));
  const phase2 = readJson<unknown[]>(p(f.phase2));
  // Seed boards: layer1 array + every array under layer2 (workday_cxs, amazon, microsoft, ...). None carries a country.
  const seedCount = (Array.isArray(seeds.layer1_public_ats) ? seeds.layer1_public_ats.length : 0)
    + Object.values((seeds.layer2_enterprise_json ?? {}) as Record<string, unknown>).reduce<number>((n, v) => n + (Array.isArray(v) ? v.length : 1), 0);
  const livePath = arg("--live");
  const live = livePath ? parseLiveCsv(fs.readFileSync(livePath, "utf8")) : undefined;
  const m = buildMatrix({ registry, scheduled, candidates, unstatedBoards: seedCount + phase2.length, live });
  const rec = reconcile(m, SUPPORTED_COUNTRIES, Object.keys(COUNTRY_CODE_TO_NAME));
  const sources = [
    { file: f.registry, sha256: sha(p(f.registry)), records: registry.length },
    { file: f.scheduled, sha256: sha(p(f.scheduled)), records: scheduled.length },
    { file: f.candidates, sha256: sha(p(f.candidates)), records: candidates.length },
    { file: f.seeds, sha256: sha(p(f.seeds)), records: seedCount },
    { file: f.phase2, sha256: sha(p(f.phase2)), records: phase2.length },
  ];
  const md = renderMarkdown(m, rec, sources, livePath ? path.basename(livePath) : null);
  const out = arg("--out");
  if (out) fs.writeFileSync(p(out), md.endsWith("\n") ? md : md + "\n");
  return md;
}

if (process.argv[1] && /country-coverage-matrix\.[cm]?[tj]s$/.test(process.argv[1])) {
  const md = main(process.argv.slice(2));
  if (!process.argv.includes("--out")) process.stdout.write(md);
}
