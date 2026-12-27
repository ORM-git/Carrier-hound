/**
 * The cleanup workflow's live path must be unreachable from a scheduled fire.
 *
 * Why this exists (21 Dec 2026): on 20 Dec a dispatch meant to be a dry run went live, because the dialog's
 * dry_run control was a boolean checkbox that submitted both values and GitHub took the first one. The run was
 * cancelled about twenty seconds in, after 23 jobs out of 752,784 had been expired. A boolean cannot carry that
 * decision, and a condition inside the same step that also runs live can be flipped by one careless edit.
 *
 * So the workflow has two jobs. `dry-run` is the only job a scheduled fire can reach, and it writes `--dry` into
 * its own command with no conditional around it. `live` requires a workflow_dispatch, mode=live and a typed
 * confirm phrase, none of which a schedule carries.
 *
 * This cell reads .github/workflows/ingest-cleanup-cron.yml as shipped and fails if any step that can reach
 * scripts/ingest.ts without --dry sits in a job a scheduled fire could reach. It parses the file rather than
 * re-stating the rule, so deleting the guard turns it red.
 *
 * Run: npx tsx scripts/test-cleanup-workflow-live-guard.ts
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

const WORKFLOW = path.join(process.cwd(), '.github/workflows/ingest-cleanup-cron.yml');
const CONFIRM_PHRASE = 'RUN CLEANUP LIVE';

let passed = 0;
const failures: string[] = [];
function check(name: string, ok: boolean, detail = '') {
  if (ok) {
    passed++;
    console.log(`PASS ${name}`);
  } else {
    failures.push(`${name}${detail ? ` - ${detail}` : ''}`);
    console.log(`FAIL ${name}${detail ? ` - ${detail}` : ''}`);
  }
}

type Job = { id: string; ifLine: string | null; runBlocks: string[] };

const text = readFileSync(WORKFLOW, 'utf8');
const lines = text.split('\n');

function topLevelBlock(key: string): string {
  const start = lines.findIndex((l) => l === `${key}:`);
  if (start < 0) return '';
  const out: string[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    const l = lines[i];
    if (l.length && !l.startsWith(' ') && !l.startsWith('#')) break;
    out.push(l);
  }
  return out.join('\n');
}

function parseJobs(): Job[] {
  const jobs: Job[] = [];
  const start = lines.findIndex((l) => l === 'jobs:');
  if (start < 0) return jobs;
  let current: Job | null = null;
  let inRun = false;
  let runIndent = 0;
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i];
    const jobMatch = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line);
    if (jobMatch) {
      if (current) jobs.push(current);
      current = { id: jobMatch[1], ifLine: null, runBlocks: [] };
      inRun = false;
      continue;
    }
    if (!current) continue;
    const ifMatch = /^ {4}if:\s*(.+)$/.exec(line);
    if (ifMatch) { current.ifLine = ifMatch[1].trim(); continue; }
    const runMatch = /^(\s+)run:\s*\|\s*$/.exec(line);
    if (runMatch) {
      inRun = true;
      runIndent = runMatch[1].length;
      current.runBlocks.push('');
      continue;
    }
    if (inRun) {
      const indent = line.length - line.trimStart().length;
      if (line.trim() === '' || indent > runIndent) {
        current.runBlocks[current.runBlocks.length - 1] += `${line}\n`;
        continue;
      }
      inRun = false;
    }
  }
  if (current) jobs.push(current);
  return jobs;
}

const onBlock = topLevelBlock('on');
const jobs = parseJobs();
const ingestSteps: Array<{ job: Job; liveCapable: boolean; block: string }> = [];
for (const job of jobs) {
  for (const block of job.runBlocks) {
    // Comments are stripped before the test: a run block that merely mentions --dry in a comment is not a dry run,
    // and a guard that reads comments can be defeated by deleting the flag and keeping the sentence.
    const code = block
      .split('\n')
      .filter((l) => !l.trim().startsWith('#'))
      .join('\n');
    if (!code.includes('scripts/ingest.ts')) continue;
    ingestSteps.push({ job, liveCapable: !/--dry(?=["'\s]|$)/.test(code), block });
  }
}

check('the workflow file parses and has a schedule', /^\s*schedule:/m.test(onBlock));
check('the workflow has a workflow_dispatch trigger', /^\s*workflow_dispatch:/m.test(onBlock));
check('at least one step reaches scripts/ingest.ts', ingestSteps.length > 0, `found ${ingestSteps.length}`);
check(
  'the confirm input is a string, not a boolean',
  /confirm:[\s\S]{0,200}?type:\s*string/.test(onBlock),
  'a boolean is what the 20 Dec dispatch trap exploited',
);
check('the mode input defaults to dry', /mode:[\s\S]{0,200}?default:\s*dry/.test(onBlock));
check('the live path names the typed confirm phrase', text.includes(CONFIRM_PHRASE));

for (const step of ingestSteps.filter((s) => s.liveCapable)) {
  const cond = step.job.ifLine ?? '';
  check(
    `job "${step.job.id}": a live-capable ingest step requires a workflow_dispatch`,
    cond.includes("github.event_name == 'workflow_dispatch'") || cond.includes('github.event_name == "workflow_dispatch"'),
    `if: ${cond || '(none)'}`,
  );
  check(
    `job "${step.job.id}": a live-capable ingest step requires the typed confirm phrase`,
    cond.includes(`inputs.confirm == '${CONFIRM_PHRASE}'`) || cond.includes(`inputs.confirm == "${CONFIRM_PHRASE}"`),
    `if: ${cond || '(none)'}`,
  );
  check(
    `job "${step.job.id}": a live-capable ingest step does not also allow a schedule`,
    !cond.includes("github.event_name == 'schedule'") && !cond.includes('github.event_name == "schedule"'),
    `if: ${cond || '(none)'}`,
  );
}

// A job with no `if:` runs on every event, so a live dispatch would start it as well as the live job. Two cleanup
// runs against one database is not the shape this file wants, and the dry job exists to be the scheduled path.
for (const job of jobs) {
  const hasIngest = ingestSteps.some((s) => s.job.id === job.id);
  if (!hasIngest) continue;
  check(
    `job "${job.id}" states the events it runs on`,
    job.ifLine !== null,
    'no if: means every event, including a live dispatch',
  );
}

const scheduleReachable = jobs.filter((j) => j.ifLine === null || /github\.event_name == ["']schedule["']/.test(j.ifLine));
for (const job of scheduleReachable) {
  const live = ingestSteps.filter((s) => s.job.id === job.id && s.liveCapable);
  check(
    `job "${job.id}" is reachable by a scheduled fire and reaches no live ingest step`,
    live.length === 0,
    `${live.length} live-capable step(s)`,
  );
}
check(
  'at least one dry ingest step exists for the scheduled fire to reach',
  ingestSteps.some((s) => !s.liveCapable),
);

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) {
  console.log('\nFailures:');
  for (const f of failures) console.log(`  - ${f}`);
}
process.exit(failures.length === 0 ? 0 : 1);
