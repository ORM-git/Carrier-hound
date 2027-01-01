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
import * as os from 'os';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { decideLinkAction, planExpiries, passVerdict, safetyVerdict } from './lib/deadLinkPolicy';
import { applyExpiries, clearDeadLinks, loadRecheckRows, stalePage, stampChecked } from './expire-dead-links';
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
    check('the guard is enforced before any write', src.indexOf('passVerdict(') > 0 && src.indexOf('passVerdict(') < callAt);
  }

  // 7. The two-arm guard (28 Dec 2026). One share was asked to catch a broken checker AND stop a mass delete; against
  //    the stale cohort the pass deliberately reads, 5% can never be met, so it stopped the correction instead of the
  //    accident. The control arm measures the checker, the stale arm is bounded by a ceiling.
  check('a control sample over 5% stops the run', passVerdict({ controlExpire: 3, controlRead: 50, staleExpire: 100, staleRead: 500 }).allowed === false,
    passVerdict({ controlExpire: 3, controlRead: 50, staleExpire: 100, staleRead: 500 }));
  check('and says which arm stopped it', passVerdict({ controlExpire: 3, controlRead: 50, staleExpire: 100, staleRead: 500 }).stop === 'control',
    passVerdict({ controlExpire: 3, controlRead: 50, staleExpire: 100, staleRead: 500 }));
  check('a control sample exactly at 5% is inside the share', passVerdict({ controlExpire: 2, controlRead: 40, staleExpire: 100, staleRead: 500 }).allowed === true,
    passVerdict({ controlExpire: 2, controlRead: 40, staleExpire: 100, staleRead: 500 }));
  check('a clean control lets a 20% stale cohort write', passVerdict({ controlExpire: 0, controlRead: 50, staleExpire: 100, staleRead: 500 }).allowed === true,
    passVerdict({ controlExpire: 0, controlRead: 50, staleExpire: 100, staleRead: 500 }));
  check('a stale cohort over the 40% ceiling stops the run', passVerdict({ controlExpire: 0, controlRead: 50, staleExpire: 205, staleRead: 500 }).allowed === false,
    passVerdict({ controlExpire: 0, controlRead: 50, staleExpire: 205, staleRead: 500 }));
  check('and says the ceiling stopped it', passVerdict({ controlExpire: 0, controlRead: 50, staleExpire: 205, staleRead: 500 }).stop === 'cap');
  check('no control sample stops the run', passVerdict({ controlExpire: 0, controlRead: 0, staleExpire: 1, staleRead: 500 }).allowed === false);
  check('and never reads as a pass', passVerdict({ controlExpire: 0, controlRead: 0, staleExpire: 0, staleRead: 500 }).stop === 'control');

  // 8. End to end through the CLI, both arms. A raised share plus a write-first ordering would be the worst of both;
  //    these two cells prove the verdict is reached before any write and that each arm decides on its own population.
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dead-link-'));
    const build = (name: string, stale: { dead: number; alive: number }, control: { dead: number; alive: number }) => {
      const jobs: any[] = [];
      const controlRows: any[] = [];
      const responses: Record<string, { status: number }> = {};
      const dns: Record<string, string> = {};
      const mk = (prefix: string, i: number, dead: boolean) => {
        const url = `https://${prefix}${i}.example/jobs/${i}`;
        dns[`${prefix}${i}.example`] = '93.184.216.34';
        responses[`HEAD ${url}`] = { status: dead ? 404 : 200 };
        return { id: `${prefix}${i}`, title: 'Role', company: 'Co', apply_url: url, source: 'htmllist',
          last_seen_at: '2026-12-01T00:00:00Z', posted_at: null, first_seen_at: null };
      };
      for (let i = 0; i < stale.dead; i++) jobs.push(mk('s', i, true));
      for (let i = 0; i < stale.alive; i++) jobs.push(mk('s', stale.dead + i, false));
      for (let i = 0; i < control.dead; i++) controlRows.push(mk('c', i, true));
      for (let i = 0; i < control.alive; i++) controlRows.push(mk('c', control.dead + i, false));
      const file = path.join(dir, `${name}.json`);
      fs.writeFileSync(file, JSON.stringify({ dns, responses, jobs, control: controlRows }, null, 2));
      return file;
    };
    const run = (file: string, apply: boolean) => {
      const args = ['tsx', path.join(__dirname, 'expire-dead-links.ts'), '--fixture', file];
      if (apply) args.push('--apply');
      const res = spawnSync('npx', args, { encoding: 'utf8', env: { ...process.env, NEXT_PUBLIC_SUPABASE_URL: '', SUPABASE_SERVICE_ROLE_KEY: '' } });
      return { status: res.status, out: `${res.stdout}${res.stderr}`, stdout: res.stdout ?? '' };
    };

    // A clean control with a stale cohort at 20%: the guard must now let it through to the write path.
    const allowed = run(build('stale20', { dead: 10, alive: 40 }, { dead: 0, alive: 50 }), true);
    check('a clean control lets a 20% stale cohort reach the write path', /Safety:\s+ALLOWED/.test(allowed.stdout), allowed.stdout.slice(-500));
    check('and it is not refused by the guard', !/refusing to write/.test(allowed.out), allowed.out.slice(-400));

    // A control sample over 5%: the whole run must stop, and stop before writing anything.
    const stopped = run(build('controlbreach', { dead: 10, alive: 40 }, { dead: 5, alive: 45 }), true);
    check('a control sample over 5% stops the run', stopped.status === 3, { status: stopped.status, tail: stopped.out.slice(-400) });
    check('and says it refused to write', /refusing to write/.test(stopped.out), stopped.out.slice(-400));
    check('and writes nothing', !/Expired \d+ row/.test(stopped.out), stopped.out.slice(-400));

    // A stale cohort over the ceiling: stop and say so, even with a clean control.
    const capped = run(build('stale45', { dead: 45, alive: 55 }, { dead: 0, alive: 50 }), true);
    check('a stale cohort over the ceiling stops the run', capped.status === 3 && /ceiling/.test(capped.out), { status: capped.status, tail: capped.out.slice(-300) });
  }

  // 9. The queue moves (row 173, 1 Jan 2027). Ordered by last_seen_at alone, a page that answers or a site that refuses us
  //    stayed at the front for ever, so each pass read the same rows.
  {
    const NOW = '2027-01-02T09:52:00.000Z';
    type Row = { id: string; last_seen_at: string | null; link_checked_at: string | null };
    /** Records the query, and answers it with the real ordering, so the cells read which rows come first. */
    const reader = (stored: Row[]) => {
      const calls: string[] = [];
      const orders: Array<[keyof Row, boolean]> = [];
      const chain: any = {};
      for (const m of ['select', 'eq', 'in', 'not', 'gte']) chain[m] = (...a: unknown[]) => { calls.push([m, ...a].join(' ')); return chain; };
      chain.order = (col: keyof Row, o: { nullsFirst?: boolean }) => { orders.push([col, Boolean(o?.nullsFirst)]); return chain; };
      const settle = (from: number, to: number) => {
        const rank = (r: Row, [col, nullsFirst]: [keyof Row, boolean]) => (r[col] === null ? (nullsFirst ? '' : '~') : String(r[col]));
        const data = [...stored].sort((a, b) => {
          for (const o of orders) { const d = rank(a, o).localeCompare(rank(b, o)); if (d !== 0) return d; }
          return 0;
        }).slice(from, to);
        return Promise.resolve({ data, error: null });
      };
      chain.range = (from: number, to: number) => settle(from, to + 1);
      chain.limit = (n: number) => settle(0, n);
      return { client: { from: () => chain }, calls, orders };
    };
    const rows: Row[] = [
      { id: 'stuck', last_seen_at: '2026-11-01', link_checked_at: '2027-01-01' },
      { id: 'never-old', last_seen_at: '2026-12-01', link_checked_at: null },
      { id: 'never-new', last_seen_at: '2026-12-30', link_checked_at: null },
      { id: 'checked-before', last_seen_at: '2026-12-31', link_checked_at: '2026-12-31' },
    ];
    const moved = (await stalePage(reader(rows).client, ['htmllist'], 0, true)).data.map((r: Row) => r.id).join();
    check('a row already checked goes behind the rows that never were, and then by age of check', moved === 'never-old,never-new,checked-before,stuck', moved);
    const old = reader(rows);
    const before = (await stalePage(old.client, ['htmllist'], 0, false)).data.map((r: Row) => r.id).join();
    check('without the column the order is the one it was', before === 'stuck,never-old,never-new,checked-before', before);
    check('and the missing column is never named', !old.orders.some(([c]) => c === 'link_checked_at'), old.orders);

    const { client, updates } = fakeClient();
    const out = await stampChecked(client, ['a', 'b'], NOW);
    check('the stamp touches nothing but link_checked_at', JSON.stringify(updates[0]?.patch) === JSON.stringify({ link_checked_at: NOW }), updates[0]?.patch);
    check('and counts what it wrote', out.stamped === 2 && out.failed === 0, out);

    const again = reader(rows);
    await loadRecheckRows(again.client, ['htmllist'], NOW);
    check('the recheck arm reads only closed dead-link rows that were listed this week',
      again.calls.includes('eq is_active false') && again.calls.includes('eq expiry_reason dead-link') && again.calls.includes('gte last_seen_at 2026-12-26T09:52:00.000Z'), again.calls);
  }

  // 10. The reason, and the way back.
  {
    const NOW = '2027-01-02T09:52:00.000Z';
    const stamped = fakeClient();
    await applyExpiries(stamped.client, ['a'], NOW, 50, true);
    const p = stamped.updates[0]?.patch ?? {};
    check('an expiry carries the dead-link reason, its instant and the check', p.expiry_reason === 'dead-link' && p.expired_at === NOW && p.link_checked_at === NOW && p.is_active === false, p);
    const plain = fakeClient();
    await applyExpiries(plain.client, ['a'], NOW);
    check('without the migration the expiry is the one it was, so the CHECK cannot refuse it',
      Object.keys(plain.updates[0]?.patch ?? {}).sort().join() === 'expires_at,is_active,status', plain.updates[0]?.patch);

    // The constraint is widened outside the migrations. If the column lands first, the reason is refused with 23514.
    const patches: Array<Record<string, unknown>> = [];
    const answering = (code: string) => ({
      from: () => ({
        update: (patch: Record<string, unknown>) => {
          patches.push(patch);
          const done: any = { in: () => done, eq: () => done, then: (ok: any) => ok({ error: 'expiry_reason' in patch ? { code, message: code } : null }) };
          return done;
        },
      }),
    });
    const refused = await applyExpiries(answering('23514') as any, ['a', 'b'], NOW, 50, true);
    check('a constraint that refuses the reason still gets the row closed, without the reason, and says how many',
      refused.expired === 2 && refused.failed === 0 && refused.unlabelled === 2 && patches.length === 2 && patches[1].is_active === false && !('expiry_reason' in patches[1]), { refused, patches });
    patches.length = 0;
    const broke = await applyExpiries(answering('57014') as any, ['a'], NOW, 50, true);
    check('any other error is a failed write and is not retried here', broke.failed === 1 && broke.unlabelled === 0 && patches.length === 1, { broke, patches });

    const cleared = fakeClient();
    await clearDeadLinks(cleared.client, ['a'], NOW);
    const c = cleared.updates[0];
    check('a page that answers again loses the reason and is not reopened here', c?.patch.expiry_reason === null && !('is_active' in (c?.patch ?? {})), c?.patch);
    check('and only a closed dead-link row can be cleared',
      c?.filters.some(([, col, v]) => col === 'is_active' && v === false) && c?.filters.some(([, col, v]) => col === 'expiry_reason' && v === 'dead-link'), c?.filters);

    const src = fs.readFileSync(path.join(__dirname, 'expire-dead-links.ts'), 'utf8');
    const refusedAt = src.indexOf('if (!verdict.allowed) {');
    check('nothing is recorded as checked before the verdict allows the run',
      refusedAt > 0 && src.indexOf('await stampChecked(') > refusedAt && src.indexOf('await clearDeadLinks(') > refusedAt);
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
})().catch((e) => { console.error(e); process.exit(1); });
