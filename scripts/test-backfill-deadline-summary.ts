/**
 * A fire that runs out of time still prints its numbers, and the summary reaches the job summary.
 *
 * The description drain is a 120-minute job with a per-source budget. On 21 Dec four of nine sources were
 * cancelled at the wall and printed nothing, so the run's total covered five sources and looked like a crash.
 * The script now stops itself on its own terms - between boards, on SIGTERM/SIGINT, or before it starts a
 * source - and prints the per-source lines plus one JSON summary on the last stdout line every time.
 *
 * Two things defeated that promise outside the script, and both are pinned here:
 *   * the workflow ran `npx tsx ... | tee` under `set -euo pipefail` and copied the summary line into
 *     $GITHUB_STEP_SUMMARY on the NEXT line, so a non-zero exit ended the step before the copy. Exit 6 - the
 *     stopped fire, the case this exists for - reached the log and never the summary.
 *   * out-of-time had two codes (6 between boards, 5 between sources) and the difference decided whether the
 *     summary was visible at all. One path now, exit 6.
 *
 * The cells below run the real script as a child process against a stub Supabase, because the promise is about
 * the process's exit code and its stdout, and only the process can make it.
 *
 * A cell that spawns a process designed never to return must own its termination. The signal cell holds the run on
 * a database that never answers on purpose, so waiting for that child to exit by itself does not test the handler -
 * it tests the runner's per-file timeout, and a timeout reads as a pass in some reporters. So: signal it, assert it
 * was still running when the signal was sent, give the handler a bounded grace, hard-kill the process group if it is
 * still there, and record which of the two happened. The kill is a no-op when the handler did its job.
 *
 * 26 Dec 2026: cell 2 failed on a loaded runner as `actual: 143, expected: 6`. 143 is 128+15, a SIGTERM kill, so
 * the number was the harness's kill and not the script's exit code - the file had a `killed` / `killReason` path for
 * exactly that distinction and then asserted on `code` anyway. A killed child produced no exit code, so it is not
 * evidence about the script in either direction: the signal cell now retries once, and every cell that reads an exit
 * code names a load kill instead of reporting it as the script's own answer.
 *
 * Run: npx tsx scripts/test-backfill-deadline-summary.ts
 */
import assert from 'assert';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { spawn } from 'child_process';

import { EXIT } from './backfill-source-descriptions';

const SCRIPT = path.resolve(process.cwd(), 'scripts/backfill-source-descriptions.ts');
const TSX_BIN = path.resolve(process.cwd(), 'node_modules', '.bin', 'tsx');
/**
 * Row 363: the preloaded fetch stub that decides what the workable widget endpoint answers, so the two branches below
 * are driven on any runner instead of being chosen by whether CI happens to have network.
 */
const FETCH_STUB = path.resolve(process.cwd(), 'scripts', 'fixtures', 'backfill-workable-fetch.cjs');
// Spawned directly, so it has to exist. `npm ci` provides it; without this check a missing binary would surface as
// `code: null` from a failed spawn, which reads exactly like the bug this cell was written to catch.
assert.ok(fs.existsSync(TSX_BIN), `expected the tsx binary at ${TSX_BIN} (run npm ci)`);

/** How long a child gets before this file kills it: well under the shard's own per-file timeout. */
const CHILD_TIMEOUT_MS = 45_000;
/** How long the child gets to act on SIGTERM before this harness hard-kills it. Slack for a loaded runner. */
const SIGNAL_GRACE_MS = 30_000;

interface Run {
  code: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
  signalled: boolean;
  /** True when the child announced its signal handlers before the signal was sent. */
  ready: boolean;
  /** True when the child had to be hard-killed: the handler did not take the process down on the signal. */
  hardKilled: boolean;
  /**
   * True when the child did not exit on its own: it was taken down by a signal, by our own hard kill, or by the
   * child-level timeout below. A killed child and a child that chose an exit code look identical through `code`
   * alone - 143 is 128+15, a kill - which is how a loaded shard turned a timeout into a product-looking failure.
   */
  killed: boolean;
  /** Why `killed` is true, for the message a reader gets instead of a bare number. */
  killReason: string | null;
}

/**
 * The bodyless stub serves one active row with no description, which is what makes a source a candidate with
 * nothing written - the state that exits 4. 'hang' never answers at all.
 */
