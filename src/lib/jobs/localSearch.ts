/**
 * The keyword test for the reader's own lists: saved, liked and applied.
 *
 * Those three lists are built in the page from the tracker, not from a server query, so the search box had nothing to
 * narrow them. Live walk, 23 Dec 2026, Pro on /jobs?tab=saved after a reload: the box held "videographer", the Active
 * row showed `Search: videographer` and the Current filters panel listed it as applied, while the Saved list still
 * showed the unfiltered records. A reader who searches their saved list, sees one card and concludes the other is gone
 * has been misled by us about their own record - which is why the search now narrows these lists rather than the page
 * pretending it does.
 *
 * Every word of the term must appear somewhere in the row's own text, case-insensitively. Deliberately simple: it is a
 * filter over a handful of rows the reader already knows, and it must never drop a row that visibly contains what they
 * typed.
 */
export function matchesSearchTerm(
  job: {
    title?: string | null;
    company?: string | null;
    location?: string | null;
    category?: string | null;
    skills?: unknown;
  },
  term: string
): boolean {
  const words = term.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const skills = Array.isArray(job.skills) ? job.skills.filter((s) => typeof s === "string").join(" ") : "";
  const haystack = [job.title, job.company, job.location, job.category, skills]
    .filter((part): part is string => typeof part === "string" && part.trim() !== "")
    .join(" ")
    .toLowerCase();
  return words.every((word) => haystack.includes(word));
}
