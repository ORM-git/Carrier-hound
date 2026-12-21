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
 * Run: npx tsx scripts/test-backfill-robots-block.ts
 */
import { isRobotsRequest } from './utils/robotsRequest';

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

/** The backfill's wrapper, reduced to the decision it makes. */
function blockedBy(status: number, url: string): boolean {
  const blocking = status === 429 || status === 403 || status === 503;
  return blocking && !isRobotsRequest(url);
}

check('a robots.txt URL is recognised', isRobotsRequest('https://oraclecloud.com/robots.txt'));
check('a robots.txt URL with a query is recognised', isRobotsRequest('https://acme.com/robots.txt?v=2'));
check('a Request object is recognised', isRobotsRequest({ url: 'https://oraclecloud.com/robots.txt' }));
check('an API URL is not a robots URL', !isRobotsRequest('https://oraclecloud.com/hcmRestApi/resources/latest/recruitingCEJobRequisitions'));
check('a path that merely mentions robots is not robots.txt', !isRobotsRequest('https://acme.com/robots.txt-archive/1'));

check('a 403 on robots.txt does not block the run', !blockedBy(403, 'https://oraclecloud.com/robots.txt'));
check('a 403 on a posting still blocks the run', blockedBy(403, 'https://acme.bamboohr.com/careers/42/detail'));
check('a 429 on a posting still blocks the run', blockedBy(429, 'https://acme.bamboohr.com/careers/42/detail'));
check('a 503 on a posting still blocks the run', blockedBy(503, 'https://acme.bamboohr.com/careers/42/detail'));
check('a 404 on a posting does not block the run', !blockedBy(404, 'https://acme.bamboohr.com/careers/42/detail'));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