function startDb(mode: 'empty' | 'hang' | 'bodyless' | { snippetOn: string }): Promise<{ url: string; close: () => void }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      // 'hang' never answers: the run stays alive on its first query, which is where the signal cell needs it.
      if (mode === 'hang') return;
      const url = decodeURIComponent(req.url || '');
      // One board holds a snippet, every other board a row with no text. Both rows are dated, so only the text is work.
      const snippet = typeof mode === 'object' && url.includes(`source_id=eq.${mode.snippetOn}&`);
      const rows =
        (mode === 'bodyless' || typeof mode === 'object') && /\/jobs\?/.test(url)
          ? [{ id: 'j1', source_job_id: typeof mode === 'object' ? `${(/source_id=eq\.workable:([^&]+)/.exec(url) || [])[1]}-wb-1` : 'wb-1', title: 'Warehouse Associate', posted_at: typeof mode === 'object' ? '2026-12-01T00:00:00Z' : null, scoring_inputs: null, category: null, description: snippet ? 'Pick.' : null }]
          : [];
      res.writeHead(200, { 'content-type': 'application/json', 'content-range': `0-${Math.max(rows.length - 1, 0)}/${rows.length}` });
      res.end(JSON.stringify(rows));
    });
    server.listen(0, '127.0.0.1', () => {
      const address = server.address() as { port: number };
      resolve({ url: `http://127.0.0.1:${address.port}`, close: () => server.close() });
    });
  });
}

function run(
  args: string[],
  dbUrl: string,
  signalOnReady = false,
  graceMs = SIGNAL_GRACE_MS,
  fixture: 'postings' | 'empty' | null = null
): Promise<Run> {
  return new Promise((resolve) => {
    // The child has to be the script's own process. `npx tsx` puts a wrapper in between: the wrapper dies from the
    // signal and reports `code: null, signal SIGTERM` while the script underneath exits 6, so the cell would be
    // asserting on the wrapper's death rather than the handler's exit. node_modules/.bin/tsx is exec'd by the kernel
    // with node, with no shell in the way. detached keeps the process-group kill working for anything it starts.
    const child = spawn(TSX_BIN, [SCRIPT, ...args], {
      env: {
        ...process.env,
        NEXT_PUBLIC_SUPABASE_URL: dbUrl,
        SUPABASE_SERVICE_ROLE_KEY: 'test-key',
        // Loaded with --require, so it replaces globalThis.fetch before the script captures its own realFetch.
        ...(fixture
          ? { BACKFILL_CELL_FIXTURE: fixture, NODE_OPTIONS: `${process.env.NODE_OPTIONS || ''} --require ${FETCH_STUB}`.trim() }
          : {}),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });
    let stdout = '';
    let stderr = '';
    let signalled = false;
    let hardKilled = false;
    let ready = false;
    let timedOut = false;
    let graceTimer: NodeJS.Timeout | null = null;
    const signalNow = () => {
      if (signalled) return;
      signalled = true;
      killGroup('SIGTERM');
      // Bounded grace: if the handler works the process is gone long before this fires. Generous on purpose (23 Dec):
      // at 5s a loaded shard hard-killed a child whose handler was fine, and the cell reported that as the product
      // failing. The number is slack this file owns, not a claim about the handler.
      graceTimer = setTimeout(() => {
        hardKilled = true;
        killGroup('SIGKILL');
      }, graceMs);
    };
    const killGroup = (sig: NodeJS.Signals) => {
      try {
        process.kill(-(child.pid as number), sig);
      } catch {
        // The group is already gone: nothing to signal, which is the outcome the handler is supposed to produce.
      }
    };
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => {
      stderr += d;
      // Readiness is announced on stderr: stdout's last line is the summary, and a diagnostic must not sit in the
      // stream that the workflow tails.
      if (signalOnReady && !ready && stderr.includes('HANDLERS_READY')) {
        ready = true;
        signalNow();
      }
    });
    // A child that never announces readiness would otherwise hang the file: give it 60s, then hard-kill and let
    // the assertion on `ready` report why.
    const readyTimer = signalOnReady
      ? setTimeout(() => {
          if (!ready) {
            hardKilled = true;
            killGroup('SIGKILL');
          }
        }, 60_000)
      : null;
    // A child-level ceiling, well under the shard's own per-file timeout. Without it a starved child is killed by
    // the runner and the file reports whatever the runner's kill looks like - on 23 Dec that was a 143 that read as
    // a product bug. With it the kill is ours, it is named, and it says what it was.
    const childTimer = setTimeout(() => {
      timedOut = true;
      killGroup('SIGKILL');
    }, CHILD_TIMEOUT_MS);
    child.on('close', (code, signal) => {
      if (readyTimer) clearTimeout(readyTimer);
      if (graceTimer) clearTimeout(graceTimer);
      clearTimeout(childTimer);
      // 143 is 128 + SIGTERM: a process that was killed, not one that chose 143. A signal in `signal`, our own hard
      // kill, or the ceiling above are all "it did not exit on its own", and they are the cases where the exit code
      // says nothing about the script's behaviour.
      const killedBySignal = signal !== null || code === 143;
      const killed = killedBySignal || hardKilled || timedOut;
      const killReason = timedOut
        ? `the child did not finish inside ${CHILD_TIMEOUT_MS}ms and was killed (a timeout under load, not an exit code)`
        : killedBySignal
          ? `the child was killed by ${signal ?? 'SIGTERM'} (exit code ${code ?? 'null'}); it did not choose that code`
          : hardKilled
            ? 'the child had to be hard-killed after the signal'
            : null;
      resolve({ code, signal, stdout, stderr, signalled, ready, hardKilled, killed, killReason });
    });
  });
}

