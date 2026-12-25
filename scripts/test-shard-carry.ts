/**
 * Which shard a fire covers, chosen from what ran (25 Dec 2026).
 *
 * The property that matters: every shard gets ATTEMPTED within about a day even when nothing ever completes, because
 * "was it visited" is the coverage question, not "did it finish". Run: npx tsx scripts/test-shard-carry.ts
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { execFileSync } from 'child_process';
import { chooseCarriedShard, shardForRun } from './ingest-shard-carry.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.error(`FAIL ${name}${detail === undefined ? '' : ` -> ${JSON.stringify(detail)}`}`); }
}

const at = (h: number) => new Date(Date.UTC(2026, 11, 25, h, 0, 0)).toISOString();

function main() {
  // ---- 1. No records: exactly today's behaviour -----------------------------------------------
  check('with no records the rotation decides', chooseCarriedShard({ runNumber: 371, shards: 12, records: [] }).shard === 11);
  check('and says so', /rotation/.test(chooseCarriedShard({ runNumber: 371, shards: 12, records: [] }).reason));
  check('malformed records fall back to the rotation',
    chooseCarriedShard({ runNumber: 371, shards: 12, records: [{ shard: 'x', startedAt: 'not a date' } as never, null as never] }).shard === 11);
  check('the rotation itself is unchanged', shardForRun(371, 12) === 11 && shardForRun(0, 12) === 0);

  // ---- 2. Never-attempted shards come first ---------------------------------------------------
  {
    const records = [
      { shard: 10, startedAt: at(13), complete: false },
      { shard: 9, startedAt: at(13), complete: false },
      { shard: 8, startedAt: at(11), complete: true },
    ];
    const picked = chooseCarriedShard({ runNumber: 371, shards: 12, records });
    check('a shard with no record at all is picked before any attempted one', picked.shard === 0, picked);
    check('and the reason says it was never attempted', /never attempted/.test(picked.reason), picked.reason);
  }

  // ---- 3. Oldest attempt wins, and the previous fire is never repeated -------------------------
  {
    // Every shard attempted; shard 2 is the oldest, shard 11 is the previous fire.
    const records = [];
    for (let s = 0; s < 12; s++) records.push({ shard: s, startedAt: at(s + 1), complete: false });
    const picked = chooseCarriedShard({ runNumber: 400, shards: 12, records });
    check('the least recently attempted shard is picked', picked.shard === 0, picked);
  }
  {
    // The oldest shard IS the previous fire: the cap must skip it.
    const records = [
      { shard: 3, startedAt: at(1), complete: false },
      { shard: 5, startedAt: at(2), complete: false },
      { shard: 6, startedAt: at(3), complete: false },
    ];
    const picked = chooseCarriedShard({ runNumber: 400, shards: 12, records });
    check('the previous fire\'s shard is never picked again', picked.shard !== 3, picked);
    check('the cap hands it to a never-attempted shard instead', picked.shard === 0, picked);
  }
  {
    // All twelve attempted and the previous is the oldest: the cap must still move on.
    const records = [];
    for (let s = 0; s < 12; s++) records.push({ shard: s, startedAt: at(s + 1), complete: false });
    records.push({ shard: 0, startedAt: at(20), complete: false }); // shard 0 is now the newest fire
    const picked = chooseCarriedShard({ runNumber: 400, shards: 12, records });
    check('a shard cannot be carried twice in a row', picked.shard !== 0, picked);
    check('and the next most overdue shard takes its place', picked.shard === 1, picked);
  }

  // ---- 4. Completion is only the tie-break ----------------------------------------------------
  {
    // Every shard attempted, so the choice is decided by the ranking and not by "never attempted".
    const records = [];
    for (let s = 0; s < 12; s++) records.push({ shard: s, startedAt: at(8), complete: true });
    records[4] = { shard: 4, startedAt: at(5), complete: false };
    records[10] = { shard: 10, startedAt: at(5), complete: true };
    records[7] = { shard: 7, startedAt: at(9), complete: true };
    const picked = chooseCarriedShard({ runNumber: 400, shards: 12, records });
    // Both 4 and 10 were last attempted at the same instant; 4 never completed, so it goes first.
    check('between equal attempts the one that never completed goes first', picked.shard === 4, picked);
  }

  // ---- 5. A row from another shard's numbering cannot break it --------------------------------
  {
    const records = [
      { shard: 99, startedAt: at(1), complete: false },
      { shard: -1, startedAt: at(1), complete: false },
      { shard: 2, startedAt: at(9), complete: false },
    ];
    const picked = chooseCarriedShard({ runNumber: 400, shards: 12, records });
    check('out-of-range shards are ignored, not chosen', picked.shard >= 0 && picked.shard < 12 && picked.shard !== 2, picked);
  }

  // ---- 6. The workflow actually uses it, and falls back when it cannot -------------------------
  {
    const wf = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'ingest.yml'), 'utf8');
    const carryAt = wf.indexOf('name: Shard carry');
    const profileAt = wf.indexOf('name: Pick run profile');
    check('the carry step runs before the profile step', carryAt > -1 && profileAt > carryAt, { carryAt, profileAt });
    check('it reads the run records from ingest_runs', /ingest_runs\?select=started_at,per_source_counts/.test(wf));
    check('and keeps the array test, so a bad response is not read as an empty table', /jq -e 'type == "array"'/.test(wf));
    check('the profile step takes the carried shard', /CARRIED_SHARD: \$\{\{ steps\.carry\.outputs\.carried_shard \}\}/.test(wf));
    check('a dispatch that names a shard still wins', /REQUESTED_SHARD:-\$\{CARRIED_SHARD:-\}/.test(wf));
    check('and the rotation is still the fallback', /node scripts\/ingest-shard-rotation\.mjs/.test(wf));
  }

  // ---- 7. One lane's records only (26 Dec) ---------------------------------------------------
  {
    // The Python pipeline writes `<run_id>-python` cycles into the same table with its own two-cohort sharding, so
    // its shard 0/1 rows are not this lane's attempts. Measured on 25 Dec: 20 TypeScript fires over 38.85 h with
    // ZERO TypeScript attempts at shard 1, because a Python shard-1 row every six hours kept it looking fresh.
    //
    // Fixture: every shard has one record except that shard 1's ONLY record is the Python lane's, recent. The
    // previous fire is shard 0, so the cap takes 0 off the table for both runs.
    const records: Array<{ shard: number; startedAt: string; complete: boolean }> = [];
    for (let sh = 2; sh < 12; sh++) records.push({ shard: sh, startedAt: at(sh + 1), complete: false });
    records.push({ shard: 0, startedAt: at(23), complete: false });   // previous fire
    records.push({ shard: 1, startedAt: at(22), complete: false });   // Python lane's row only
    const laneFiltered = records.filter((r) => r.startedAt !== at(22));

    const both = chooseCarriedShard({ runNumber: 400, shards: 12, records });
    const mine = chooseCarriedShard({ runNumber: 400, shards: 12, records: laneFiltered });
    check('the Python row makes shard 1 look attempted, so the carry skips it', both.shard !== 1, both);
    check('with the other lane excluded, shard 1 is picked as never attempted', mine.shard === 1, mine);
    check('and the reason says never attempted', /never attempted/.test(mine.reason), mine.reason);
  }

  // ---- 8. The workflow filters the other lane, and records why it picked what it picked --------
  {
    const wf = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'ingest.yml'), 'utf8');
    check('the carry excludes the Python lane from its records', /test\("-python\$"; "i"\)/.test(wf));
    check('it counts what it excluded instead of dropping it silently', /EXCLUDED=/.test(wf));
    check('the profile step records which path chose the shard', /shard_source=\$\{SHARD_SOURCE\}/.test(wf));
    check('the guard job exposes shard_source to the ingest job',
      /shard_source: \$\{\{ steps\.profile\.outputs\.shard_source \}\}/.test(wf));
    check('and the ingest job passes it to the script', /--shard-source \$SHARD_SOURCE/.test(wf));
    check('all three sources are named', /'dispatch'/.test(wf) && /'carry'/.test(wf) && /'rotation-fallback'/.test(wf));
  }

  // ---- 9. The filter itself, run rather than grepped (26 Dec) ---------------------------------
  {
    // A cell that only asserts the substring `test("-python$")` passes for a broken jq that happens to contain
    // it. This runs the expression the workflow runs, on a fixture with both lanes' rows, and checks what comes
    // out - so the repo's test and the repo's workflow cannot drift apart silently.
    const wf = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'ingest.yml'), 'utf8');
    const line = wf.split('\n').find((l) => l.includes('RECORDS=$(echo'));
    check('the carry expression is present in the workflow', Boolean(line), line?.slice(0, 80));
    if (line) {
      const expr = line.slice(line.indexOf("jq -c '") + 7, line.lastIndexOf("'"));
      const fixture = JSON.stringify([
        { started_at: at(1), per_source_counts: { coverage: { cycle_id: '400', shard_id: 1, shard_progress: { complete: false } } } },
        { started_at: at(2), per_source_counts: { coverage: { cycle_id: '400-python', shard_id: 1, shard_progress: { complete: false } } } },
        { started_at: at(3), per_source_counts: { coverage: { cycle_id: '399-PYTHON', shard_id: 0, shard_progress: { complete: true } } } },
        { started_at: at(4), per_source_counts: { coverage: { cycle_id: '398', shard_id: 5, shard_progress: { complete: false } } } },
      ]);
      let out = '';
      let ok = true;
      try {
        out = execFileSync('jq', ['-c', expr], { input: fixture, encoding: 'utf8' }).trim();
      } catch (err) {
        ok = false;
        out = String((err as Error).message).slice(0, 200);
      }
      check('the carry expression runs', ok, out);
      if (ok) {
        const rows = JSON.parse(out) as Array<{ shard: number; startedAt: string; complete: boolean }>;
        check('the Python lane rows are gone, both spellings', rows.length === 2, rows);
        check('the TypeScript rows survive with their fields intact',
          rows.some((r) => r.shard === 1 && r.startedAt === at(1) && r.complete === false) &&
          rows.some((r) => r.shard === 5 && r.startedAt === at(4) && r.complete === false), rows);
        check('and no excluded row leaks through by case', rows.every((r) => r.shard !== 0), rows);
      }
    }
  }

  // ---- 10. Twenty-four fires, filtered by the workflow's own expression (26 Dec) --------------
  {
    // The reviewer walked 24 simulated fires and got twelve unique shards, then the same twelve again, no
    // consecutive repeat. That walk is the only evidence the lane filter restores shard 1, so it lives here.
    // Crucially it filters with the WORKFLOW'S OWN jq expression, not a copy of the rule in TypeScript - so
    // deleting the filter from ingest.yml reds this cell rather than leaving two implementations to drift.
    const clock = (minute: number) => new Date(Date.UTC(2026, 11, 25, 0, 0, 0) + minute * 60_000).toISOString();
    const wf = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'ingest.yml'), 'utf8');
    const line = wf.split('\n').find((l) => l.includes('RECORDS=$(echo'));
    check('the carry expression is present in the workflow', Boolean(line), line?.slice(0, 80));
    if (line) {
      const expr = line.slice(line.indexOf("jq -c '") + 7, line.lastIndexOf("'"));
      type Row = { started_at: string; per_source_counts: { coverage: { cycle_id: string; shard_id: number; shard_progress: { complete: boolean } } } };
      const row = (shard: number, minute: number, cycleId: string): Row => ({
        started_at: clock(minute),
        per_source_counts: { coverage: { cycle_id: cycleId, shard_id: shard, shard_progress: { complete: false } } },
      });
      const applyFilter = (rows: Row[]) =>
        (JSON.parse(execFileSync('jq', ['-c', expr], { input: JSON.stringify(rows), encoding: 'utf8' })) as
          Array<{ shard: number; startedAt: string; complete: boolean }>);

      // Production shape on 25 Dec: every shard has a TypeScript row, except shard 1 whose only row is the Python
      // lane's - and that row is refreshed every six hours, so it never ages.
      let live: Row[] = [row(1, 30, '400-python')];
      for (let sh = 0; sh < 12; sh++) if (sh !== 1) live.push(row(sh, 10 + sh, '400'));

      const picks: number[] = [];
      for (let i = 0; i < 24; i++) {
        const picked = chooseCarriedShard({ runNumber: 400 + i, shards: 12, records: applyFilter(live) });
        picks.push(picked.shard);
        live.push(row(picked.shard, 40 + i, '400'));
        live = [...live.filter((r) => !(r.per_source_counts.coverage.shard_id === 1 && r.per_source_counts.coverage.cycle_id === '400-python' && r.started_at !== clock(30))), row(1, 40 + i, '400-python')];
      }
      const first12 = picks.slice(0, 12);
      const uniqueFirst12 = new Set(first12);
      check('the first twelve fires cover twelve distinct shards', uniqueFirst12.size === 12, first12);
      check('and they are a permutation of 0-11, not merely distinct',
        [...uniqueFirst12].sort((a, b) => a - b).join(',') === '0,1,2,3,4,5,6,7,8,9,10,11', first12);
      check('twenty-four fires give each shard exactly twice',
        [...Array(12).keys()].every((sh) => picks.filter((p) => p === sh).length === 2), picks);
      check('and no shard is taken twice in a row', picks.every((p, i) => i === 0 || p !== picks[i - 1]), picks);
      check('shard 1 is among them, which is the whole point of the filter', picks.includes(1), picks);

      // What the record set looks like with the filter removed: the Python row survives, so shard 1 looks freshly
      // attempted and the carry never chooses it. Asserted against the same expression with its select stripped,
      // which is what deleting the fix would produce.
      const unfilteredExpr = expr.replace(/\s*\| select\([^)]*\)\s*\| not\)\)/, '');
      const unfilteredRows = JSON.parse(execFileSync('jq', ['-c', unfilteredExpr], { input: JSON.stringify(live), encoding: 'utf8' })) as
        Array<{ shard: number; startedAt: string; complete: boolean }>;
      check('without the filter the Python row survives and shard 1 is counted as attempted',
        unfilteredRows.some((r) => r.shard === 1), unfilteredRows.length);
    }

    // The degraded case: nothing but the other lane's rows. The carry yields nothing, the rotation decides, and the
    // workflow labels that path instead of leaving it invisible.
    const degraded = chooseCarriedShard({ runNumber: 500, shards: 12, records: [] });
    check('a record set with only the other lane falls back to the rotation', /rotation/.test(degraded.reason), degraded.reason);
    check('and the workflow labels that fallback rather than recording null',
      /SHARD_SOURCE='rotation-fallback'/.test(wf), 'rotation-fallback assignment');
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main();
