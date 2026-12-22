/**
 * Canonical vacancy evaluator (86-list row 20). OFFLINE and UNWIRED: reads a JSON corpus of jobs-shaped rows,
 * writes nothing, imports nothing into the app. Design: docs/canonical-vacancy-id.md.
 *
 *   npx tsx scripts/analysis/canonical-vacancy-evaluator.ts [corpus.json]
 *   (default corpus: scripts/analysis/fixtures/canonical-vacancy-corpus.json, SYNTHETIC)
 *
 * Grouping key = employer (company_id, else alias-resolved cleanCompany) + cleanTitle + location bucket
 * (stated country_code, else "remote" when remote is stated true). Rows sharing a key merge only when their
 * descriptions reach policy.similarityThreshold (word 3-shingle Jaccard). Honesty rule: a field the source did
 * not state is never derived (no country parsed from location text); such rows are excluded with a reason.
 */
import fs from "node:fs";
import path from "node:path";
import { cleanCompany, cleanTitle, sha256Hex } from "../../src/lib/jobs/highVolumeEnrichment";

export interface CorpusRow {
  id: string;
  source: string;
  source_job_id: string;
  title?: string | null;
  company?: string | null;
  company_id?: string | null;
  country_code?: string | null;
  location?: string | null;
  remote?: boolean | null;
  description?: string | null;
  [extra: string]: unknown;
}

export interface Policy {
  policyVersion: string;
  /** Jaccard similarity at or above which two same-key rows are one vacancy. */
  similarityThreshold: number;
  /** Merged pairs within this margin above the threshold are reported as borderline. */
  borderlineMargin: number;
  /** cleanCompany(alias) -> canonical employer name, from repo data only (row 34). */
  employerAliases: Record<string, string>;
}

export const DEFAULT_POLICY: Policy = { policyVersion: "row20-cv-eval-v1", similarityThreshold: 0.6, borderlineMargin: 0.1, employerAliases: {} };

export type ExcludeReason = "missing_identity" | "missing_title" | "missing_employer" | "location_bucket_unstated";
export type RiskKind = "key_match_below_threshold" | "borderline_merge" | "transitive_chain" | "description_unstated";
type Key = { employer: string; title: string; bucket: string };

export interface Group {
  canonicalVacancyId: string;
  employer: string;
  title: string;
  bucket: string;
  members: string[];
  /** Source-stated values only, unchanged. */
  locations: string[];
  sources: string[];
}
export interface Risk { kind: RiskKind; ids: string[]; similarity: number | null }
export interface Evaluation {
  status: "ok" | "invalid";
  reason?: string;
  policyVersion: string | null;
  excluded: Array<{ id: string; reason: ExcludeReason }>;
  exactDuplicates: Array<{ id: string; of: string }>;
  groups: Group[];
  risks: Risk[];
  summary: { rows: number; excluded: number; exactDuplicates: number; groups: number; multiMemberGroups: number; largestGroup: number; risks: Record<RiskKind, number> };
}

const str = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const frame = (parts: string[]) => parts.map((p) => `${new TextEncoder().encode(p).length}:${p}`).join("|");
const round = (n: number) => Math.round(n * 1000) / 1000;

export function shingles(text: string): Set<string> {
  // Letters/digits incl. non-Latin scripts are word characters; everything else separates words.
  const words = text.replace(/<[^>]*>/g, " ").normalize("NFKC").toLowerCase().split(/[^0-9a-zÀ-￿]+/).filter(Boolean);
  const out = new Set<string>();
  for (let i = 0; i + 3 <= words.length; i++) out.add(words.slice(i, i + 3).join(" "));
  return out;
}
export function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  a.forEach((s) => { if (b.has(s)) inter++; });
  return inter / (a.size + b.size - inter);
}

/** Grouping key parts, or the reason the row cannot be keyed. Never fills an unstated field. */
export function keyOf(r: CorpusRow, p: Policy): Key | { reason: ExcludeReason } {
  if (!str(r.id) || !str(r.source) || !str(r.source_job_id)) return { reason: "missing_identity" };
  const title = cleanTitle(r.title);
  if (!title) return { reason: "missing_title" };
  const name = cleanCompany(r.company);
  const employer = str(r.company_id) ? `id:${r.company_id.trim()}` : name ? `name:${cleanCompany(p.employerAliases[name] ?? name)}` : "";
  if (!employer) return { reason: "missing_employer" };
  const cc = str(r.country_code) ? r.country_code.trim().toUpperCase() : "";
  const bucket = /^[A-Z]{2}$/.test(cc) ? cc : r.remote === true && !cc ? "remote" : "";
  if (!bucket) return { reason: "location_bucket_unstated" };
  return { employer, title, bucket };
}

export function canonicalVacancyId(employer: string, title: string, bucket: string, members: CorpusRow[]): string {
  const anchor = members.map((m) => `${m.source}:${m.source_job_id}`).sort()[0];
  return `cv1:${sha256Hex(frame(["cv1", employer, title, bucket, anchor]))}`;
}

