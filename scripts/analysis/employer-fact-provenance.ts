/**
 * Employer facts provenance evaluator (86-list row 30). OFFLINE and UNWIRED: reads fixtures, writes nothing.
 * Design note: docs/employer-fact-provenance.md.
 *
 *   npx tsx scripts/analysis/employer-fact-provenance.ts
 *
 * Two corpora:
 *   1. Today's extractor (src/lib/company-profile/enrichment.ts) run over scripts/fixtures/company-profile/official-pages.json,
 *      converted to provenance records exactly as it stores them (source_url, source_kind, retrieved_at; no source field).
 *   2. scripts/analysis/fixtures/employer-fact-provenance-corpus.json (SYNTHETIC): complete, missing and dangling cases.
 * For every fact: a provenance record must exist, name a source field the extractors really read (SOURCE_FIELDS), and,
 * when the source snapshot is supplied, that field must exist in it and state the fact's value. Nothing is guessed.
 */
import fs from "node:fs";
import path from "node:path";
import { extractOfficialCompanyPage } from "../../src/lib/company-profile/enrichment";

/** Real source fields per fact key, as read by the extractors today (enrichment.ts JSON-LD, wikidata.ts properties). */
export const SOURCE_FIELDS: Record<string, string[]> = {
  overview: ["jsonld:Organization.description", "html:meta[name=description]"],
  website: ["jsonld:Organization.url", "wikidata:P856"],
  headquarters: ["jsonld:Organization.headquarters", "wikidata:P159"],
  founded_year: ["jsonld:Organization.foundingDate", "wikidata:P571"],
  employee_count_range: ["jsonld:Organization.numberOfEmployees", "wikidata:P1128"],
  linkedin_url: ["jsonld:Organization.sameAs", "wikidata:P4264"],
  twitter_url: ["jsonld:Organization.sameAs", "wikidata:P2002"],
  // No extractor reads an industry field: companies.category is derived by regex (scripts/scraper/enrichment.py), not stated.
  industry: [],
};

export interface Provenance { factKey: string; sourceField?: string | null; sourceUrl?: string | null; sourceKind?: string | null; retrievedAt?: string | null }
export interface Employer {
  employerId: string;
  facts: Record<string, { value: string }>;
  provenance: Provenance[];
  /** Parsed JSON-LD objects (and the meta description) of the page named by sourceUrl, when the snapshot is in the repo. */
  snapshot?: { url: string; jsonld: Array<Record<string, unknown>>; metaDescription?: string | null } | null;
}
export const FLAGS = [
  "missing_provenance", "incomplete_provenance", "no_source_field", "unregistered_fact_key", "dangling_source_field",
  "source_field_not_in_snapshot", "value_not_stated_by_source", "orphan_provenance",
] as const;
export type Flag = (typeof FLAGS)[number];
export interface Finding { employerId: string; factKey: string; flag: Flag; reason: string }
export interface Report { facts: number; verified: number; snapshotChecked: number; findings: Finding[]; counts: Record<Flag, number> }

const str = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
// URLs compare as parsed hrefs ("https://a.com" == "https://a.com/"): the extractor normalizes, it does not invent.
const norm = (s: string) => {
  const t = s.normalize("NFKC").trim();
  if (/^https?:\/\//i.test(t)) try { return new URL(t).href.toLowerCase(); } catch { /* fall through to text */ }
  return t.toLowerCase().replace(/\s+/g, " ");
};

/** The value a snapshot states for a registered jsonld/html field, or undefined when the field is absent. */
export function resolveSnapshotField(snapshot: NonNullable<Employer["snapshot"]>, field: string): string[] | undefined {
  if (field === "html:meta[name=description]") return str(snapshot.metaDescription) ? [snapshot.metaDescription] : undefined;
  const m = field.match(/^jsonld:Organization\.(\w+)$/);
  if (!m) return undefined;
  const org = snapshot.jsonld.find((o) => [].concat(o["@type"] as never).includes("Organization" as never));
  const v = org?.[m[1]];
  if (v === undefined || v === null || v === "") return undefined;
  if (Array.isArray(v)) return v.filter(str);
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    if (typeof o.value === "number") return [String(o.value)];
    return [Object.keys(o).filter((k) => !k.startsWith("@")).map((k) => o[k]).filter(str).join(", ")];
  }
  return [String(v)];
}

