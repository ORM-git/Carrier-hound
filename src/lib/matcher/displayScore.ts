import { CandidateProfile } from "@/lib/resume/types";
import { computeFitDiagnostics, displayMatchScore, FitDiagnosticsResult, toFitInput } from "./scoring";

/**
 * The one function that decides whether a surface may print a match score, and which number it prints.
 *
 * Two surfaces need this: the /jobs feed card and the tracker badge. They differ in exactly one way, and it is a
 * parameter, not a second copy of the gates: the card holds the full job row and may fall back to a locally computed
 * fit score, while the tracker holds a tracked stub and may only print a server score. Everything else - the Free
 * gate, the ".f." revision requirement, the display clamp - is shared, so the two can never drift apart and print
 * different numbers for the same job.
 *
 * Free (owner, 28 Nov 09:12-09:13): only the server's non-paid-input score (revision tag ".f."), never a
 * browser-computed fit score and never a stale Pro score. Guests get null from the server, so they show none.
 */
/** A row a surface may print a score for: the fields toFitInput reads, plus the server's score and its revision tag. */
type ScoreableJob = Parameters<typeof toFitInput>[0] & { matchScore?: number | null; scoreRevision?: string | null };

export function jobMatchScore(
  job: ScoreableJob | null | undefined,
  candidate: CandidateProfile | null,
  isPro: boolean,
  signedIn: boolean,
  options: { allowLocalFit: boolean }
): number | null {
  if (!job) return null;
  const hasServerScore = typeof job.matchScore === "number" && !Number.isNaN(job.matchScore);

  if (!isPro) {
    if (!signedIn) return null;
    return hasServerScore && typeof job.scoreRevision === "string" && job.scoreRevision.includes(".f.")
      ? displayMatchScore(job, null)
      : null;
  }

  if (hasServerScore) return displayMatchScore(job, null);
  if (!options.allowLocalFit) return null;
  if (!candidate || !candidate.confirmedAt) return null;
  try {
    return displayMatchScore(job, computeFitDiagnostics(candidate, toFitInput(job)));
  } catch {
    return null;
  }
}

/**
 * The /jobs feed card's number. Owner decision, 12 Dec: a card never prints a number the sort did not use, so a row
 * without a server score shows no percentage instead of a locally computed estimate. The feed is ordered by the server
 * score, and the browser fit estimate is a different formula (computeFitDiagnostics vs computeRecommendedRankingScore),
 * which is how a card could sit below a lower-scored one. Printing nothing cannot drift that way, and a signed-in user
 * without a resume gets the add-a-resume prompt in its place.
 *
 * The detail view keeps its fit fallback: one job, no ordering for the number to disagree with.
 */
export function cardMatchScore(
  job: ScoreableJob | null | undefined,
  candidate: CandidateProfile | null,
  isPro: boolean,
  signedIn = true
): number | null {
  return jobMatchScore(job, candidate, isPro, signedIn, { allowLocalFit: false });
}
