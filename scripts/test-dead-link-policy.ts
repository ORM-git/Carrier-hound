/**
 * Row 173: dead links are expired rather than carried as active, and the 403 class has its own handling.
 *
 * The two halves of the close condition are tested separately, because they are different decisions:
 *   - 404/410 is confirmed rot and may expire a row;
 *   - 401/403/429 or a bot challenge is a site refusing us and must never expire a row.
 * Everything else is evidence about a request, not about a page, and keeps the row.
 *
 * Offline: the pass runs against a fixture with no network and no database, and the write path is driven with a
 * fake client. Deleting the 'missing' -> expire mapping reds the plan cells; widening 'expire' to any other
 * category reds the keep cells.
 *
 * Run: npx tsx scripts/test-dead-link-policy.ts
 */
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { decideLinkAction, planExpiries, safetyVerdict } from './lib/deadLinkPolicy';
import { applyExpiries } from './expire-dead-links';
import type { Category } from './lib/apply-link-checker';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.error(`FAIL ${name}${detail === undefined ? '' : ` -> ${JSON.stringify(detail)}`}`); }
}

const ALL_CATEGORIES: Category[] = [
  'reachable', 'missing', 'client_error', 'unsafe_url', 'redirect_failed',
  'blocked_or_challenge', 'server_error', 'unexpected_status', 'timeout', 'transport_error',
];

function fakeClient(error: { message: string } | null = null) {
  const updates: Array<{ patch: Record<string, unknown>; ids: string[]; filters: Array<[string, string, unknown]> }> = [];
  const client = {
    from: (_t: string) => ({
      update: (patch: Record<string, unknown>) => {
        const filters: Array<[string, string, unknown]> = [];
        let ids: string[] = [];
        const chain: any = {
          in: (_col: string, values: string[]) => { ids = values; return chain; },
          eq: (col: string, val: unknown) => { filters.push(['eq', col, val]); return chain; },
          then: (resolve: (v: any) => any) => {
            updates.push({ patch, ids, filters });
            return resolve({ error });
          },
        };
        return chain;
      },
    }),
  };
  return { client: client as any, updates };
}

const row = (id: string, category: Category) => ({ id, company: 'Co', title: 'Engineer', apply_url: `https://x/${id}`, category });

(async () => {
  // 1. The mapping, category by category.
  check('404/410 expires the row', decideLinkAction('missing').action === 'expire', decideLinkAction('missing'));
  check('a 401/403/429 or a challenge keeps the row and marks it blocked',
    decideLinkAction('blocked_or_challenge').action === 'blocked', decideLinkAction('blocked_or_challenge'));
  for (const c of ALL_CATEGORIES.filter((c) => c !== 'missing' && c !== 'blocked_or_challenge')) {
    check(`${c} keeps the row`, decideLinkAction(c).action === 'keep', decideLinkAction(c));
  }
  check('every category has a decision (no silent default)', ALL_CATEGORIES.every((c) => {
    const d = decideLinkAction(c);
    return d.action === 'expire' || d.action === 'keep' || d.action === 'blocked';
  }));

  // 2. The plan splits the three ways and never mixes them.
  {
    const plan = planExpiries([row('a', 'missing'), row('b', 'blocked_or_challenge'), row('c', 'reachable'), row('d', 'timeout'), row('e', 'missing')]);
    check('the plan expires exactly the missing rows', plan.expire.map((r) => r.id).join() === 'a,e', plan.expire.map((r) => r.id));
    check('the plan marks exactly the blocked rows', plan.blocked.map((r) => r.id).join() === 'b', plan.blocked.map((r) => r.id));
    check('everything else is kept', plan.keep.map((r) => r.id).join() === 'c,d', plan.keep.map((r) => r.id));
    check('nothing is unclassified', plan.unclassified.length === 0);
  }

  // 3. The write-path guard.
  check('5 of 100 is inside the share', safetyVerdict(5, 100).allowed === true, safetyVerdict(5, 100));
  check('6 of 100 is over the share', safetyVerdict(6, 100).allowed === false, safetyVerdict(6, 100));
  check('nothing read is never allowed', safetyVerdict(0, 0).allowed === false, safetyVerdict(0, 0));

  // 4. The writer: chunked, conditional on the row still being active, and it reports what it did.
  {
    const { client, updates } = fakeClient();
    const ids = Array.from({ length: 120 }, (_, i) => `id-${i}`);
    const out = await applyExpiries(client, ids, '2026-12-20T10:00:00.000Z', 50);
    check('the write is chunked', updates.length === 3 && updates.every((u) => u.ids.length <= 50), updates.map((u) => u.ids.length));
    check('each chunk sets the same expiry shape',
      updates.every((u) => u.patch.is_active === false && u.patch.status === 'expired' && u.patch.expires_at === '2026-12-20T10:00:00.000Z'), updates[0]?.patch);
    check('the write is conditional on the row still being active',
      updates.every((u) => u.filters.some(([op, col, val]) => op === 'eq' && col === 'is_active' && val === true)), updates[0]?.filters);
    check('the writer counts what it wrote', out.expired === 120 && out.failed === 0, out);
  }
  {
    const { client } = fakeClient({ message: 'boom' });
    const out = await applyExpiries(client, ['a', 'b'], '2026-12-20T10:00:00.000Z', 50);
    check('a failed write is counted, not thrown', out.expired === 0 && out.failed === 2, out);
  }

  // 5. End to end, fixture mode: one 404, one 403, one 200. Dry run by default, so it writes nothing and says so.
  {
    const fixture = path.join(__dirname, 'fixtures', 'dead-link-sample.json');
    const res = spawnSync('npx', ['tsx', path.join(__dirname, 'expire-dead-links.ts'), '--fixture', fixture], { encoding: 'utf8' });
    const out = `${res.stdout}${res.stderr}`;
    check('the pass exits 0 in dry-run mode', res.status === 0, { status: res.status, tail: out.slice(-300) });
    check('it reports one row to expire', /Would expire:\s+1\b/.test(out), out.slice(0, 400));
    check('it reports one row kept as blocked', /Kept, blocked:\s+1\b/.test(out), out.slice(0, 400));
    check('it says it wrote nothing', /DRY RUN: nothing is written/.test(out) && /No writes\. Exit 0\./.test(out), out.slice(-200));
    check('the sample carries the dates that tell dead from old', /last_seen_at=.*posted_at=/.test(out), out.slice(-400));
  }

  // 6. The write path cannot run without --apply: the only call site sits after the dry-run return.
  {
    const src = fs.readFileSync(path.join(__dirname, 'expire-dead-links.ts'), 'utf8');
    const returnAt = src.indexOf('if (!args.apply) {');
    const callAt = src.indexOf('await applyExpiries(');
    check('applyExpiries is only reached after the dry-run return', returnAt > 0 && callAt > returnAt, { returnAt, callAt });
    check('the safety share is enforced before any write', src.indexOf('safetyVerdict(') < callAt);
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
})().catch((e) => { console.error(e); process.exit(1); });
