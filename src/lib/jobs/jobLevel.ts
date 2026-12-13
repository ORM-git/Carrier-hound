/**
 * The one title-to-level label, for the card and the job detail.
 *
 * Two copies existed and they disagreed on the case that matters: the jobs page returned "" for a title that
 * carries no level keyword, while the detail page returned "Mid-Senior" and also knew "Intern". So
 * the same job listed five facts on the detail and four on the card, with the card's level chip drawn blank
 * (owner report, 12 Dec: "5 andar but bahar 4").
 *
 * The default is "Mid-Senior" because that is this app's existing bucket for "none of the above":
 * src/lib/jobs/experienceLevels.ts classifies the same titles as mid with the same priority. A title that
 * states nothing is mid here, not blank on one surface and mid on the other.
 *
 * Title heuristic only. It never reads the job's own seniority fields, because the sources do not set them
 * consistently; when that changes, this is the one place to change.
 *
 * Owner, 13 Dec: "Account Director, Digital Natives" drew "Mid-Senior" because this function had no
 * director bucket while experienceLevels.ts already classified the same title as director (isDirectorTitle).
 * The bucket is shared now, so a director title reads the same here as it does in the Level facet.
 */
import { isDirectorTitle } from "./experienceLevels";

export function inferJobLevel(title: string): string {
  const t = (title || "").toLowerCase();
  // Before senior/lead/associate: a Senior Director is a director, and an Associate Director is not entry.
  if (isDirectorTitle(title)) return "Director";
  if (t.includes("staff") || t.includes("principal") || t.includes("lead")) return "Staff";
  if (t.includes("senior") || t.includes("sr.")) return "Senior";
  if (t.includes("junior") || t.includes("entry") || t.includes("associate")) return "Entry";
  if (t.includes("intern")) return "Intern";
  return "Mid-Senior";
}