/**
 * A killed child produced no exit code, so an assertion on `code` is not evidence about the script in either
 * direction. `code === null` with a signal, a code at or above 128 (143 is 128+15, SIGTERM), our own SIGKILL after
 * the grace, and the child ceiling all mean the runner ended the child before it could answer.
 *
 * This fails rather than passing: the cell observed nothing, and a cell that reports "observed nothing" as a pass is
 * how a broken handler would hide. The message says which it was, so the reader does not have to guess whether the
 * product broke or the machine starved.
 */
function assertObserved(r: Run, label: string, what: string) {
  if (!r.killed) return;
  assert.fail(
    `${label}: ${what} could not be observed - the child was killed before it could answer (${r.killReason ?? 'killed'}). ` +
      `This is a LOAD KILL, not a product failure: the script never chose the code ${r.code ?? 'null'} that came back.`
  );
}

/**
 * The invariant, asserted the way the workflow consumes it: `tail -n 1` of stdout is the summary, and it parses.
 * A path that prints its numbers twice would make the trend double-count, and a path that prints them before its
 * last line would make the workflow copy something else into the job summary.
 */
function assertSummaryIsTheLastLine(r: Run, label: string) {
  const lines = r.stdout.split('\n').filter((l) => l.trim() !== '');
  const summary = lines.filter((l) => l.trim().startsWith('Done. '));
  assert.strictEqual(summary.length, 1, `${label}: exactly one summary line on stdout (got ${summary.length})\n${r.stdout}\n${r.stderr}`);
  assert.strictEqual(lines[lines.length - 1], summary[0], `${label}: the summary is the last line of stdout\n${r.stdout}`);
  const payload = summary[0].trim().slice('Done. '.length);
  const parsed = JSON.parse(payload);
  assert.strictEqual(typeof parsed, 'object', `${label}: the summary line carries JSON`);
}

