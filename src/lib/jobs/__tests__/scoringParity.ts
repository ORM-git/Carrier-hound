/**
 * The scorer parity harness (24 Dec 2026).
 *
 * WHY THIS EXISTS: the durable fix for the cold feed is to rank the pool in Postgres, so a cold read stops moving 500 rows
 * to build a 25-row page. That means a SQL implementation of `scoreJobRecommendation`, and a near-faithful port silently
 * reorders every reader's feed - nobody reports it, the reader just sees a worse list. So the port does not start until
 * this harness can prove it.
 *
 * THREE PIECES, in the order they were built:
 *   1. a frozen corpus and reader fixture, with the edge cases enumerated rather than stumbled into;
 *   2. `recordGolden` - run the TypeScript scorer over that fixture and keep the result;
 *   3. `diffAgainst` - take rows in the same shape from any other implementation and report the first difference.
 *
 * THE TOLERANCE IS ZERO. A feed reorders on one point, and "different but equal" is the failure nobody reports. If a
 * genuine one-point difference turns out to be unavoidable in the port, that becomes a finding with a number and a
 * reason - not a tolerance set in advance to make it pass.
 *
 * ORDER IS COMPARED, NOT JUST SCORES. Two readers with equal scores and a different tie-break see different lists, so a
 * comparator that only checks the numbers would pass a feed that had been reordered. The order compared here is the
 * scorer's own: score descending, then the row order the fixture declares, which is the order the feed falls back to.
 */

import jobsFixture from "./fixtures/scoring-parity/jobs.json";
import readersFixture from "./fixtures/scoring-parity/readers.json";

export type ParityJob = { id: string; why: string; row: Record<string, any> };
export type ParityReader = { id: string; why: string; answers: Record<string, any> };

export const PARITY_JOBS = jobsFixture as ParityJob[];
export const PARITY_READERS = readersFixture as ParityReader[];

/** One row of the recorded answer, for one reader. */
export interface ScoredRow {
  jobId: string;
  /** null when the scorer declines to score this reader at all (no resume signals). */
  score: number | null;
  ineligible: boolean;
  breakdown: Record<string, any>;
  reasons: string[];
}

/** What one reader's whole list looked like. */
export interface ReaderResult {
  readerId: string;
  rows: ScoredRow[];
}

type Scorer = (job: any, answers: any, now?: number) => any;

/**
 * A fixed clock, so a golden recorded today still matches tomorrow. Recency is part of the score, so a scorer run at
 * `Date.now()` would drift by itself and every comparison would be a false failure.
 */
export const PARITY_NOW = Date.parse("2026-12-24T00:00:00.000Z");

/** The order the feed serves: score descending, then the fixture's own order for ties. */
function orderedRows(rows: ScoredRow[]): ScoredRow[] {
  return [...rows].sort((a, b) => {
    const as = a.score ?? Number.NEGATIVE_INFINITY;
    const bs = b.score ?? Number.NEGATIVE_INFINITY;
    if (bs !== as) return bs - as;
    return PARITY_JOBS.findIndex((j) => j.id === a.jobId) - PARITY_JOBS.findIndex((j) => j.id === b.jobId);
  });
}

/**
 * Run any implementation of the scorer over the fixture and return one ordered list per reader.
 *
 * `scoreOf` exists because the two implementations do not have to return the same envelope: the live scorer returns
 * `{ score, breakdown, reasons, ineligible }`, and a SQL row will arrive as a flat object. Callers adapt; the harness
 * compares what the feed actually depends on - the number, the eligibility flag and the order.
 */
export function runFixture(
  score: Scorer,
  scoreOf: (result: any) => { score: number | null; ineligible?: boolean; breakdown?: any; reasons?: any },
): ReaderResult[] {
  return PARITY_READERS.map((reader) => {
    const rows: ScoredRow[] = PARITY_JOBS.map((job) => {
      const result = score(job.row, reader.answers, PARITY_NOW);
      const picked = scoreOf(result);
      return {
        jobId: job.id,
        score: picked.score,
        ineligible: Boolean(picked.ineligible),
        breakdown: picked.breakdown ?? {},
        reasons: Array.isArray(picked.reasons) ? picked.reasons : [],
      };
    });
    return { readerId: reader.id, rows: orderedRows(rows) };
  });
}

/** The live scorer's own envelope. */
export function liveScoreOf(result: any): { score: number | null; ineligible?: boolean; breakdown?: any; reasons?: any } {
  if (!result) return { score: null };
  return {
    score: typeof result.score === "number" ? result.score : null,
    ineligible: result.ineligible,
    breakdown: result.breakdown,
    reasons: result.reasons,
  };
}

/** A difference the harness found, in the terms a reviewer needs: which reader, which row, what each side said. */
export interface ParityDiff {
  readerId: string;
  kind: "order" | "score" | "eligibility" | "breakdown";
  detail: string;
}

/**
 * Compare a candidate result against the golden, and report EVERY difference rather than the first.
 *
 * Every difference, because the point of the harness is to learn the shape of the disagreement: one row a point apart is
 * a rounding question, forty rows reordered is a different scorer.
 */
export function diffAgainst(golden: ReaderResult[], candidate: ReaderResult[]): ParityDiff[] {
  const diffs: ParityDiff[] = [];
  const byReader = new Map(candidate.map((r) => [r.readerId, r]));

  for (const gold of golden) {
    const cand = byReader.get(gold.readerId);
    if (!cand) {
      diffs.push({ readerId: gold.readerId, kind: "order", detail: "the candidate produced no list for this reader" });
      continue;
    }

    const goldOrder = gold.rows.map((r) => r.jobId);
    const candOrder = cand.rows.map((r) => r.jobId);
    if (goldOrder.join("|") !== candOrder.join("|")) {
      const firstDiff = goldOrder.findIndex((id, i) => id !== candOrder[i]);
      diffs.push({
        readerId: gold.readerId,
        kind: "order",
        detail: `position ${firstDiff}: golden has ${goldOrder[firstDiff]}, candidate has ${candOrder[firstDiff]}`,
      });
    }

    const candRows = new Map(cand.rows.map((r) => [r.jobId, r]));
    for (const g of gold.rows) {
      const c = candRows.get(g.jobId);
      if (!c) {
        diffs.push({ readerId: gold.readerId, kind: "score", detail: `${g.jobId} is missing from the candidate` });
        continue;
      }
      if (g.score !== c.score) {
        diffs.push({ readerId: gold.readerId, kind: "score", detail: `${g.jobId}: golden ${g.score}, candidate ${c.score}` });
      }
      if (g.ineligible !== c.ineligible) {
        diffs.push({
          readerId: gold.readerId,
          kind: "eligibility",
          detail: `${g.jobId}: golden ${g.ineligible}, candidate ${c.ineligible}`,
        });
      }
      const goldBreakdown = JSON.stringify(g.breakdown);
      const candBreakdown = JSON.stringify(c.breakdown);
      if (goldBreakdown !== candBreakdown) {
        diffs.push({ readerId: gold.readerId, kind: "breakdown", detail: `${g.jobId}: breakdown differs` });
      }
    }
  }
  return diffs;
}
