/**
 * Employer alias table + staffing/recruitment-agency classifier (86-list row 34). OFFLINE and UNWIRED.
 * Reads repo files only (never edits them), writes the versioned table when --out is given:
 *
 *   npx tsx scripts/analysis/employer-alias-agency.ts --out data/employer-alias-agency/v1.json
 *
 * Alias evidence (no similarity, no guessing; see data/employer-alias-agency/README.md):
 *   1. COMPANY_ALIASES in scripts/scraper/enrichment.py (reviewed token -> canonical name).
 *   2. One board (ats + token) stated with different company names across repo files.
 * Agency: explicit whole-word staffing terms in a stated employer NAME only. Unknown => not flagged, with a reason.
 * This is a heuristic tier below the source-declared contract in src/lib/companies/employerIdentityEvidence.ts.
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export interface NameClaim { name: string; ats: string | null; token: string | null; source: string }
export interface AliasRow { canonical: string; canonicalProvenance: string[]; aliases: Array<{ alias: string; provenance: string[] }> }
export interface AgencyResult { flagged: boolean; rule: string | null; reason: string }

export const fold = (s: string) => s.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
const str = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;

/** Explicit agency terms, whole words in a spaced name. A token like "criminaljusticeagency" never matches. */
export const AGENCY_RULES: Array<{ id: string; re: RegExp }> = [
  { id: "staffing", re: /\bstaffing\b/i },
  { id: "recruitment", re: /\brecruitment\b/i },
  { id: "recruiting_firm", re: /\brecruiting (?:firm|agency|group|partners|solutions)\b/i },
  { id: "recruiters", re: /\brecruiters\b/i },
  { id: "headhunting", re: /\bhead ?hunt(?:ers?|ing)\b/i },
  { id: "executive_search", re: /\bexecutive search\b/i },
  { id: "employment_agency", re: /\b(?:employment|placement|temp|temping) agency\b/i },
  { id: "manpower_services", re: /\bmanpower (?:services|solutions|consultants?)\b/i },
];
/** False-positive controls: names that hit a rule but are known non-agencies (ATS / HR-software vendors). */
export const NEAR_MISS = /(agency|consulting|consultancy|services|solutions|outsourcing|talent|recruitw*|staffw*|people|hr)/;
export const NOT_AGENCY: Record<string, string> = {
  "smartrecruiters": "ats_vendor", "recruitee": "ats_vendor", "greenhouse": "ats_vendor", "lever": "ats_vendor",
  "workable": "ats_vendor", "jazzhr": "ats_vendor", "breezy hr": "ats_vendor", "zoho recruit": "ats_vendor",
};

export function classifyAgency(name: unknown): AgencyResult {
  if (!str(name)) return { flagged: false, rule: null, reason: "no_name_stated" };
  const n = fold(name);
  if (NOT_AGENCY[n]) return { flagged: false, rule: null, reason: `control:${NOT_AGENCY[n]}` };
  if (!/\s/.test(n)) return { flagged: false, rule: null, reason: "single_token_not_read" };
  const hit = AGENCY_RULES.find((r) => r.re.test(n));
  return hit ? { flagged: true, rule: hit.id, reason: `name contains "${n.match(hit.re)![0]}"` } : { flagged: false, rule: null, reason: "no_explicit_agency_term" };
}

/** Exact folded lookup only. "Microsoft India" never resolves to "Microsoft". */
export function resolveAlias(table: AliasRow[], name: unknown): { employer: string | null; reason: string } {
  if (!str(name)) return { employer: null, reason: "no_name_stated" };
  const n = fold(name);
  const row = table.find((r) => fold(r.canonical) === n || r.aliases.some((a) => fold(a.alias) === n));
  return row ? { employer: row.canonical, reason: fold(row.canonical) === n ? "canonical" : "alias" } : { employer: null, reason: "no_alias_evidence" };
}

/** Parses `"token": ("Canonical", ...)` lines of COMPANY_ALIASES. */
export function parseCompanyAliases(py: string, file: string): Array<{ token: string; canonical: string; source: string }> {
  const lines = py.split("\n");
  const start = lines.findIndex((l) => l.startsWith("COMPANY_ALIASES"));
  if (start < 0) throw new Error(`COMPANY_ALIASES not found in ${file}`);
  const out: Array<{ token: string; canonical: string; source: string }> = [];
  for (let i = start + 1; i < lines.length && !lines[i].startsWith("}"); i++) {
    const m = lines[i].match(/^\s+"([^"]+)":\s*\(\s*"([^"]+)"/);
    if (m) out.push({ token: m[1], canonical: m[2], source: `${file}:${i + 1}` });
  }
  return out;
}

