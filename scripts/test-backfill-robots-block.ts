/**
 * A robots.txt 403 is not a block on the content (checklist row: oracle's description backlog).
 *
 * The description backfill stops the whole run on the first 429/403/503 so a real block is loud. It was also
 * counting the polite layer's own robots.txt fetch: oraclecloud.com answers 403 to /robots.txt behind its WAF
 * while serving its job API normally, so on 20 Dec the oracle job - 35,874 active rows with no body, the largest
 * backlog in the corpus - exited 3 having fetched nothing.
 *
 * The polite layer already decides this: a 4xx robots answer is "unavailable" and under RFC 9309 2.3.1 means no
 * restriction. The wrapper must agree with it.
 *
 * This file tests the shipped predicate, not a copy of it. `blocksTheRun` lives in utils/robotsRequest.ts and is
 * the only thing scripts/backfill-source-descriptions.ts calls, so reverting the decision there turns these cells
 * red - and a cell below reads the backfill's own source, so reverting the call site does too. The first version
 * of this fix re-implemented the decision here while the real wrapper stayed untested; ten green checks said the
 * opposite of the truth.
 *
 * Run: npx tsx scripts/test-backfill-robots-block.ts
 */
import fs from 'fs';
import path from 'path';
import { isRobotsRequest, blocksTheRun } from './utils/robotsRequest';

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean) {
  if (cond) {
    passed++;
    console.log(`PASS ${name}`);
  } else {
    failed++;
    console.log(`FAIL ${name}`);
  }
}

check('a robots.txt URL is recognised', isRobotsRequest('https://oraclecloud.com/robots.txt'));
check('a robots.txt URL with a query is recognised', isRobotsRequest('https://acme.com/robots.txt?v=2'));
check('a Request object is recognised', isRobotsRequest({ url: 'https://oraclecloud.com/robots.txt' }));
check('an API URL is not a robots URL', !isRobotsRequest('https://oraclecloud.com/hcmRestApi/resources/latest/recruitingCEJobRequisitions'));
check('a path that merely mentions robots is not robots.txt', !isRobotsRequest('https://acme.com/robots.txt-archive/1'));

check('a 403 on robots.txt does not block the run', !blocksTheRun(403, 'https://oraclecloud.com/robots.txt'));
check('a 403 on robots.txt behind a WAF does not block the run', !blocksTheRun(403, { url: 'https://oraclecloud.com/robots.txt' }));
check('a 403 on a posting still blocks the run', blocksTheRun(403, 'https://acme.bamboohr.com/careers/42/detail'));
check('a 429 on a posting still blocks the run', blocksTheRun(429, 'https://acme.bamboohr.com/careers/42/detail'));
check('a 503 on a posting still blocks the run', blocksTheRun(503, 'https://acme.bamboohr.com/careers/42/detail'));
check('a 404 on a posting does not block the run', !blocksTheRun(404, 'https://acme.bamboohr.com/careers/42/detail'));
check('a 200 on a posting does not block the run', !blocksTheRun(200, 'https://acme.bamboohr.com/careers/42/detail'));

// The call site, read from source: the file that exited 3 must use the predicate this test exercises, and must not
// carry its own status list again. Without this, reverting the wrapper leaves every cell above green.
const backfillSrc = fs.readFileSync(path.resolve(process.cwd(), 'scripts/backfill-source-descriptions.ts'), 'utf8');
check('the backfill calls the tested predicate', backfillSrc.includes('blocksTheRun(res.status, input)'));
check('the backfill does not carry its own status list', !/status === 429/.test(backfillSrc));
check('the backfill no longer imports the bare robots test', !backfillSrc.includes("import { isRobotsRequest }"));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
