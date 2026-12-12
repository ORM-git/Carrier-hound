/**
 * The one title-to-level label, for the card and the job detail.
 *
 * Two copies existed and they disagreed on the case that matters: the jobs page returned "" for a title that
 * carries no level keyword, while the detail page returned "Mid-Senior Level" and also knew "Internship". So
 * the same job listed five facts on the detail and four on the card, with the card's level chip drawn blank
 * (owner report, 12 Dec: "5 andar but bahar 4").
 *
 * The default is "Mid-Senior Level" because that is this app's existing bucket for "none of the above":
 * src/lib/jobs/experienceLevels.ts classifies the same titles as mid with the same priority. A title that
 * states nothing is mid here, not blank on one surface and mid on the other.
 *
 * Title heuristic only. It never reads the job's own seniority fields, because the sources do not set them
 * consistently; when that changes, this is the one place to change.
 */
export function inferJobLevel(title: string): string {
  const t = (title || "").toLowerCase();
  if (t.includes("staff") || t.includes("principal") || t.includes("lead")) return "Staff / Lead";
  if (t.includes("senior") || t.includes("sr.")) return "Senior Level";
  if (t.includes("junior") || t.includes("entry") || t.includes("associate")) return "Entry Level";
  if (t.includes("intern")) return "Internship";
  return "Mid-Senior Level";
}
