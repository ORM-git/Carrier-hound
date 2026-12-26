/**
 * A board read closes stored jobs only when its own completeness verdict is complete (26 Dec 2026).
 *
 * Driven through expireDisappeared and the board-seen plan with verdicts built by evaluateBoardCompleteness itself,
 * so a cell is the real verdict for a real read shape, not a hand-written reason string.
 *
 *   npx tsx scripts/test-ingest-verdict-guard.ts
 */
import assert from 'node:assert';
import { expireDisappeared, boardSeenPlanFor, recordSourceEvidence, type DisappearanceCheck } from './ingest';
import { evaluateBoardCompleteness, type Completeness, type PageAttempt } from '../src/lib/ingestion/fetchEvidence';
import { buildSourceRunEvidence } from '../src/lib/ingestion/sourceRunEvidence';
import { closeAllowedByVerdict, TOTAL_UNKNOWN_CLOSES } from '../src/lib/ingestion/expiryGate';

const ok = (index: number, jobs: number): PageAttempt => ({ index, status: 'ok', httpStatus: 200, jobsReturned: jobs });
const V = {
  complete: evaluateBoardCompleteness({ pages: [ok(0, 3)], reportedTotal: 3, mappedJobs: 3 }),
  singleResponse: evaluateBoardCompleteness({ pages: [ok(0, 3)], reportedTotal: null, mappedJobs: 3, singleResponseSource: true }),
  returnedNotReported: evaluateBoardCompleteness({ pages: [ok(0, 3)], reportedTotal: 4, mappedJobs: 3 }),
  mappedNotReported: evaluateBoardCompleteness({ pages: [ok(0, 4)], reportedTotal: 4, mappedJobs: 3 }),
  pageError: evaluateBoardCompleteness({ pages: [ok(0, 3), { index: 1, status: 'error', httpStatus: 500, jobsReturned: 0 }], reportedTotal: 6, mappedJobs: 3 }),
  noPages: evaluateBoardCompleteness({ pages: [], reportedTotal: null, mappedJobs: 0 }),
  emptyNoTotal: evaluateBoardCompleteness({ pages: [ok(0, 0)], reportedTotal: null, mappedJobs: 0 }),
  pageGap: evaluateBoardCompleteness({ pages: [ok(0, 3), ok(2, 3)], reportedTotal: 6, mappedJobs: 6 }),
  capped: evaluateBoardCompleteness({ pages: [ok(0, 3)], reportedTotal: 3, mappedJobs: 3, capped: true }),
  totalUnknown: evaluateBoardCompleteness({ pages: [ok(0, 3)], reportedTotal: null, mappedJobs: 3 }),
};

function makeClient() {
  const rows = [
    { id: 'id-1', source_id: 'greenhouse:acme', source_job_id: 'k1', is_active: true },
    { id: 'id-2', source_id: 'greenhouse:acme', source_job_id: 'k2', is_active: true },
    { id: 'id-3', source_id: 'greenhouse:acme', source_job_id: 'k3', is_active: true },
    { id: 'id-gone', source_id: 'greenhouse:acme', source_job_id: 'k9', is_active: true },
  ];
  const client: any = {
    rows,
    from() {
      const preds: Array<(r: any) => boolean> = [];
      const chain: any = {
        select: () => chain,
        eq: (c: string, v: any) => (preds.push((r) => r[c] === v), chain),
        in: (c: string, vs: any[]) => (preds.push((r) => vs.includes(r[c])), chain),
        then: (resolve: any) => resolve({ data: rows.filter((r) => preds.every((p) => p(r))).map((r) => ({ ...r })), error: null }),
        update: (payload: any) => ({
          in: (_c: string, ids: string[]) => ({
            then: (resolve: any) => {
              for (const r of rows) if (ids.includes(r.id)) Object.assign(r, payload);
              resolve({ data: [], error: null });
            },
          }),
        }),
      };
      return chain;
    },
  };
  return client;
}
const check = (closeVerdict: Completeness | null | undefined): DisappearanceCheck => ({
  sourceId: 'greenhouse:acme', atsType: 'greenhouse', target: 'acme', companyName: 'Acme', companyId: 'c1',
  returned: new Set(['k1', 'k2', 'k3']), skipReason: null, closeVerdict,
});
async function closes(verdict: Completeness | null | undefined): Promise<boolean> {
  const c = makeClient();
  const log = console.log;
  console.log = () => {};
  try {
    await expireDisappeared(c, [check(verdict)]);
  } finally {
    console.log = log;
  }
  return c.rows.find((r: any) => r.id === 'id-gone').is_active === false;
}

