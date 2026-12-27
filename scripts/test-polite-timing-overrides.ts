/**
 * The waits in the polite layer are injectable, and the defaults are unchanged.
 *
 * The rippling list-fallback suite needs a challenged board without paying the real 4s + 11s retry pair, and there
 * are five boards in it. Stubbing `setTimeout` does not work: `throttleDomain` re-reads the real clock in a loop, so
 * instant timers spin until the real second passes instead of sleeping through it - the file got slower, not faster.
 * The clock the code reads is the thing that has to change, so the waits live in one object with a setter.
 *
 * What this file pins: the production defaults, that a caller can change them and get the old values back, that an
 * invalid value cannot be installed, and - the point of the whole exercise - that a challenged request really does
 * return in milliseconds instead of fifteen seconds once the bases are zero.
 *
 * Run: npx tsx scripts/test-polite-timing-overrides.ts
 */
import assert from 'assert';
import http from 'http';
import { politeTiming, setPoliteTiming, politeFetchJson } from './utils/polite-fetch';

const realFetch = globalThis.fetch;
(async () => {

assert.deepStrictEqual(
  { ...politeTiming },
  { minDomainIntervalMs: 1000, retryBackoffMs: 1500, challengeBackoffMs: 5000, challengedHostIntervalMs: 8000 },
  'the defaults are one request per second per domain, a 1.5s retry base, a 5s challenge base and an 8s challenged-host floor'
);

const previous = setPoliteTiming({ challengeBackoffMs: 0 });
assert.strictEqual(politeTiming.challengeBackoffMs, 0, 'the override applies');
assert.strictEqual(previous.challengeBackoffMs, 5000, 'the old value comes back');
setPoliteTiming(previous);
assert.strictEqual(politeTiming.challengeBackoffMs, 5000, 'restoring works');

for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
  setPoliteTiming({ retryBackoffMs: bad as number });
  assert.strictEqual(politeTiming.retryBackoffMs, 1500, `${String(bad)} is refused, leaving the default`);
}

// A local server that answers every request with a Cloudflare challenge. A stubbed globalThis.fetch does not reach
// the polite layer (it holds its own reference), so the request goes over the loopback interface instead: the robots
// probe, the retries and the challenge handling all run for real, and only the seconds are gone.
const server = http.createServer((_req, res) => {
  res.writeHead(403, { 'cf-mitigated': 'challenge', server: 'cloudflare', 'content-type': 'text/html' });
  res.end('<!DOCTYPE html><title>Just a moment...</title>');
});
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
const port = (server.address() as { port: number }).port;

// Every wait this layer makes is zero for the rest of this file, which is the whole point of the setter.
setPoliteTiming({ minDomainIntervalMs: 0, retryBackoffMs: 0, challengeBackoffMs: 0, challengedHostIntervalMs: 0 });
const warnings: string[] = [];
const realWarn = console.warn;
console.warn = (...args: any[]) => {
  warnings.push(args.map(String).join(' '));
};
const started = Date.now();
let threw = false;
try {
  await politeFetchJson(`http://127.0.0.1:${port}/api/jobs`);
} catch {
  threw = true;
}
const elapsed = Date.now() - started;
console.warn = realWarn;
server.close();
globalThis.fetch = realFetch;
setPoliteTiming({ minDomainIntervalMs: 1000, retryBackoffMs: 1500, challengeBackoffMs: 5000, challengedHostIntervalMs: 8000 });
assert.ok(threw, 'a challenged host still throws once the retries are spent');
const backoffs = warnings.filter((w) => w.includes('Retrying in')).map((w) => w.replace(/^.*Retrying in /, ''));
assert.deepStrictEqual(backoffs, ['0ms...', '0ms...'], `both retries waited zero, not the 5s and 10s bases (got ${JSON.stringify(backoffs)})`);
// The clock is a coarse second check, not the precise one: the robots.txt probe for the host is a real request and
// is not something the setter controls, so a couple of seconds of it remain. The assertion above is the exact one -
// both retries logged a zero wait - and this one says the 5s and 10s bases are gone from the total.
assert.ok(elapsed < 10_000, `and the call returns without the 15 seconds of backoff (took ${elapsed}ms)`);

console.log(`\npolite timing test: 9 passed (challenged retries took ${elapsed}ms with zeroed bases)`);
})().catch((err) => {
  globalThis.fetch = realFetch;
  console.error(err);
  process.exit(1);
});
