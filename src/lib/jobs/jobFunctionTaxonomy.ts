/**
 * The job-function vocabulary, and the counts that decorate it (23 Dec).
 *
 * The vocabulary is a DEFINITION: 19 categories, 85 sections, 288 pills, captured from the picker on 18 Dec and kept in
 * `data/jobright-job-function-taxonomy.json`. It is not derived from the corpus - a job carries one of these values
 * because the classifier assigned it - so it does not belong in a query, and serving it costs nothing.
 *
 * The counts ARE derived: how many live jobs sit under each section and pill. They change as jobs are posted and expire,
 * they are the reason the sheet can hide a dead end, and computing them is a count over the whole jobs table - measured
 * live 23 Dec at 9.2-9.8s on a cold colo, which is what a reader paid before this module existed.
 *
 * So the two are separated: this file serves the definition, and a snapshot row (refreshed on a schedule, read once per
 * cold colo) supplies the counts. When the snapshot is absent the tree is served without counts rather than with wrong
 * ones, and the sheet shows the full curated list - the pre-existing behaviour, minus the nine seconds.
 */
import taxonomyFile from "../../../data/jobright-job-function-taxonomy.json";

export type TaxonomyPill = { pill: string; jobs?: number };
export type TaxonomySection = { section: string; jobs?: number; pills: TaxonomyPill[] };
export type TaxonomyCategory = { category: string; jobs?: number; sections: TaxonomySection[] };

/** One row of the counts snapshot, exactly the shape `job_function_facet_counts` returns. */
export type FacetCountRow = { category: string | null; section: string | null; pill: string | null; jobs: number | string };

type TaxonomyFile = { source?: string; captured?: string; taxonomy?: Record<string, Record<string, string[]>> };

/** Where the vocabulary came from and when it was captured, so a reader of the payload can tell how old it is. */
export const TAXONOMY_PROVENANCE = (() => {
  const file = taxonomyFile as TaxonomyFile;
  return { source: file.source ?? "unknown", captured: file.captured ?? "unknown" };
})();

/** The curated tree with no counts: every category, every section, every pill. */
export function curatedTree(): TaxonomyCategory[] {
  const file = taxonomyFile as TaxonomyFile;
  const taxonomy = file.taxonomy ?? {};
  return Object.entries(taxonomy).map(([category, sections]) => ({
    category,
    sections: Object.entries(sections).map(([section, pills]) => ({
      section,
      pills: (pills ?? []).map((pill) => ({ pill })),
    })),
  }));
}

/**
 * The curated tree with counts attached.
 *
 * A section or pill with no jobs behind it is dropped, which is the rule the sheet already follows: a filter value that
 * matches nothing is a dead end, and offering one is worse than offering fewer. A category keeps its place only while it
 * has at least one section left.
 *
 * Counts that the tree does not know about are ignored rather than added: the vocabulary is the definition, and a row
 * carrying a category the definition does not contain is a classifier bug, not a new option to show.
 */
export function mergeCounts(base: TaxonomyCategory[], rows: FacetCountRow[]): TaxonomyCategory[] {
  const byCategory = new Map<string, Map<string, { noPillJobs: number | null; pills: Map<string, number> }>>();
  for (const row of rows) {
    if (!row?.category || !row.section) continue;
    const jobs = Number(row.jobs) || 0;
    let sections = byCategory.get(row.category);
    if (!sections) {
      sections = new Map();
      byCategory.set(row.category, sections);
    }
    let entry = sections.get(row.section);
    if (!entry) {
      entry = { noPillJobs: null, pills: new Map() };
      sections.set(row.section, entry);
    }
    if (row.pill) entry.pills.set(row.pill, jobs);
    else entry.noPillJobs = Math.max(entry.noPillJobs ?? 0, jobs);
  }

  const merged: TaxonomyCategory[] = [];
  for (const category of base) {
    const sections = byCategory.get(category.category);
    if (!sections) continue;
    const keptSections: TaxonomySection[] = [];
    for (const section of category.sections) {
      const counts = sections.get(section.section);
      if (!counts) continue;
      // Pills are ordered the way the live read orders them - most jobs first, then by name (23 Dec). The curated list
      // has its own order, and returning that instead made the sheet's pills jump between a cold colo and a snapshot
      // colo. The parity cell in the route's suite compares this tree against the live read field by field, and this
      // ordering was the only thing that differed when it was written.
      const pills = section.pills
        .map((pill) => ({ pill: pill.pill, jobs: counts.pills.get(pill.pill) ?? 0 }))
        .filter((pill) => pill.jobs > 0)
        .sort((a, b) => b.jobs - a.jobs || a.pill.localeCompare(b.pill));
      // The rows PARTITION a section: the null-pill row counts the jobs in it that carry no pill, and each pill row
      // counts the jobs that carry that pill. They never overlap and the null-pill row is never the section, so a
      // section's total is their sum. Measured on Academic Teaching 23 Dec: 3,278 with no pill + 6,493 K-12 Teaching +
      // 880 Higher Education Teaching = 10,651, which is the section's active rows exactly.
      //
      // Both wrong readings are pinned by cells: reading the null-pill row as the total understated every section that
      // has both by its pill sum, and reading the pills alone reported the three sections that arrive with no null-pill
      // row as empty (Product Marketing 439, VC/PE 13, Environmental Protection 5). MAX over the null-pill rows, because
      // a section can arrive with more than one of them and they are the same count.
      const sectionJobs = (counts.noPillJobs ?? 0) + [...counts.pills.values()].reduce((sum, n) => sum + n, 0);
      if (sectionJobs <= 0 && pills.length === 0) continue;
      keptSections.push({ section: section.section, jobs: sectionJobs, pills });
    }
    if (!keptSections.length) continue;
    merged.push({
      category: category.category,
      jobs: keptSections.reduce((sum, section) => sum + (section.jobs ?? 0), 0),
      sections: keptSections.sort((a, b) => (b.jobs ?? 0) - (a.jobs ?? 0) || a.section.localeCompare(b.section)),
    });
  }
  return merged.sort((a, b) => (b.jobs ?? 0) - (a.jobs ?? 0) || a.category.localeCompare(b.category));
}

