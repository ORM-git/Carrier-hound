/**
 * /api/health must be able to fail (30 Dec 2026).
 *
 * It answered `{"status":"ok"}` while search returned 503 and radar returned 500 during the 29 Dec database pause. The
 * cells below point the probe at a read that errors, rejects, or never settles, and assert the body a monitor reads -
 * the degraded shape - rather than observing a healthy response and calling the endpoint proved.
 *
 * Offline: no database, no network.
 * Run: node --experimental-strip-types scripts/test-health-degraded.ts
 */
import { healthBody, probeWithTimeout } from "../src/lib/health/probe.ts";

let failures = 0;
let checks = 0;
function check(name: string, ok: boolean, detail?: string) {
  checks += 1;
  if (ok) return;
  failures += 1;
  console.error(`✗ ${name}${detail ? `\n    ${detail}` : ""}`);
}

const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

async function main() {
  check("a clean read is healthy", (await probeWithTimeout(async () => ({ error: null }), 50)) === true);
  check("an error result is not healthy", (await probeWithTimeout(async () => ({ error: { message: "boom" } }), 50)) === false);
  check("a rejected read is not healthy", (await probeWithTimeout(async () => { throw new Error("connect ECONNREFUSED"); }, 50)) === false);
  check("a read that never settles is not healthy", (await probeWithTimeout(() => new Promise(() => {}), 20)) === false);

  // The degraded body, which is the thing a monitor reads.
  check("a healthy probe reads ok", equal(healthBody(true), { status: "ok", db: "ok" }));
  check("a failed probe reads degraded, not ok", equal(healthBody(false), { status: "degraded", db: "unavailable" }), JSON.stringify(healthBody(false)));

  // The timeout must not outlive the answer: a fast read returns without waiting the budget.
  const started = Date.now();
  await probeWithTimeout(async () => ({ error: null }), 5000);
  check("a clean read returns without waiting the timeout", Date.now() - started < 1000, `${Date.now() - started}ms`);

  console.log(`\n${checks - failures} passed, ${failures} failed`);
  if (failures > 0) process.exit(1);
}

void main();
