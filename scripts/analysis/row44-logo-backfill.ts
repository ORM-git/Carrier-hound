/**
 * Row 44 logo backfill proof pack: offline, read-only dry run. Never fetches, never connects to a database.
 *
 *   npx tsx scripts/analysis/row44-logo-backfill.ts                       repo boards (no live rows in the repo)
 *   npx tsx scripts/analysis/row44-logo-backfill.ts --live export.json --origin https://<ref>.supabase.co
 *   add --out <dir> to write row44-logo-backfill.md and row44-logo-backfill.csv
 *
 * export.json is the JSON download of the read-only EXPORT query in
 * docs/proposed/executable/20261203_row44_company_logo_backfill.NOT_APPLIED.sql, which classifies by the same rules.
 */
import fs from "node:fs";
import path from "node:path";
import { eligibleLogoUrl } from "../../src/lib/companies/logoEligibility";
import { cleanDomain, deriveCompanyDomain, isAtsHost } from "../../src/lib/companies/logoResolver";
import { officialLogoFor } from "../../src/lib/companies/officialLogoAssets";

/**
 * ATS / job-board hosts this repo already knows (scripts/scraper/ats_detect.py, ats_discovery.py, scripts/adapters,
 * CompanyLogo ATS_HOSTS) that ATS_HOST_KEYWORDS does not deny, so the resolver would accept them as an employer domain.
 */
export const RESOLVER_GAP_HOSTS: readonly string[] = [
  "keka.com", "gem.com", "zohorecruit.com", "zohorecruit.in", "zohorecruit.eu", "eightfold.ai", "oraclecloud.com",
  "successfactors.eu", "homerun.co", "freshteam.com", "comeet.com", "comeet.co", "ashbyhq.net", "ycombinator.com",
  "naukri.com", "careermonke.com", "netlify.app",
];

export interface Row {
  id: string;
  name: string;
  slug?: string | null;
  domain?: string | null;
  careers_url?: string | null;
  ats_type?: string | null;
  logo_url?: string | null;
  logo_status?: string | null;
  /** Owner review state: held or keep-initials. Never touched. */
  blocked?: boolean;
  active_jobs?: number | null;
  /** scheme://host of every active job's apply_url / source_url. */
  job_urls?: string[] | null;
  job_logo_urls?: string[] | null;
}

export const CLASSES = ["hosted", "under_review", "stored_job_logo", "stored_domain", "job_url_domain", "board_probe", "vendor_gap", "ats_only", "no_domain"] as const;
export type LogoClass = (typeof CLASSES)[number];
export const REASON: Record<LogoClass, string> = {
  hosted: "has hosted logo",
  under_review: "owner hold / keep-initials",
  stored_job_logo: "hosted asset on job row only",
  stored_domain: "domain but no hosted asset",
  job_url_domain: "domain but no hosted asset",
  board_probe: "ATS/aggregator host only",
  vendor_gap: "ATS/aggregator host only",
  ats_only: "ATS/aggregator host only",
  no_domain: "no domain",
};
export const ACTION: Record<LogoClass, "none" | "copy" | "enqueue" | "review"> = {
  hosted: "none", under_review: "none", stored_job_logo: "copy", stored_domain: "enqueue", job_url_domain: "review",
  board_probe: "enqueue", vendor_gap: "none", ats_only: "none", no_domain: "none",
};
const SOURCE: Record<LogoClass, string> = {
  hosted: "none needed",
  under_review: "none: owner decision stands (20261123)",
  stored_job_logo: "copy the eligible jobs.logo_url keyed to this company id (logoEligibility.ts:35 eligibleLogoUrl; same chain order as CompanyLogo.tsx:135)",
  stored_domain: "companies.domain, then careers_url (logoResolver.ts:380, :386) -> homepage icon (:1126) -> Unavatar/Google/DuckDuckGo (:1132), uploaded by logoRepair.ts:174",
  job_url_domain: "job apply_url/source_url host (logoResolver.ts:395) -> same tiers; owner reviews the --ids dry run first",
  board_probe: "Greenhouse/Ashby/Lever board page publicWebsite or Schema.org URL (logoResolver.ts:407, :417) -> same tiers; may find nothing",
  vendor_gap: "NEVER: the resolver would accept this vendor host as the employer domain",
  ats_only: "NEVER: denied by isAtsHost (logoResolver.ts:314); needs an employer domain from the owner",
  no_domain: "none: needs an employer domain from the owner; nothing is guessed",
};

