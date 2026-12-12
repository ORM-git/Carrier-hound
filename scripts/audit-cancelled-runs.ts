/**
 * Record every workflow run that ended `cancelled`, with the timestamps that say when and the job-level detail
 * that says how. Read-only: it never cancels, retries, re-runs or edits anything.
 *
 * Why it exists: three ingest fires were cancelled from outside their workflow on 12 Dec 2026 (05:17Z at 05:49,
 * 02:02Z, and the last schedule run on 11 Dec) with `cancel-in-progress: false` set, so the workflow did not
 * cancel itself. Nothing in this repo calls a cancel API. The signature of a run-level cancel is every queued and
 * running job flipping to `cancelled` within the same second, which is what `cancelled_at` below measures.
 *
 * Run: GITHUB_TOKEN=... npx tsx scripts/audit-cancelled-runs.ts [--pages N] [--append FILE] [--json]
 */
import { appendFileSync } from 'node:fs';

const API = 'https://api.github.com';
const REPO = process.env.GITHUB_REPOSITORY || 'ORM-git/Carrier-hound';

export interface CancelledRun {
  id: number;
  name: string;
  event: string;
  head_branch: string | null;
  created_at: string;
  run_started_at: string | null;
  updated_at: string;
  /** Latest `completed_at` among the jobs that ended cancelled: a run-level cancel puts them in one second. */
  cancelled_at: string | null;
  jobs_cancelled: number;
  jobs_completed: number;
  /** True when every cancelled job finished inside the same second - the signature of a cancel from outside. */
  cancelled_in_one_second: boolean;
}

/** The part of a run + its jobs this audit cares about. Pure, so it is testable without the network. */
export function summarizeCancelledRun(run: any, jobs: any[]): CancelledRun {
  const cancelled = jobs.filter((j) => j.conclusion === 'cancelled');
  const completed = jobs.filter((j) => j.conclusion && j.conclusion !== 'cancelled');
  const times = cancelled.map((j) => j.completed_at).filter(Boolean) as string[];
  const seconds = new Set(times.map((t) => String(t).slice(0, 19)));
  return {
    id: run.id,
    name: run.name,
    event: run.event,
    head_branch: run.head_branch ?? null,
    created_at: run.created_at,
    run_started_at: run.run_started_at ?? null,
    updated_at: run.updated_at,
    cancelled_at: times.sort().at(-1) ?? null,
    jobs_cancelled: cancelled.length,
    jobs_completed: completed.length,
    cancelled_in_one_second: times.length > 0 && seconds.size === 1,
  };
}

async function gh(path: string, token: string): Promise<any> {
  const res = await fetch(`${API}${path}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' },
  });
  if (!res.ok) throw new Error(`${path} -> HTTP ${res.status}`);
  return res.json();
}

async function main() {
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  if (!token) {
    console.error('GITHUB_TOKEN is required. This script only reads.');
    process.exit(2);
  }
  const args = process.argv.slice(2);
  const pages = Number(args[args.indexOf('--pages') + 1]) || 3;
  const appendAt = args.includes('--append') ? args[args.indexOf('--append') + 1] : null;
  const asJson = args.includes('--json');

  const runs: any[] = [];
  for (let page = 1; page <= pages; page++) {
    const batch = await gh(`/repos/${REPO}/actions/runs?per_page=100&page=${page}`, token);
    runs.push(...(batch.workflow_runs || []));
  }

  const cancelled = runs.filter((r) => r.conclusion === 'cancelled');
  const records: CancelledRun[] = [];
  for (const run of cancelled) {
    const { jobs = [] } = await gh(`/repos/${REPO}/actions/runs/${run.id}/jobs?per_page=100`, token);
    records.push(summarizeCancelledRun(run, jobs));
  }
  records.sort((a, b) => (a.cancelled_at || a.updated_at).localeCompare(b.cancelled_at || b.updated_at));

  if (appendAt) {
    // One JSON object per line: append-only, so the file is a history rather than a snapshot.
    const lines = records.map((r) => JSON.stringify(r)).join('\n');
    appendFileSync(appendAt, lines ? `${lines}\n` : '', 'utf8');
  }

  if (asJson) {
    console.log(JSON.stringify(records, null, 2));
    return;
  }
  console.log(`${records.length} cancelled run(s) in the last ${pages * 100} runs of ${REPO}`);
  for (const r of records) {
    const signature = r.cancelled_in_one_second ? ' [all cancelled in one second]' : '';
    console.log(
      `${r.cancelled_at || r.updated_at}  ${r.name}  ${r.event}  created ${r.created_at}  ` +
        `jobs cancelled ${r.jobs_cancelled} / completed ${r.jobs_completed}${signature}  id ${r.id}`
    );
  }
}

if (process.argv[1] && process.argv[1].endsWith('audit-cancelled-runs.ts')) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
