#!/usr/bin/env npx tsx
/**
 * Row 483: a heavy suite declares its own timeout, and the gate says so when one does not (27 Dec 2026).
 *
 * The case that produced this: `scripts/test-ingest-pglite-integration.ts` is the heaviest suite in the set and ran
 * against the 120 s default in `scripts/lib/test-guard.cjs:436` until 27 Dec, with nothing in the tree saying the cap
 * was a default. A slow CI day would have timed it out and the branch would have shown no reason for it.
 *
 * These cells hold the rule in both directions: a heavy undeclared suite is reported with its basis, and the same suite
 * with a declared timeout is not - because a declared timeout is a decision, whatever its number.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_SUITE_TIMEOUT_MS,
  HEAVY_SUITES,
  HEAVY_SUITES_MEASURED_AT,
  HEAVY_WEIGHT_SHARE,
  SUITES,
  timeoutDeclarationProblems,
} from './suite-runner';

let passed = 0;
const failures: string[] = [];

function check(name: string, condition: boolean, detail?: string): void {
  if (condition) {
    passed++;
    console.log(`PASS ${name}`);
  } else {
    failures.push(name);
    console.log(`FAIL ${name}${detail ? `: ${detail}` : ''}`);
  }
}

const heavy = { name: 'scripts/heavy-fixture.ts', seconds: 75.72 };
const light = { name: 'scripts/light-fixture.ts', seconds: 1.6 };

// 1. A heavy suite with no declared timeout is reported, and the share is against the default cap.
{
  const { problems } = timeoutDeclarationProblems([{ name: heavy.name }], [heavy], '2026-12-18');
  check('a heavy undeclared suite is reported', problems.length === 1, `got ${problems.length}`);
  const [problem] = problems;
  check('the problem names the suite', problem?.name === heavy.name, String(problem?.name));
  check(
    'the share is the weight against the default cap',
    problem?.effectiveMs === DEFAULT_SUITE_TIMEOUT_MS &&
      Math.abs((problem?.share ?? 0) - (heavy.seconds * 1000) / DEFAULT_SUITE_TIMEOUT_MS) < 1e-9,
    `effectiveMs=${problem?.effectiveMs} share=${problem?.share}`
  );
  check('the weight is above the share the rule uses', (heavy.seconds * 1000) / DEFAULT_SUITE_TIMEOUT_MS >= HEAVY_WEIGHT_SHARE);
}

// 2. The same suite WITH a declared timeout is not reported, whatever the number.
{
  const { problems } = timeoutDeclarationProblems([{ name: heavy.name, timeout: 240000 }], [heavy], '2026-12-18');
  check('a heavy suite that declares a timeout is not reported', problems.length === 0, `got ${problems.length}`);
  const tight = timeoutDeclarationProblems([{ name: heavy.name, timeout: 80000 }], [heavy], '2026-12-18');
  check(
    'a declared timeout is a decision, even a tight one',
    tight.problems.length === 0,
    `got ${tight.problems.length}`
  );
}

// 3. A light suite with no declared timeout is not reported.
{
  const { problems } = timeoutDeclarationProblems([{ name: light.name }], [light], '2026-12-18');
  check('a light undeclared suite is not reported', problems.length === 0, `got ${problems.length}`);
}

// 4. The basis travels with the answer, so a reader sees the date rather than a bare percentage.
{
  const { basis } = timeoutDeclarationProblems([{ name: heavy.name }], [heavy], '2026-12-18');
  check('the basis names the registry and its measurement date', /HEAVY_SUITES/.test(basis) && basis.includes('2026-12-18'), basis);
  const real = timeoutDeclarationProblems(SUITES);
  check(
    'the real registry basis carries its declared measurement date',
    real.basis.includes(HEAVY_SUITES_MEASURED_AT),
    real.basis
  );
}

// 5. The tree as it stands passes: every heavy suite that exists today declares a timeout.
{
  const { problems } = timeoutDeclarationProblems(SUITES);
  check(
    'no registered suite is heavy and undeclared',
    problems.length === 0,
    problems.map((p) => `${p.name} ${p.seconds}s = ${Math.round(p.share * 100)}% of ${p.effectiveMs}ms`).join('; ')
  );
}

// 6. The constant this rule compares against is still the guard's own default. If the guard changes, this reds rather
//    than the rule quietly measuring against a cap nobody uses.
{
  const guard = readFileSync(path.join(__dirname, 'lib', 'test-guard.cjs'), 'utf8');
  const match = guard.match(/timeout:\s*suite\.timeout\s*\|\|\s*(\d+)/);
  check('the guard still defaults an undeclared suite to this constant', match !== null, 'no `timeout: suite.timeout || N` in test-guard.cjs');
  check(
    'the guard default and the rule agree',
    match !== null && Number(match[1]) === DEFAULT_SUITE_TIMEOUT_MS,
    `guard=${match?.[1]} rule=${DEFAULT_SUITE_TIMEOUT_MS}`
  );
}

// 7. The registry is not empty: a rule over an empty registry would pass forever.
check('the weight registry has entries', HEAVY_SUITES.length > 0, `got ${HEAVY_SUITES.length}`);

if (failures.length > 0) {
  console.log(`\n${failures.length} check(s) failed:`);
  for (const failure of failures) console.log(`  - ${failure}`);
  process.exit(1);
}
console.log(`\nAll ${passed} checks passed.`);