async function main() {
  // The verdicts are what the evaluator says they are, so the cells below test the shapes they name.
  assert.deepStrictEqual(
    [V.returnedNotReported.reason, V.mappedNotReported.reason, V.pageError.reason, V.noPages.reason, V.emptyNoTotal.reason, V.pageGap.reason, V.capped.reason, V.totalUnknown.reason],
    ['total_mismatch', 'total_mismatch', 'page_error', 'no_pages', 'empty_without_reported_total', 'page_gap', 'capped', 'total_unknown'],
  );

  assert.strictEqual(await closes(V.complete), true, 'a complete read (total matches) closes the row it does not list');
  assert.strictEqual(await closes(V.singleResponse), true, 'a declared single-response read closes');

  // total_mismatch is shielded unconditionally, never behind the total_unknown switch.
  assert.strictEqual(await closes(V.returnedNotReported), false, 'returned != reported blocks a close');
  assert.strictEqual(await closes(V.mappedNotReported), false, 'mapped != reported blocks a close');
  assert.strictEqual(closeAllowedByVerdict(V.returnedNotReported, true), false, 'total_mismatch blocks even with the total_unknown switch on');

  for (const [name, v] of [['page_error', V.pageError], ['no_pages', V.noPages], ['empty_without_reported_total', V.emptyNoTotal], ['page_gap', V.pageGap], ['capped', V.capped]] as const) {
    assert.strictEqual(await closes(v), false, `${name} blocks a close`);
  }
  assert.strictEqual(await closes(null), false, 'no verdict blocks a close');
  assert.strictEqual(await closes(undefined), false, 'a check built without a verdict blocks a close');

  assert.strictEqual(TOTAL_UNKNOWN_CLOSES, false, 'the total_unknown switch ships shielding');
  assert.strictEqual(await closes(V.totalUnknown), false, 'total_unknown blocks a close while the switch is off');
  assert.strictEqual(closeAllowedByVerdict(V.totalUnknown, true), true, 'and one switch lets it through');

  // Board-seen: an unproven read still writes its liveness row, and closes nothing.
  const plan = boardSeenPlanFor({ check: check(V.returnedNotReported), ids: [], stats: {} as any, sourceName: 'Acme', fetchInstant: new Date().toISOString() });
  assert.deepStrictEqual([plan.write, plan.expire], [true, false], 'board seen: row written, no expiry, on total_mismatch');
  const planOk = boardSeenPlanFor({ check: check(V.complete), ids: [], stats: {} as any, sourceName: 'Acme', fetchInstant: new Date().toISOString() });
  assert.deepStrictEqual([planOk.write, planOk.expire], [true, true], 'board seen: a complete read is judged');

  // Identity: the evidence object built once is the one persisted, not a rebuild, so the verdict the guard holds
  // (evidence.completeness) is the verdict the row records.
  const evidence = buildSourceRunEvidence({
    source: 'greenhouse', board: 'acme', startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(),
    outcome: { ok: true, fetched: 3, mapped: 3 }, report: { pages: [ok(0, 3)], reportedTotal: 4 },
  });
  const guardHolds = check(evidence.completeness).closeVerdict;
  let persisted: any = null;
  await recordSourceEvidence({ rpc: async (_name: string, args: any) => ((persisted = args.p), { data: 'id', error: null }) } as any, evidence);
  assert.strictEqual(persisted, evidence, 'the persisted evidence is the object built once');
  assert.strictEqual(persisted.completeness, guardHolds, 'and its verdict is the very object the guard holds');
  assert.strictEqual(guardHolds?.complete, false, 'which here says total_mismatch');

  console.log('verdict guard: all passed');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