/** Every category and section name the definition contains, for validating a caller's filter against the definition. */
/**
 * Every pill name the definition knows, as a set (24 Dec 2026).
 *
 * The parser needs it because a comma is two things at once in a filter value: the separator in a list, and part of a
 * name in "Machine Learning, Deep Learning". A parser that cannot tell them apart split the name and answered nothing,
 * or - worse - answered the page of a different pill: "Product Manager, B2B/SaaS", "Product Manager, Consumer
 * Software" and "Product Manager, Hardware/Robotics/IoT" all served the "Product Manager" page, measured live 24 Dec.
 * The set is built once and kept, because it is a definition and never changes at runtime.
 */
let pillNameSet: Set<string> | null = null;
export function knownPillNames(): Set<string> {
  if (pillNameSet) return pillNameSet;
  const out = new Set<string>();
  for (const category of curatedTree()) for (const section of category.sections) for (const pill of section.pills) out.add(pill.pill);
  pillNameSet = out;
  return out;
}

/**
 * The vocabulary by lowercase name, per level (25 Dec 2026).
 *
 * A filter value is a NAME in the definition, and the URL that carries it is typed by a person or copied from a
 * chat, so its case is not part of what it means. The database columns hold the definition's own spelling, and the
 * comparison against them is exact, so a lowercase name matched nothing: measured live on careermonke.com 25 Dec,
 * `/api/jobs/search?jobFunctionCategory=Healthcare` answered 19,443 bytes of jobs while `healthcare` and
 * `HEALTHCARE` each answered 200 with `{"jobs":[]}` and no error - a 64,301-row category rendering the empty
 * card because of the casing of a URL parameter.
 *
 * Per level, so a section can never be resolved to a category of the same name. A name the definition does not know
 * is left alone by the resolver: an unknown value is a different question (should it be refused by name?) and
 * silently rewriting it would answer a page nobody asked for.
 */
type CanonicalNameIndex = { categories: Map<string, string>; sections: Map<string, string>; pills: Map<string, string> };
let canonicalIndex: CanonicalNameIndex | null = null;
export function canonicalJobFunctionNames(): CanonicalNameIndex {
  if (canonicalIndex) return canonicalIndex;
  const categories = new Map<string, string>();
  const sections = new Map<string, string>();
  const pills = new Map<string, string>();
  for (const category of curatedTree()) {
    categories.set(category.category.toLowerCase(), category.category);
    for (const section of category.sections) {
      const sectionKey = section.section.toLowerCase();
      if (!sections.has(sectionKey)) sections.set(sectionKey, section.section);
      for (const pill of section.pills) {
        const pillKey = pill.pill.toLowerCase();
        if (!pills.has(pillKey)) pills.set(pillKey, pill.pill);
      }
    }
  }
  canonicalIndex = { categories, sections, pills };
  return canonicalIndex;
}

/** The definition's own spelling for a pill name, whatever case it arrived in. Null when the definition has no such pill. */
export function canonicalPillName(name: string): string | null {
  const key = name.trim().replace(/\s+/g, " ").toLowerCase();
  return canonicalJobFunctionNames().pills.get(key) ?? null;
}

export function knownNames(base: TaxonomyCategory[]): { categories: Set<string>; sections: Set<string> } {
  const categories = new Set<string>();
  const sections = new Set<string>();
  for (const category of base) {
    categories.add(category.category);
    for (const section of category.sections) sections.add(section.section);
  }
  return { categories, sections };
}
