/**
 * Which shard a fire covers, chosen from what ran (25 Dec 2026).
 *
 * The property that matters: every shard gets ATTEMPTED within about a day even when nothing ever completes, because
 * "was it visited" is the coverage question, not "did it finish". Run: npx tsx scripts/test-shard-carry.ts
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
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
    check('the carry excludes the Python lane from its records', /test\("-python\$"\)/.test(wf));
    check('it counts what it excluded instead of dropping it silently', /EXCLUDED=/.test(wf));
    check('the profile step records which path chose the shard', /shard_source=\$\{SHARD_SOURCE\}/.test(wf));
    check('the guard job exposes shard_source to the ingest job',
      /shard_source: \$\{\{ steps\.profile\.outputs\.shard_source \}\}/.test(wf));
    check('and the ingest job passes it to the script', /--shard-source \$SHARD_SOURCE/.test(wf));
    check('all three sources are named', /'dispatch'/.test(wf) && /'carry'/.test(wf) && /'rotation-fallback'/.test(wf));
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main();