const hostOf = (raw: string): string => {
  try {
    return new URL(raw.includes("://") ? raw.trim() : `https://${raw.trim()}`).hostname.replace(/\.$/, "");
  } catch {
    return "";
  }
};
export const isGapHost = (host: string): boolean => RESOLVER_GAP_HOSTS.some((h) => host === h || host.endsWith("." + h));

export function classify(r: Row, origin: string | null): LogoClass {
  if (r.blocked) return "under_review";
  const hosted = eligibleLogoUrl(r.logo_url, origin ?? "");
  if (hosted && r.logo_status !== "pending") return "hosted";
  const prefix = `/company-logos/${r.id}`.toLowerCase();
  const copyable = (r.job_logo_urls ?? []).some((u) => {
    const ok = eligibleLogoUrl(u, origin ?? "");
    return ok !== null && ok.toLowerCase().includes(prefix);
  });
  if (!r.logo_url && copyable) return "stored_job_logo";

  // Same order as deriveCompanyDomain: the first stored value the resolver accepts is the one it would use.
  const company = { id: r.id, name: r.name };
  for (const part of [{ domain: r.domain }, { careers_url: r.careers_url }]) {
    const raw = part.domain ?? part.careers_url;
    if (raw && isGapHost(hostOf(raw))) return "vendor_gap";
    if (raw && deriveCompanyDomain({ ...company, ...part })) return "stored_domain";
  }
  const jobs = (r.job_urls ?? []).filter(Boolean);
  if (jobs.some((u) => isGapHost(hostOf(u)))) return "vendor_gap";
  if (jobs.some((u) => cleanDomain(hostOf(u)))) return "job_url_domain";
  if (r.slug && ["greenhouse", "ashby", "lever"].includes((r.ats_type ?? "").toLowerCase().trim())) return "board_probe";
  return [...jobs, r.domain, r.careers_url].some((u) => u && isAtsHost(hostOf(u))) ? "ats_only" : "no_domain";
}

export interface Result { row: Row; cls: LogoClass; wouldAct: boolean }
/** Rows already in the repair queue (pending/failed/missing) need no action: re-running fills nothing twice. */
export function plan(rows: Row[], origin: string | null): Result[] {
  return rows.map((row) => {
    const cls = classify(row, origin);
    const queued = ["pending", "failed", "missing"].includes(row.logo_status ?? "");
    return { row, cls, wouldAct: cls === "stored_job_logo" || (ACTION[cls] !== "none" && !queued) };
  });
}

const BOARD_URL: Record<string, (t: string) => string> = {
  greenhouse: () => "https://boards.greenhouse.io", ashby: () => "https://jobs.ashbyhq.com", lever: () => "https://jobs.lever.co",
  gem: () => "https://jobs.gem.com", keka: (t) => `https://${t}.keka.com`, zoho_recruit: (t) => `https://${t}`, jazzhr: (t) => `https://${t}.applytojob.com`,
};

