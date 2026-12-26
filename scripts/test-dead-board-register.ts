/**
 * scripts/test-dead-board-register.ts
 *
 * Offline check that the scheduled config does not contain a board the register records as dead.
 *
 * Why this exists: on 21 Dec 2026 commit f92c8dce9 ("reconcile the greenhouse wave-4 branch") added 1,569 entries to
 * scripts/config/companies-scheduled.json in one commit with no deletions, and among them were boards
 * docs/dead-boards.md already records as removed. Nothing compared the result against the register, the dead-target
 * guard in scripts/check-source-health.ts found nine of them a cycle later - one alert per board - and they had to be
 * removed a second time. Nothing in the repo writes that config as a generator, so the register cannot be an input to
 * one; what the repo can do is refuse the result, which is this check.
 *
 * Rule: an id is dead when its row in docs/dead-boards.md names companies-scheduled.json as the config it was
 * removed from and records 404 as what the board answered. Such an id must not appear in that config.
 *
 * Exempt, because the board is alive at a new address and the register says so: ashby-doctolib, ashby-thoughtworks,
 * ashby-lotus. They are listed here rather than inferred, so adding one is a deliberate act with a reason beside it.
 *
 * Run: npx tsx scripts/test-dead-board-register.ts
 * Negative control: npx tsx scripts/test-dead-board-register.ts --negative-control   (must exit non-zero)
 */

import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const REGISTER = path.join(ROOT, 'docs/dead-boards.md');
const CONFIG = path.join(ROOT, 'scripts/config/companies-scheduled.json');

const EXEMPT = new Set([
  'ashby-doctolib',   // alive: 116 postings on 2026-12-26, re-homed and re-added on purpose
  'ashby-thoughtworks', // alive: 45 postings on 2026-12-26
  'ashby-lotus',      // alive: 4 postings on 2026-12-26, restored after a mistaken retirement
  'ashby-rollstack',  // alive: answers 200 with zero postings on 2026-12-26 - an empty board, not a dead one. The
                      // register's 404 row for it is stale and should be corrected; until it is, this exemption is
                      // the honest record that the board answers.
]);

const ID_PATTERN = /^[a-z0-9_]+-[a-z0-9][a-z0-9._-]*$/;

function deadIdsFromRegister(text: string): string[] {
  const out = new Set<string>();
  for (const line of text.split('\n')) {
    if (!line.trim().startsWith('|')) continue;
    if (!line.includes('companies-scheduled.json')) continue;
    if (!/\b404\b/.test(line)) continue;
    // A row that says the board came back is not a dead row.
    if (/restored|already scheduled as|alive|re-homed/i.test(line)) continue;
    for (const cell of line.split('|')) {
      const m = cell.trim().match(/^`([^`]+)`$/);
      if (!m) continue;
      const id = m[1];
      if (ID_PATTERN.test(id)) out.add(id);
    }
  }
  return [...out].sort();
}

function main(): number {
  if (!fs.existsSync(REGISTER)) {
    console.error(`FAIL register not found at ${REGISTER}`);
    return 2;
  }
  if (!fs.existsSync(CONFIG)) {
    console.error(`FAIL config not found at ${CONFIG}`);
    return 2;
  }
  const registerText = fs.readFileSync(REGISTER, 'utf8');
  const config = JSON.parse(fs.readFileSync(CONFIG, 'utf8')) as { id: string; enabled?: boolean }[];
  const configIds = new Set(config.map((c) => c.id));

  const negativeControl = process.argv.includes('--negative-control');
  let dead = deadIdsFromRegister(registerText);
  if (negativeControl) {
    // The control has to fail: it claims a board that is certainly in the config is dead.
    const present = [...configIds].find((id) => ID_PATTERN.test(id) && !EXEMPT.has(id));
    if (!present) {
      console.error('FAIL negative control could not find a live id to force');
      return 2;
    }
    dead = [present];
    console.log(`[negative-control] forcing ${present} into the dead list`);
  }

  console.log(`register rows naming companies-scheduled.json with 404: ${dead.length}`);
  const violations = dead.filter((id) => configIds.has(id) && !EXEMPT.has(id));
  if (violations.length) {
    console.error(`FAIL ${violations.length} id(s) recorded dead in the register are present in the scheduled config:`);
    for (const id of violations) console.error(`  - ${id}`);
    console.error('Remove the entry from scripts/config/companies-scheduled.json, or correct the register row.');
    return 1;
  }
  console.log(`PASS none of the ${dead.length} dead ids is present in the scheduled config`);

  if (!negativeControl) {
    const child = spawnSync(process.execPath, [...process.execArgv, __filename, '--negative-control'], {
      encoding: 'utf8',
      cwd: ROOT,
    });
    const exitedNonZero = typeof child.status === 'number' && child.status !== 0;
    console.log(`${exitedNonZero ? 'PASS' : 'FAIL'} negative control subprocess exits non-zero (exit code: ${child.status})`);
    if (!exitedNonZero) return 1;
  }
  return 0;
}

process.exit(main());
