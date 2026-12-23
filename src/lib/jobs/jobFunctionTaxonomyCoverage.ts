/**
 * Does the curated job-function vocabulary still name every function the live corpus carries? (23 Dec 2026)
 *
 * The sheet is built from a curated definition (data/jobright-job-function-taxonomy.json, captured 18 Dec) while the
 * feed filters on values the classifier assigns to live jobs. The two drift: a pill the classifier starts assigning
 * after a capture exists on jobs and cannot be selected, so those jobs are unreachable through the job-function filter
 * and the option silently disappears from the sheet. That is the deny, and it is the one thing that must be measured
 * before a definition-backed sheet replaces a corpus-derived one.
 *
 * The levels matter, and they are not interchangeable. jobs_matching_job_function_filter matches a pill on the job's own
 * job_function_category, never on the section, and matches the section as a separate predicate. So the level that
 * decides whether a job is reachable is category+pill; a pill curated under a different SECTION is still matched by the
 * pill alone and by the section alone, and is a sheet-shape difference rather than a deny.
 *
 * Counts come from public.job_function_facet_counts(null, null), whose null-pill row for a section is that section's
 * total (including rows that carry no pill).
 *
 * One count reads two ways, so both are stated rather than left to be discovered: `live.pills` counts distinct
 * category+pill pairs (the level a pill filter matches on, and the level a deny is judged at), while the count rows
 * also place some of those pills under more than one section. On 23 Dec 2026 that was 248 pairs against 260
 * placements, and the gap is not a discrepancy - it is the same pills, curated once and assigned to several sections.
 */
export interface CoverageCountRow {
  category: string | null;
  section: string | null;
  pill: string | null;
  jobs: number | string;
}

export type CoverageLevel = "category" | "section" | "pill";

export interface CoverageDeny {
  level: CoverageLevel;
  category: string;
  section: string | null;
  pill: string | null;
  jobs: number;
}

export interface CoverageReport {
  live: { categories: number; sections: number; pills: number; jobs: number };
  denies: Record<CoverageLevel, CoverageDeny[]>;
  deniedJobs: Record<CoverageLevel, number>;
  deadEnds: { sections: string[]; pills: string[] };
}

const key = (...parts: Array<string | null>) => parts.map((p) => String(p ?? "").trim().toLowerCase()).join("\u0000");
const jobsOf = (value: number | string | null | undefined): number => {
  const n = typeof value === "string" ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) ? n : 0;
};

export function compareTaxonomyCoverage(
  curated: Record<string, Record<string, string[]>>,
  rows: CoverageCountRow[],
): CoverageReport {
  const curatedCategories = new Set<string>();
  const curatedSections = new Set<string>();
  const curatedPills = new Set<string>();
  for (const [category, sections] of Object.entries(curated || {})) {
    curatedCategories.add(key(category));
    for (const [section, pills] of Object.entries(sections || {})) {
      curatedSections.add(key(category, section));
      for (const pill of pills || []) curatedPills.add(key(category, pill));
    }
  }

  const liveCategories = new Set<string>();
  const liveSections = new Set<string>();
  const livePills = new Set<string>();
  const sectionTotals = new Map<string, { category: string; jobs: number }>();
  const denies: Record<CoverageLevel, CoverageDeny[]> = { category: [], section: [], pill: [] };
  let corpusJobs = 0;

  for (const row of rows || []) {
    const category = String(row?.category ?? "").trim();
    const section = String(row?.section ?? "").trim();
    const pill = row?.pill === null || row?.pill === undefined ? null : String(row.pill).trim() || null;
    const jobs = jobsOf(row?.jobs);
    if (!category || !section) continue;
    liveCategories.add(key(category));
    liveSections.add(key(category, section));
    if (pill === null) {
      // The section's total, which already includes the rows that carry no pill: the corpus denominator and the
      // section-level deny are both read off these rows, so nothing is counted twice.
      sectionTotals.set(key(category, section), { category, jobs });
      corpusJobs += jobs;
      if (!curatedSections.has(key(category, section))) {
        denies.section.push({ level: "section", category, section, pill: null, jobs });
      }
    } else {
      livePills.add(key(category, pill));
      if (!curatedPills.has(key(category, pill))) {
        denies.pill.push({ level: "pill", category, section, pill, jobs });
      }
    }
  }

  // A category is denied when it is not in the definition at all, and it is charged its own sections' totals so the
  // number is jobs a reader cannot reach rather than a count of sections.
  for (const total of sectionTotals.values()) {
    if (curatedCategories.has(key(total.category))) continue;
    const existing = denies.category.find((d) => key(d.category) === key(total.category));
    if (existing) existing.jobs += total.jobs;
    else denies.category.push({ level: "category", category: total.category, section: null, pill: null, jobs: total.jobs });
  }

  const sum = (list: CoverageDeny[]) => list.reduce((total, d) => total + d.jobs, 0);
  const deadEndSections = Array.from(curatedSections).filter((k) => !liveSections.has(k));
  const deadEndPills = Array.from(curatedPills).filter((k) => !livePills.has(k));

  return {
    live: { categories: liveCategories.size, sections: liveSections.size, pills: livePills.size, jobs: corpusJobs },
    denies,
    deniedJobs: { category: sum(denies.category), section: sum(denies.section), pill: sum(denies.pill) },
    deadEnds: { sections: deadEndSections, pills: deadEndPills },
  };
}