/** Every enabled registry/scheduled board, with the only domain evidence the repo states (company_seeds.json). */
export function repoRows(root: string): Row[] {
  const json = (f: string) => JSON.parse(fs.readFileSync(path.join(root, f), "utf8"));
  const seeds = new Map<string, string>(json("scripts/scraper/company_seeds.json").layer1_public_ats.map((s: any) => [`${s.ats}:${s.token}`, s.canonical_domain]));
  const jobs = new Map<string, number>(json("data/ats-candidates.json").map((c: any) => [`${c.ats}:${c.token}`, c.job_count]));
  const out = new Map<string, Row>();
  for (const b of [...json("scripts/config/companies-scheduled.json"), ...json("data/ats-company-registry.json")]) {
    const key = `${b.type}:${b.target}`;
    if (b.enabled === false || out.has(key)) continue;
    if (!BOARD_URL[b.type]) throw new Error(`no board host known for type ${b.type}`);
    out.set(key, { id: b.id, name: b.name, slug: b.target, ats_type: b.type, domain: seeds.get(key) ?? null, active_jobs: jobs.get(key) ?? null, job_urls: [BOARD_URL[b.type](b.target)] });
  }
  return Array.from(out.values());
}

export function render(results: Result[], live: boolean): string {
  const L = [
    "# Row 44 logo backfill dry run", "",
    "Generated by `scripts/analysis/row44-logo-backfill.ts`. Do not hand-edit: rerun.", "",
    live
      ? "Input: owner export of companies with active jobs."
      : "Input: enabled boards in companies-scheduled.json and ats-company-registry.json. The repo holds no companies.logo_url values, so every board is treated as lacking a hosted logo: this is an upper bound, not the live list. Job counts come from the dated ats-candidates.json snapshot; boards missing from it add 0. Live numbers need the owner export.",
    "", "| Reason | Class | Companies or boards | Jobs | Action | Would act | Fill source |", "|---|---|---:|---:|---|---:|---|",
  ];
  for (const c of CLASSES) {
    const rs = results.filter((r) => r.cls === c);
    const n = rs.reduce((a, r) => a + (r.row.active_jobs ?? 0), 0);
    L.push(`| ${REASON[c]} | ${c} | ${rs.length} | ${n} | ${ACTION[c]} | ${rs.filter((r) => r.wouldAct).length} | ${SOURCE[c]} |`);
  }
  const act = (a: string) => results.filter((r) => r.wouldAct && ACTION[r.cls] === a).length;
  L.push("", `Total ${results.length}. Would copy: ${act("copy")}. Would enqueue: ${act("enqueue")} (stored domain ${results.filter((r) => r.wouldAct && r.cls === "stored_domain").length}; the rest are board-page attempts). Review first: ${act("review")}.`, "", "Enqueue means an attempt. The worker rejects invalid images, so the filled number can be lower.", "");
  return L.join("\n");
}

const cell = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
export function toCsv(results: Result[]): string {
  const head = "id,name,ats,domain,jobs,reason,class,action,would_act,bundled_static_logo";
  const body = results.filter((r) => r.cls !== "hosted").map(({ row: r, cls, wouldAct }) =>
    [r.id, r.name, r.ats_type, r.domain, r.active_jobs, REASON[cls], cls, ACTION[cls], wouldAct, Boolean(officialLogoFor(r.name))].map(cell).join(","));
  return [head, ...body].join("\n") + "\n";
}

export function main(argv: string[]): string {
  const get = (f: string) => {
    const i = argv.indexOf(f);
    if (i < 0) return null;
    if (!argv[i + 1] || argv[i + 1].startsWith("--")) throw new Error(`${f} needs a value`);
    return argv[i + 1];
  };
  const live = get("--live");
  const origin = get("--origin");
  if (live && !origin) throw new Error("--live needs --origin (the project origin decides which logos count as hosted)");
  const rows: Row[] = live ? JSON.parse(fs.readFileSync(live, "utf8")) : repoRows(path.resolve(__dirname, "../.."));
  const results = plan(rows, origin);
  const md = render(results, Boolean(live));
  const out = get("--out");
  if (out) {
    fs.writeFileSync(path.join(out, "row44-logo-backfill.md"), md);
    fs.writeFileSync(path.join(out, "row44-logo-backfill.csv"), toCsv(results));
  }
  return md;
}

if (process.argv[1] && /row44-logo-backfill\.[cm]?[tj]s$/.test(process.argv[1])) console.log(main(process.argv.slice(2)));
