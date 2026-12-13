/**
 * The ingest overlap guard's decision, as a function instead of shell inside a workflow.
 *
 * Why it moved: the guard was two loops of `gh api | jq` inside .github/workflows/ingest.yml, so its logic could
 * only ever be observed by watching a real fire decide. A guard that is only observed once works until the day it
 * does not. The decision is a pure function of the run list, so it belongs where a test can drive it.
 *
 * Two separate questions, because they mean different things:
 *  - ACTIVE: another run that has not completed, whatever its age, with an "Ingest Jobs" job executing right now.
 *    Only a job in progress writes to the database, so a merely queued run must not block a fire; and an
 *    in-progress job is capped by its own job timeout, so a hung run can delay the next fire but cannot stall
 *    ingestion.
 *  - RECENT: a run created inside the window that already finished its ingest work. Its work is this fire's work.
 */

export interface GuardJob {
  name: string;
  status: string;
  conclusion: string | null;
}

export interface GuardRun {
  id: number;
  status: string;
  conclusion: string | null;
  created_at: string;
  jobs: GuardJob[];
}

export interface GuardDecision {
  skip: boolean;
  /** Which question decided it, or why neither did. Always says something, so a log line is never a bare boolean. */
  reason: string;
}

const INGEST_JOB_PREFIX = 'Ingest Jobs';

const ingestJobs = (run: GuardRun): GuardJob[] => (run.jobs || []).filter((j) => j.name.startsWith(INGEST_JOB_PREFIX));

export function decideOverlap(
  runs: GuardRun[],
  opts: { runId: number; sinceIso: string; jobTimeoutMinutes?: number }
): GuardDecision {
  const others = (runs || []).filter((r) => Number(r.id) !== Number(opts.runId));

  for (const run of others) {
    if (run.status === 'completed') continue;
    const writing = ingestJobs(run).filter((j) => j.status === 'in_progress').length;
    if (writing > 0) {
      const cap = opts.jobTimeoutMinutes ?? 120;
      return {
        skip: true,
        reason: `run ${run.id} is writing right now (${writing} ingest job(s) in progress, created ${run.created_at}); `
          + `it is capped by its own ${cap}-minute job timeout, so this fire waits rather than overlapping it`,
      };
    }
  }

  for (const run of others) {
    if (run.conclusion !== 'success') continue;
    if (Date.parse(run.created_at) < Date.parse(opts.sinceIso)) continue;
    // A run whose own guard skipped its ingest jobs is green but did no work: it does not count.
    const done = ingestJobs(run).filter((j) => j.conclusion === 'success').length;
    if (done > 0) {
      return { skip: true, reason: `run ${run.id} finished ${done} ingest job(s) inside the window (created ${run.created_at})` };
    }
  }

  return { skip: false, reason: 'no run is writing now and none finished ingest work inside the window' };
}