(async () => {
  const empty = await startDb('empty');
  const hang = await startDb('hang');
  try {
    // Cell 1 - deadline. An injected budget of zero is out of time before the first source: the run must say so
    // and still print its summary. Nothing is fetched and nothing is written, which is the point - the cell is
    // about the exit path, not the work.
    const deadline = await run(['--source=workable', '--minutes=0'], empty.url);
    console.log('deadline cell: code', deadline.code, 'stdout:', JSON.stringify(deadline.stdout.slice(0, 400)), 'stderr:', JSON.stringify(deadline.stderr.slice(0, 300)));
    assertObserved(deadline, 'deadline', 'the out-of-time exit code');
    assert.strictEqual(deadline.code, 6, 'out of time exits 6');
    assert.ok(/OUT OF TIME/.test(deadline.stderr), 'and says on stderr that it stopped for time');
    assertSummaryIsTheLastLine(deadline, 'deadline');

    // Cell 2 - signal. GitHub cancels a job with SIGINT then SIGTERM. A killed run used to print nothing; it now
    // prints what it did and leaves with 6. The child is held alive by a database that never answers: the run
    // asks the database what it already holds before it fetches a board, so it sits on that query.
    const signalArgs = ['--source=workable', '--limit=1', '--minutes=105'];
    let signalled = await run(signalArgs, hang.url, true);
    // One retry, and only when the first attempt was killed. A killed child answered nothing, so the second attempt
    // is not a second chance for the product - it is the first chance for the cell to observe the handler. If both
    // attempts are killed the assertion below names it as a load kill and the file stays red, because a runner that
    // cannot give the child its grace twice has not produced evidence either.
    if (signalled.killed) {
      console.log('signal cell: first attempt was killed, nothing observed -', signalled.killReason, '- retrying once');
      signalled = await run(signalArgs, hang.url, true);
    }
    console.log('signal cell: code', signalled.code, 'signal', signalled.signal, 'signalled', signalled.signalled, 'stdout:', JSON.stringify(signalled.stdout.slice(0, 400)));
    assert.ok(signalled.ready, 'the child announced its handlers before the signal was sent');
    assert.ok(signalled.signalled, 'the signal was sent');
    assertObserved(signalled, 'signal', 'the handler exit code');
    // What the handler DECIDES is the cell's subject: on SIGTERM it prints the summary and leaves with 6. Whether the
    // harness had to hard-kill it first is a statement about the machine, so nothing here asserts that it did not
    // (23 Dec: `actual: true, expected: false` on exactly that, on a loaded shard, against a head that passes in 4.3s
    // locally). If a kill does happen the exit code below is not 6, and the message says which kill it was.
    assert.strictEqual(
      signalled.code,
      6,
      `a signalled run exits 6${signalled.killReason ? ` (this child was killed: ${signalled.killReason})` : ''}`
    );
    assert.ok(/STOPPED by SIGTERM/.test(signalled.stderr), 'and names the signal on stderr');
    assertSummaryIsTheLastLine(signalled, 'signal');

    // The kill path, driven deliberately rather than hoped for: a 1ms grace expires before any node process can act on
    // SIGTERM, so the harness's own hard kill is the thing that ends the child. That is the case the exit code must not
    // be read as a result, and it is pinned here instead of being inferred from a slow runner.
    const killed = await run(['--source=workable', '--limit=1', '--minutes=105'], hang.url, true, 1);
    console.log('kill cell: code', killed.code, 'signal', killed.signal, 'hardKilled', killed.hardKilled, 'reason', killed.killReason);
    assert.strictEqual(killed.hardKilled, true, 'a 1ms grace hard-kills the child');
    assert.strictEqual(killed.killed, true, 'and the harness says the child was killed');
    assert.ok(killed.killReason && /hard-killed|killed by/.test(killed.killReason), `the reason names the kill: ${killed.killReason}`);
    assert.notStrictEqual(killed.code, 6, 'a hard-killed child never reports the handler exit code');

    // Cell 3 - the invariant on a run that finishes its work: one source, no boards matched, nothing to write.
    const clean = await run(['--source=workable', '--only=workable:__none__', '--minutes=105'], empty.url);
    console.log('clean cell: code', clean.code, 'stdout:', JSON.stringify(clean.stdout.slice(0, 400)));
    assertObserved(clean, 'clean', 'the exit code');
    assert.strictEqual(clean.code, 0, 'a run with nothing to do exits 0');
    assertSummaryIsTheLastLine(clean, 'clean');

    // Cell 4 - "nothing to fetch" is not a failure (22 Dec). This stub database answers with one bodyless row and
    // nothing else, so the run fetches no body to write: the rows needed one and the source had none to give, which
    // is the normal end state of a backlog older than the listings. That used to exit 4 and is now a clean exit that
    // says so on stderr, because calling it a failure is how an alert becomes noise (breezy, 22 Dec: 1,129 rows
    // needed a body, 2,493 postings fetched, 0 had a body to write).
    //
    // Cells 4 and 5 - the same run driven twice on one runner (row 363). This cell used to branch on the `fetched`
    // count the run happened to report, so a networked CI runner only ever covered "postings came back" and an offline
    // runner only "nothing was fetched": a regression in either branch survived everywhere else. The fetch stub answers
    // the workable widget endpoint itself now (scripts/fixtures/backfill-workable-fetch.cjs), so both branches run
    // here, in this shard, whatever the runner's network does.
    //
    // The failure exit this cell once covered - bodies fetched and none written - is pinned in
    // scripts/test-backfill-drain.ts against drainOutcome directly, which is where that decision lives.
    const branches: Array<{ fixture: 'postings' | 'empty'; label: string }> = [
      { fixture: 'postings', label: 'row-363-postings' },
      { fixture: 'empty', label: 'row-363-empty' },
    ];
    for (const branch of branches) {
      const db = await startDb('bodyless');
      let result: Run;
      try {
        // A target that is really in the scheduled config: an unknown one selects no board, and a run with no board
        // is exit 0 - the cell would pass over nothing.
        result = await run(
          ['--source=workable', '--only=workable:aerones', '--budget-ms=1', '--minutes=105'],
          db.url,
          false,
          SIGNAL_GRACE_MS,
          branch.fixture
        );
      } finally {
        db.close();
      }
      console.log(branch.label, 'cell: code', result.code, 'stdout:', JSON.stringify(result.stdout.slice(0, 400)), 'stderr:', JSON.stringify(result.stderr.slice(0, 300)));
      assertObserved(result, branch.label, 'the exit code');
      const fetched = Number((/"fetched":(\d+)/.exec(result.stdout) || [])[1] ?? -1);
      assert.ok(fetched >= 0, `${branch.label}: the summary line carries the fetched count (stdout: ${result.stdout.slice(0, 200)})`);
      if (branch.fixture === 'postings') {
        assert.ok(fetched > 0, `${branch.label}: the postings fixture has to reach the run, or this branch is not exercised (fetched ${fetched})`);
        assert.ok(
          result.code === EXIT.ok || result.code === EXIT.outOfTime,
          `${branch.label}: postings came back, so finished (${EXIT.ok}) or stopped on its own terms (${EXIT.outOfTime}), never a failure (got ${result.code})`
        );
        assert.ok(!/NOT OK|BLOCKED on/.test(result.stderr), `${branch.label}: and nothing in the log calls it a failure`);
      } else {
        assert.strictEqual(fetched, 0, `${branch.label}: the empty fixture has to reach the run as zero postings`);
        assert.ok(
          result.code === EXIT.nothingReached || result.code === EXIT.blocked,
          `${branch.label}: nothing was fetched, so coverage (${EXIT.nothingReached}) or a refused domain (${EXIT.blocked}), never a failure (got ${result.code})`
        );
        assert.ok(
          (result.code === EXIT.blocked ? /BLOCKED on/ : /NOTHING REACHED/).test(result.stderr),
          `${branch.label}: and says why in the words of exit ${result.code} (stderr: ${result.stderr.slice(0, 300)})`
        );
      }
      assertSummaryIsTheLastLine(result, branch.label);
    }

    // Cell 6 - a row with no text comes before a better snippet (row 276). Two boards, each in turn the one that only
    // needs a longer snippet, so the answer cannot come from where this fire's start landed in the list.
    for (const snippetOn of ['workable:aerones', 'workable:agile-robots']) {
      const db = await startDb({ snippetOn });
      let result: Run;
      try {
        result = await run(['--source=workable', '--only=workable:aerones,workable:agile-robots', '--dry', '--minutes=105'], db.url, false, SIGNAL_GRACE_MS, 'postings');
      } finally {
        db.close();
      }
      assertObserved(result, 'snippet-last', 'the order of the boards');
      const filled = result.stdout.split('\n').filter((l) => /\d+ attempted/.test(l));
      assert.strictEqual(filled.length, 2, `snippet-last: both boards are read (stdout: ${result.stdout})`);
      assert.ok(/1 missing and 0 with a snippet/.test(filled[0]), `snippet-last: the row with no text is first (${filled[0]})`);
      assert.ok(/0 missing and 1 with a snippet/.test(filled[1]), `snippet-last: the snippet follows (${filled[1]})`);
      const summary = JSON.parse(result.stdout.split('Done. ')[1].split('\n')[0]).workable;
      assert.deepStrictEqual([summary.boards, summary.candidates, summary.snippets, summary.still_missing], [2, 2, 1, 0], 'snippet-last: the summary counts them apart');
    }

    // The workflow edit itself: a pipe under `set -euo pipefail` must not skip the summary copy. Read from source,
    // because that is the file that ships.
    const fs = await import('fs');
    const wf = fs.readFileSync(path.resolve(process.cwd(), '.github/workflows/description-backfill.yml'), 'utf8');
    assert.ok(/rc=\$\{PIPESTATUS\[0\]\}/.test(wf), 'the workflow captures the script exit code from the pipe');
    assert.ok(/set \+e[\s\S]{0,200}PIPESTATUS[\s\S]{0,2000}GITHUB_STEP_SUMMARY[\s\S]{0,120}exit \$rc/.test(wf), 'and copies the summary line before leaving with that code');
    // Exit 6 is a fire that stopped on its own terms and reported, so the workflow treats it as complete - but only
    // when the gate finds both halves of the record in the log. Checked, not trusted: a silent 6 stays red.
    assert.ok(/bash scripts\/backfill-exit-gate\.sh \/tmp\/backfill\.log/.test(wf), 'the workflow gates exit 6 on the record being present');
    assert.ok(/"\$rc" = "6"[\s\S]{0,500}rc=0/.test(wf), 'and turns a gated 6 into success instead of a red job');
  } finally {
    empty.close();
    hang.close();
  }
  console.log('\nbackfill deadline/summary test: 5 cells passed');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