export function buildAliasTable(reviewed: Array<{ token: string; canonical: string; source: string }>, claims: NameClaim[], tokenOnly: Array<{ ats: string; token: string }>) {
  const rows = new Map<string, AliasRow>();
  const add = (canonical: string, alias: string, prov: string) => {
    const key = fold(canonical);
    if (!rows.has(key)) rows.set(key, { canonical, canonicalProvenance: [], aliases: [] });
    const row = rows.get(key)!;
    if (fold(alias) === key) { if (!row.canonicalProvenance.includes(prov)) row.canonicalProvenance.push(prov); return; }
    const a = row.aliases.find((x) => fold(x.alias) === fold(alias));
    if (a) { if (!a.provenance.includes(prov)) a.provenance.push(prov); } else row.aliases.push({ alias, provenance: [prov] });
  };
  for (const r of reviewed) { add(r.canonical, r.canonical, r.source); add(r.canonical, r.token, r.source); }
  // Same board, different stated names. Canonical = reviewed name if any, else the first claim (files are read in precedence order).
  const byBoard = new Map<string, NameClaim[]>();
  for (const c of claims) if (c.ats && c.token) {
    const k = `${c.ats}:${c.token.toLowerCase()}`;
    byBoard.set(k, (byBoard.get(k) ?? []).concat(c));
  }
  for (const [board, cs] of Array.from(byBoard.entries())) {
    const names = Array.from(new Set(cs.map((c) => fold(c.name))));
    if (names.length < 2) continue;
    const reviewedHit = reviewed.find((r) => names.includes(fold(r.canonical)));
    const canonical = reviewedHit ? reviewedHit.canonical : cs[0].name;
    for (const c of cs) add(canonical, c.name, `${c.source} (board ${board})`);
  }
  // The "MAP" case: a token on 2+ ATS boards with no name anywhere is not resolvable from repo data.
  const named = new Set(claims.filter((c) => c.token).map((c) => c.token!.toLowerCase()));
  const tok = new Map<string, Set<string>>();
  for (const t of tokenOnly) {
    const k = t.token.toLowerCase();
    if (named.has(k)) continue;
    tok.set(k, (tok.get(k) ?? new Set()).add(`${t.ats}:${t.token}`));
  }
  const unresolved: Record<string, string[]> = {};
  for (const [token, b] of Array.from(tok.entries()).sort((x, y) => x[0].localeCompare(y[0]))) if (b.size > 1) unresolved[token] = Array.from(b).map((x) => x.split(":")[0]).sort();
  const aliasRows = Array.from(rows.values()).filter((r) => r.aliases.length).sort((a, b) => a.canonical.localeCompare(b.canonical));
  return { aliasRows, unresolved };
}

const ROOT = path.resolve(__dirname, "..", "..");
const FILES = {
  enrichment: "scripts/scraper/enrichment.py",
  registry: "data/ats-company-registry.json",
  seeds: "scripts/scraper/company_seeds.json",
  candidates: "data/ats-candidates.json",
  candidatesAll: "data/ats-candidates-all.json",
};
type Rec = Record<string, unknown>;

