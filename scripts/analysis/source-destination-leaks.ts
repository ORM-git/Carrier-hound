/**
 * Provider/source vs destination separation contract (86-list row 37). OFFLINE and UNWIRED.
 * Scans DESTINATION (user-facing) fields - title, company, location, description - for SOURCE-SYSTEM identifiers:
 * ATS vendor names, board URL fragments, and the row's own opaque board slug. Exact/token matches only; every
 * finding carries the matched token. Design note: docs/source-destination-separation.md.
 *
 *   npx tsx scripts/analysis/source-destination-leaks.ts [--denylist file.json]
 *
 * Corpora: the raw adapter response fixtures in scripts/fixtures (fields mapped as the adapters map them, before any
 * sanitizer) and scripts/analysis/fixtures/source-destination-corpus.json (SYNTHETIC).
 */
import fs from "node:fs";
import path from "node:path";

export const DEST_FIELDS = ["title", "company", "location", "description"] as const;
export type DestField = (typeof DEST_FIELDS)[number];
export interface DestRow { id: string; source: string; board?: string | null; title?: string | null; company?: string | null; location?: string | null; description?: string | null }
export interface Denylist {
  version: string;
  /** Matched as whole tokens, case-insensitive. Only names that are not ordinary words. */
  vendorNames: string[];
  /** Matched as case-insensitive substrings. Vendors whose names are ordinary words (lever, join, gem) are caught here only. */
  urlFragments: string[];
}
export interface Leak { id: string; field: DestField; kind: "vendor_name" | "url_fragment" | "board_slug"; token: string }

export const DEFAULT_DENYLIST: Denylist = {
  version: "row37-denylist-v1",
  vendorNames: ["greenhouse", "ashby", "ashbyhq", "smartrecruiters", "workday", "myworkdayjobs", "workable", "recruitee", "teamtailor",
    "bamboohr", "personio", "jazzhr", "eightfold", "zohorecruit", "zoho recruit", "successfactors", "icims", "taleo"],
  urlFragments: ["boards.greenhouse.io", "job-boards.greenhouse.io", "boards-api.greenhouse.io", "jobs.lever.co", "api.lever.co", "jobs.ashbyhq.com",
    "myworkdayjobs.com", "apply.workable.com", "smartrecruiters.com", ".recruitee.com", ".breezy.hr", ".bamboohr.com", ".jobs.personio.",
    "join.com/companies", ".teamtailor.com", "jobs.jazzhr.com", ".applytojob.com", ".pinpointhq.com", "ats.rippling.com", ".eightfold.ai"],
};

// Token boundary: anything that is not a letter or digit (Latin + non-ASCII letters). No 'u' flag: the repo's TS target rejects it.
const W = "0-9a-z\\u00c0-\\uffff";
const tokenRe = (t: string) => new RegExp(`(^|[^${W}])${t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s+")}(?=$|[^${W}])`, "i");
/** A board slug is only a source identifier when it is opaque (digits, '-' or '_'); "stripe" is also the employer's name. */
export const opaqueSlug = (s: string | null | undefined): s is string => typeof s === "string" && /^[a-z0-9_-]{3,}$/i.test(s) && /[0-9_-]/.test(s);

export function scanRow(row: DestRow, deny: Denylist): Leak[] {
  const out: Leak[] = [];
  for (const field of DEST_FIELDS) {
    const text = row[field];
    if (typeof text !== "string" || !text) continue;
    const lower = text.toLowerCase();
    for (const f of deny.urlFragments) if (lower.includes(f.toLowerCase())) out.push({ id: row.id, field, kind: "url_fragment", token: f });
    for (const v of deny.vendorNames) if (tokenRe(v).test(text)) out.push({ id: row.id, field, kind: "vendor_name", token: v });
    if (opaqueSlug(row.board) && tokenRe(row.board).test(text)) out.push({ id: row.id, field, kind: "board_slug", token: row.board });
  }
  return out;
}

export function scan(rows: DestRow[], deny: Denylist) {
  if (!deny || !Array.isArray(deny.vendorNames) || !Array.isArray(deny.urlFragments)) throw new Error("denylist needs vendorNames[] and urlFragments[]");
  const leaks = rows.flatMap((r) => scanRow(r, deny));
  const byField = Object.fromEntries(DEST_FIELDS.map((f) => [f, leaks.filter((l) => l.field === f).length])) as Record<DestField, number>;
  const rowsWithLeak = new Set(leaks.map((l) => l.id)).size;
  return { rows: rows.length, rowsWithLeak, leaks, byField };
}

/** Raw adapter fixtures -> destination fields, as scripts/adapters/{greenhouse,lever,ashby}.ts map them (company comes from source config, not the response). */
export function adapterFixtureRows(root: string): DestRow[] {
  const read = (f: string) => JSON.parse(fs.readFileSync(path.join(root, "scripts/fixtures", f), "utf8"));
  const gh = (file: string) => (read(file).jobs as any[]).map((j) => ({ id: `${file}#${j.id}`, source: "greenhouse", board: new URL(j.absolute_url).pathname.split("/")[1], title: j.title, location: j.location?.name, description: j.content }));
  return [
    ...gh("greenhouse-response.json"),
    ...gh("python-greenhouse-canary.json"),
    ...(read("lever-response.json") as any[]).map((j) => ({ id: `lever-response.json#${j.id}`, source: "lever", board: new URL(j.hostedUrl).pathname.split("/")[1], title: j.text, location: j.categories?.location, description: j.descriptionPlain ?? j.description })),
    ...(read("ashby-response.json").jobs as any[]).map((j) => ({ id: `ashby-response.json#${j.id}`, source: "ashby", board: new URL(j.jobUrl).pathname.split("/")[1], title: j.title, location: j.location, description: j.descriptionHtml })),
  ];
}

if (process.argv[1] && /source-destination-leaks\.[cm]?[tj]s$/.test(process.argv[1])) {
  const root = path.resolve(__dirname, "..", "..");
  const i = process.argv.indexOf("--denylist");
  const deny: Denylist = i > 0 ? JSON.parse(fs.readFileSync(process.argv[i + 1], "utf8")) : DEFAULT_DENYLIST;
  const synthetic: DestRow[] = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "source-destination-corpus.json"), "utf8")).rows;
  for (const [name, rows] of [["raw adapter fixtures (scripts/fixtures)", adapterFixtureRows(root)], ["synthetic corpus", synthetic]] as const) {
    const r = scan(rows, deny);
    process.stdout.write(`${name} (${deny.version}): rows=${r.rows} rows_with_leak=${r.rowsWithLeak} leaks=${r.leaks.length} by_field=${JSON.stringify(r.byField)}\n`);
    for (const l of r.leaks) process.stdout.write(`  ${l.id} ${l.field}: ${l.kind} "${l.token}"\n`);
  }
}