export function evaluate(employers: Employer[]): Report {
  const r: Report = { facts: 0, verified: 0, snapshotChecked: 0, findings: [], counts: Object.fromEntries(FLAGS.map((f) => [f, 0])) as Record<Flag, number> };
  const flag = (employerId: string, factKey: string, f: Flag, reason: string) => { r.findings.push({ employerId, factKey, flag: f, reason }); r.counts[f]++; };
  for (const e of employers) {
    for (const p of e.provenance) if (!e.facts[p.factKey]) flag(e.employerId, p.factKey, "orphan_provenance", "provenance names a fact the employer does not have");
    for (const [key, fact] of Object.entries(e.facts)) {
      r.facts++;
      const before = r.findings.length;
      const p = e.provenance.find((x) => x.factKey === key);
      if (!(key in SOURCE_FIELDS)) flag(e.employerId, key, "unregistered_fact_key", `no extractor defines fact "${key}"`);
      if (!p) { flag(e.employerId, key, "missing_provenance", "no provenance record"); continue; }
      const gaps = (["sourceUrl", "sourceKind", "retrievedAt"] as const).filter((k) => !str(p[k]));
      if (gaps.length) flag(e.employerId, key, "incomplete_provenance", `missing ${gaps.join(", ")}`);
      if (!str(p.sourceField)) flag(e.employerId, key, "no_source_field", "provenance names no source field (page-level only)");
      else if (!(SOURCE_FIELDS[key] ?? []).includes(p.sourceField)) {
        flag(e.employerId, key, "dangling_source_field", (SOURCE_FIELDS[key] ?? []).length ? `"${p.sourceField}" is not a field any extractor reads for ${key}` : `no source field exists for ${key} in this repo`);
      } else if (e.snapshot && e.snapshot.url === p.sourceUrl && !p.sourceField.startsWith("wikidata:")) {
        r.snapshotChecked++;
        const stated = resolveSnapshotField(e.snapshot, p.sourceField);
        if (stated === undefined) flag(e.employerId, key, "source_field_not_in_snapshot", `${p.sourceField} is absent from ${p.sourceUrl}`);
        else if (!stated.some((s) => norm(s) === norm(fact.value) || (key === "founded_year" && norm(s).startsWith(norm(fact.value)))))
          flag(e.employerId, key, "value_not_stated_by_source", `source states ${JSON.stringify(stated)}, fact is ${JSON.stringify(fact.value)}`);
      }
      if (r.findings.length === before) r.verified++;
    }
  }
  return r;
}

/** Corpus 1: today's extractor over the official-pages fixture, provenance as it would be stored. */
export function extractorCorpus(root: string, retrievedAt = "2026-11-22T10:00:00Z"): Employer[] {
  const pages = JSON.parse(fs.readFileSync(path.join(root, "scripts/fixtures/company-profile/official-pages.json"), "utf8"));
  return Object.entries(pages).map(([id, pg]: [string, any]) => {
    const out = extractOfficialCompanyPage({ ...pg, retrievedAt, atsBoards: [{ ats_type: "greenhouse", slug: "affirm" }] });
    const facts = Object.fromEntries(Object.entries(out.facts).map(([k, f]) => [k, { value: f!.value }]));
    const provenance = Object.entries(out.facts).map(([k, f]) => ({ factKey: k, sourceField: null, sourceUrl: f!.sourceUrl, sourceKind: f!.sourceKind, retrievedAt: f!.retrievedAt }));
    return { employerId: `official-pages:${id}`, facts, provenance };
  });
}

if (process.argv[1] && /employer-fact-provenance\.[cm]?[tj]s$/.test(process.argv[1])) {
  const root = path.resolve(__dirname, "..", "..");
  const synthetic: Employer[] = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "employer-fact-provenance-corpus.json"), "utf8")).employers;
  for (const [name, corpus] of [["extractor over official-pages.json", extractorCorpus(root)], ["synthetic corpus", synthetic]] as const) {
    const r = evaluate(corpus);
    process.stdout.write(`${name}: employers=${corpus.length} facts=${r.facts} verified=${r.verified} snapshot_checked=${r.snapshotChecked}\n`);
    for (const f of FLAGS) process.stdout.write(`  ${f}=${r.counts[f]}\n`);
    for (const x of r.findings) process.stdout.write(`    ${x.employerId} ${x.factKey}: ${x.flag} (${x.reason})\n`);
  }
}