export function main(argv: string[]) {
  // LF-normalized so source hashes match the git blob text on any checkout (autocrlf).
  const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");
  const json = (rel: string) => JSON.parse(read(rel));
  const claims: NameClaim[] = [];
  const tokenOnly: Array<{ ats: string; token: string }> = [];
  const take = (rows: Rec[], file: string, nameKeys: string[]) => rows.forEach((r, i) => {
    const ats = str(r.ats) ? r.ats : null, token = str(r.token) ? r.token : str(r.tenant) ? r.tenant : str(r.slug) ? r.slug : null;
    const names = Array.from(new Set(nameKeys.map((k) => r[k]).filter(str)));
    for (const name of names) claims.push({ name: name.trim(), ats, token, source: `${file}[${i}]` });
    if (!names.length && ats && token) tokenOnly.push({ ats, token });
  });
  const seeds = json(FILES.seeds);
  take(json(FILES.registry), FILES.registry, ["company", "name"]);
  take(seeds.layer1_public_ats, `${FILES.seeds}#layer1_public_ats`, ["name"]);
  take(seeds.layer2_enterprise_json.workday_cxs.map((r: Rec) => ({ ...r, ats: "workday" })), `${FILES.seeds}#workday_cxs`, ["name"]);
  take(json(FILES.candidates), FILES.candidates, ["company"]);
  take(json(FILES.candidatesAll), FILES.candidatesAll, ["company"]);
  const reviewed = parseCompanyAliases(read(FILES.enrichment), FILES.enrichment);
  const { aliasRows, unresolved } = buildAliasTable(reviewed, claims, tokenOnly);

  const names = new Map<string, { name: string; sources: string[] }>();
  for (const c of claims) {
    const k = fold(c.name);
    if (!names.has(k)) names.set(k, { name: c.name, sources: [] });
    names.get(k)!.sources.push(c.source);
  }
  const reasons: Record<string, number> = {};
  // False-positive controls: broad words that must NOT flag on their own (IT services, marketing/government agencies).
  const nearMiss: Record<string, string[]> = {};
  const flagged: Array<{ employer: string; rule: string; reason: string; provenance: string[] }> = [];
  for (const { name, sources } of Array.from(names.values())) {
    const a = classifyAgency(name);
    if (a.flagged) flagged.push({ employer: name, rule: a.rule!, reason: a.reason, provenance: sources });
    else reasons[a.reason] = (reasons[a.reason] ?? 0) + 1;
    const w = !a.flagged && fold(name).match(NEAR_MISS);
    if (w) nearMiss[w[1]] = (nearMiss[w[1]] ?? []).concat(name);
  }
  // Board tokens with agency-like words (criminaljusticeagency, thebrandagency): tokens are never read as names.
  const tokenControls = Array.from(new Set(tokenOnly.concat(claims.filter((c) => c.ats && c.token) as Array<{ ats: string; token: string }>)
    .map((t) => t.token.toLowerCase()).filter((t) => /agency|staffing|recruit|talent|headhunt/.test(t)))).sort();
  if (tokenControls.some((t) => classifyAgency(t).flagged)) throw new Error("a board token was flagged as an agency");
  const sha = (rel: string) => crypto.createHash("sha256").update(read(rel)).digest("hex");
  const table = {
    version: "employer-alias-agency-v1",
    generatedBy: "scripts/analysis/employer-alias-agency.ts",
    sources: Object.values(FILES).map((f) => ({ file: f, sha256: sha(f) })),
    counts: {
      reviewedAliasEntries: reviewed.length, nameClaims: claims.length, distinctNames: names.size,
      aliasRows: aliasRows.length, aliasEntries: aliasRows.reduce((n, r) => n + r.aliases.length, 0),
      unresolvedTokens: Object.keys(unresolved).length, agencyFlagged: flagged.length, agencyNotFlaggedByReason: reasons,
      nearMissNotFlagged: Object.keys(nearMiss).reduce((n, k) => n + nearMiss[k].length, 0), tokensNotRead: tokenControls.length,
    },
    aliases: aliasRows,
    unresolvedNote: "token -> ATS list: a board token on 2+ ATS with no company name stated in any repo file (e.g. the MAP case, token \"map\"). Not resolvable from repo data; never aliased.",
    unresolved,
    agency: {
      rules: AGENCY_RULES.map((r) => ({ id: r.id, pattern: r.re.source })), controls: NOT_AGENCY,
      flagged: flagged.sort((a, b) => a.employer.localeCompare(b.employer)),
      nearMissNotFlagged: nearMiss,
      tokensNotReadNote: "board tokens containing agency-like words; tokens are never classified, so real staffing firms here are MISSED by design and non-agencies are not flagged",
      tokensNotRead: tokenControls,
    },
  };
  const out = argv[argv.indexOf("--out") + 1];
  const text = JSON.stringify(table, null, 1) + "\n";
  if (argv.includes("--out") && out) fs.writeFileSync(path.join(ROOT, out), text);
  return table;
}

if (process.argv[1] && /employer-alias-agency\.[cm]?[tj]s$/.test(process.argv[1])) {
  const t = main(process.argv.slice(2));
  process.stdout.write(JSON.stringify(t.counts, null, 1) + "\n");
}
