/**
 * The wiring between the ingest loop and the model: the step that turns an AI category answer into a job row.
 *
 * Why this suite exists: the module's own tests (src/lib/ingest/__tests__/aiEnrichment.test.ts) prove the pass
 * behaves, and they all passed while the call site in scripts/ingest.ts could be deleted with every suite still
 * green. The gap was the wiring, not the logic, so this suite drives the exported step directly and then reads
 * ingest.ts to assert the loop still calls it. A perfect step that nothing calls is the same bug as no step.
 *
 * Four properties, in the order that matters if one breaks:
 *   1. an answer lands on the row it was given, not on a neighbour;
 *   2. role_category is recomputed from the new category rather than left as the rules derived it from 'other';
 *   3. a row the rules settled is untouched;
 *   4. a runner that throws is recorded as a degradation and does not take the source down with it.
 */
import * as fs from 'fs';
import * as path from 'path';
import { applyAiCategoryEnrichment, __getDegradedFeaturesForTests, __setDegradedFeatureForTests } from './ingest';
import type { NormalizedJob } from './types';

let passed = 0;
let failed = 0;

function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) {
    passed++;
    console.log(`PASS ${name}`);
  } else {
    failed++;
    console.log(`FAIL ${name}${detail === undefined ? '' : ` -> ${JSON.stringify(detail).slice(0, 600)}`}`);
  }
}

const job = (over: Partial<NormalizedJob> = {}): NormalizedJob =>
  ({
    title: 'Warehouse Operations Lead',
    company: 'Fixture Co',
    description: 'Lead a warehouse team.',
    category: 'other',
    role_category: 'OTHER',
    skills: [],
    ...over,
  } as NormalizedJob);

/** A runner that answers for the rows it is given, in the order given. */
const answeringRunner = (answers: Record<number, { category: string; evidence: string }>) => {
  const calls: number[] = [];
  return {
    calls,
    async enrich(jobs: NormalizedJob[]) {
      calls.push(jobs.length);
      return Object.entries(answers).map(([index, a]) => ({
        index: Number(index),
        category: a.category as never,
        evidence: a.evidence,
        reason: 'category-other' as const,
      }));
    },
  };
};

async function main() {
  // ---------------------------------------------------------------- 1 + 2 + 3
  __setDegradedFeatureForTests('ai category enrichment', null);
  const settled = job({ title: 'Senior Backend Engineer', category: 'engineering', role_category: 'SDE' });
  const ambiguous = job();
  const rows = [settled, ambiguous];
  // 'ai' is chosen because the role class it maps to (AI_ML) differs from the OTHER the rules left behind, so the
  // recompute is visible rather than coincidentally equal.
  const runner = answeringRunner({ 1: { category: 'ai', evidence: 'Lead a warehouse team' } });

  const result = await applyAiCategoryEnrichment(rows, runner);

  check('the step reports one applied row', result.applied === 1, result);
  check('it did not record a degradation', result.degraded === null, result);
  check('the answer landed on the row it was given', ambiguous.category === 'ai', ambiguous.category);
  check(
    'role_category was recomputed from the new category, not left as OTHER',
    ambiguous.role_category === 'AI_ML',
    ambiguous.role_category
  );
  check(
    'the settled row is untouched',
    settled.category === 'engineering' && settled.role_category === 'SDE',
    { category: settled.category, role_category: settled.role_category }
  );
  check('the runner was called once with both rows', runner.calls.length === 1 && runner.calls[0] === 2, runner.calls);

  // The same rule the module applies, from the other side: an index that is not in the batch writes nowhere.
  const strayRows = [job(), job()];
  const stray = await applyAiCategoryEnrichment(strayRows, answeringRunner({ 9: { category: 'sales', evidence: 'x y z' } }));
  check('an answer for a row that is not in the batch writes nothing', stray.applied === 0 && strayRows.every((r) => r.category === 'other'), stray);

  // ---------------------------------------------------------------- 4
  __setDegradedFeatureForTests('ai category enrichment', null);
  const survivors = [job(), job()];
  const throwing = {
    async enrich() {
      throw new Error('pool exhausted at key #1');
    },
  };
  const degraded = await applyAiCategoryEnrichment(survivors, throwing);
  check('a throwing runner does not throw out of the step', degraded.applied === 0, degraded);
  check('it reports the reason', /pool exhausted/.test(String(degraded.degraded)), degraded);
  check('the rows keep their rules answers', survivors.every((r) => r.category === 'other'));
  const recorded = __getDegradedFeaturesForTests();
  check(
    'the throw is recorded as a degraded feature, so the run row says why',
    recorded.get('ai category enrichment') === 'pool exhausted at key #1',
    [...recorded.entries()]
  );

  // ---------------------------------------------------------------- the call site itself
  const source = fs.readFileSync(path.join(__dirname, 'ingest.ts'), 'utf8');
  check(
    'the ingest loop calls the step with the rows it is about to write',
    /await applyAiCategoryEnrichment\(validJobs,\s*getAiEnrichmentRunner\(\)\)/.test(source)
  );
  check(
    'the call site sits in the source loop, before the write batch',
    source.indexOf('applyAiCategoryEnrichment(validJobs') > 0 &&
      source.indexOf('applyAiCategoryEnrichment(validJobs') < source.indexOf('const batchSize = 50')
  );
  check(
    'the write path exists in exactly one place, the exported step',
    (source.match(/target\.role_category = detectRoleCategory\(target\.title/g) ?? []).length === 1
  );

  console.log(`\n${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