export function evaluate(rows: unknown, policy: unknown): Evaluation {
  const p = policy as Policy | null;
  const res: Evaluation = {
    status: "ok", policyVersion: str(p?.policyVersion) ? p!.policyVersion : null, excluded: [], exactDuplicates: [], groups: [], risks: [],
    summary: { rows: 0, excluded: 0, exactDuplicates: 0, groups: 0, multiMemberGroups: 0, largestGroup: 0,
      risks: { key_match_below_threshold: 0, borderline_merge: 0, transitive_chain: 0, description_unstated: 0 } },
  };
  const t = p?.similarityThreshold, m = p?.borderlineMargin;
  // No defaults inside the evaluator: a missing threshold would silently decide what merges.
  if (!str(p?.policyVersion) || typeof t !== "number" || !(t > 0 && t <= 1) || typeof m !== "number" || m < 0 || !p!.employerAliases || typeof p!.employerAliases !== "object")
    return { ...res, status: "invalid", reason: "policy needs policyVersion, similarityThreshold in (0,1], borderlineMargin >= 0, employerAliases{}" };
  if (!Array.isArray(rows)) return { ...res, status: "invalid", reason: "rows must be an array" };

  const seen = new Map<string, string>();
  const byKey = new Map<string, { k: Key; rows: CorpusRow[] }>();
  for (const r of rows as CorpusRow[]) {
    const k = r && typeof r === "object" ? keyOf(r, p!) : { reason: "missing_identity" as const };
    if ("reason" in k) { res.excluded.push({ id: String(r?.id ?? ""), reason: k.reason }); continue; }
    const ident = `${r.source}\u0000${r.source_job_id}`;
    const prior = seen.get(ident);
    if (prior) { res.exactDuplicates.push({ id: r.id, of: prior }); continue; }
    seen.set(ident, r.id);
    const ks = frame([k.employer, k.title, k.bucket]);
    if (!byKey.has(ks)) byKey.set(ks, { k, rows: [] });
    byKey.get(ks)!.rows.push(r);
  }

  for (const { k, rows: rs } of Array.from(byKey.values())) {
    const sh = rs.map((r) => (str(r.description) ? shingles(r.description) : null));
    const unstated = rs.filter((_, i) => !sh[i] || !sh[i]!.size);
    if (unstated.length && rs.length > 1) res.risks.push({ kind: "description_unstated", ids: rs.map((r) => r.id), similarity: null });
    const parent = rs.map((_, i) => i);
    const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
    const sim: number[][] = rs.map(() => []);
    for (let i = 0; i < rs.length; i++) for (let j = i + 1; j < rs.length; j++) {
      if (!sh[i]?.size || !sh[j]?.size) continue;
      const s = (sim[i][j] = sim[j][i] = jaccard(sh[i]!, sh[j]!));
      if (s >= t) {
        parent[find(i)] = find(j);
        if (s < t + m) res.risks.push({ kind: "borderline_merge", ids: [rs[i].id, rs[j].id], similarity: round(s) });
      } else res.risks.push({ kind: "key_match_below_threshold", ids: [rs[i].id, rs[j].id], similarity: round(s) });
    }
    const comps = new Map<number, number[]>();
    rs.forEach((_, i) => { const root = find(i); comps.set(root, (comps.get(root) ?? []).concat(i)); });
    for (const idx of Array.from(comps.values())) {
      const members = idx.map((i) => rs[i]);
      for (let a = 0; a < idx.length; a++) for (let b = a + 1; b < idx.length; b++) {
        const s = sim[idx[a]][idx[b]];
        if (s !== undefined && s < t) res.risks.push({ kind: "transitive_chain", ids: [rs[idx[a]].id, rs[idx[b]].id], similarity: round(s) });
      }
      res.groups.push({
        canonicalVacancyId: canonicalVacancyId(k.employer, k.title, k.bucket, members),
        employer: k.employer, title: k.title, bucket: k.bucket, members: members.map((r) => r.id),
        locations: Array.from(new Set(members.map((r) => r.location).filter(str))),
        sources: Array.from(new Set(members.map((r) => r.source))),
      });
    }
  }
  res.groups.sort((a, b) => b.members.length - a.members.length || a.canonicalVacancyId.localeCompare(b.canonicalVacancyId));
  for (const r of res.risks) res.summary.risks[r.kind]++;
  Object.assign(res.summary, {
    rows: (rows as unknown[]).length, excluded: res.excluded.length, exactDuplicates: res.exactDuplicates.length, groups: res.groups.length,
    multiMemberGroups: res.groups.filter((g) => g.members.length > 1).length, largestGroup: res.groups[0]?.members.length ?? 0,
  });
  return res;
}

export function render(e: Evaluation, corpus: string): string {
  if (e.status !== "ok") return `invalid: ${e.reason}\n`;
  const s = e.summary;
  const lines = [
    `canonical vacancy evaluator (${e.policyVersion}) over ${corpus}`,
    `rows=${s.rows} excluded=${s.excluded} exact_duplicates=${s.exactDuplicates} groups=${s.groups} multi_member_groups=${s.multiMemberGroups} largest_group=${s.largestGroup}`,
    `collision risks: ${Object.keys(s.risks).map((k) => `${k}=${s.risks[k as RiskKind]}`).join(" ")}`,
    "largest groups:",
    ...e.groups.slice(0, 5).map((g) => `  ${g.members.length}  ${g.employer} | ${g.title} | ${g.bucket}  [${g.members.join(", ")}]  ${g.canonicalVacancyId.slice(0, 15)}`),
    "excluded:", ...e.excluded.map((x) => `  ${x.id}: ${x.reason}`),
    "collision risks:", ...e.risks.map((r) => `  ${r.kind} [${r.ids.join(", ")}]${r.similarity === null ? "" : ` sim=${r.similarity}`}`),
  ];
  return lines.join("\n") + "\n";
}

if (process.argv[1] && /canonical-vacancy-evaluator\.[cm]?[tj]s$/.test(process.argv[1])) {
  const corpus = process.argv[2] ?? path.join(__dirname, "fixtures", "canonical-vacancy-corpus.json");
  const data = JSON.parse(fs.readFileSync(corpus, "utf8"));
  process.stdout.write(render(evaluate(data.rows, DEFAULT_POLICY), path.relative(process.cwd(), corpus)));
}
