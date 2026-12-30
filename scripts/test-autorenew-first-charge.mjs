/**
 * scripts/test-autorenew-first-charge.mjs
 *
 * Gate for 20261230g_autorenew_first_charge.sql: a discounted first month is one payment at a lower amount,
 * not a different plan price. The first cycle on such a mandate accepts the first charge once; every cycle
 * after it accepts only the recurring amount; a mandate with no first charge behaves exactly as 20261229d.
 *
 * Fails on today's code. The first check applies 20261229d and proves the defect: record the discounted first
 * charge the way the create route will, and the first cycle is refused PLAN_AMOUNT_MISMATCH because the agreed
 * amount resolves to the one-off charge. The new migration is applied after that, and the same mandate must
 * then grant, renew at the recurring amount, and refuse the first charge a second time.
 *
 * Same safety posture as scripts/test-autorenew-agreed-amount.mjs: initdb into a fresh temp directory,
 * 127.0.0.1 only, random port, trust auth, deleted afterwards. Never takes a connection URL and ignores
 * PG* / DATABASE_URL. Nothing is ever applied to Supabase.
 *
 * Prerequisites (local only; nothing added to package.json):
 *   - PostgreSQL server binaries (initdb, pg_ctl) and psql on PATH or in PG_BIN
 *
 * Exit: 0 all checks passed; 1 a check failed; 2 environment refused / prerequisites missing.
 */
import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const refuse = (msg) => {
  console.error(`REFUSED: ${msg}`);
  process.exit(2);
};
const argv = process.argv.slice(2);
if (argv.some((a) => /^--(url|host|connection|database-url|dsn)\b/i.test(a) || /^postgres(ql)?:\/\//i.test(a))) {
  refuse("this runner never connects to a given database or URL; it only uses a cluster it creates itself.");
}
for (const k of ["DATABASE_URL", "PGHOST", "PGHOSTADDR", "PGPORT", "PGUSER", "PGPASSWORD", "PGDATABASE", "PGSERVICE"]) delete process.env[k];

function findBin(name) {
  const exe = process.platform === "win32" ? `${name}.exe` : name;
  const dirs = [process.env.PG_BIN, ...(process.env.PATH || "").split(path.delimiter)].filter(Boolean);
  for (const d of dirs) if (fs.existsSync(path.join(d, exe))) return path.join(d, exe);
  return refuse(`${exe} not found. Put PostgreSQL server binaries on PATH or set PG_BIN.`);
}
const INITDB = findBin("initdb");
const PG_CTL = findBin("pg_ctl");
const PSQL = findBin("psql");

const MIG_DIR = path.resolve(__dirname, "../supabase/migrations");
const OLD_MIGRATION = fs.readFileSync(path.join(MIG_DIR, "20261115a_autorenew.sql"), "utf8");
const LIVE_MIGRATION = fs.readFileSync(path.join(MIG_DIR, "20261218a_fulfil_renewal_after_promo_grant.sql"), "utf8");
// The definition this migration is based on: the agreed amount, not today's plan price.
const BASE_MIGRATION = fs.readFileSync(path.join(MIG_DIR, "20261229d_autorenew_agreed_amount.sql"), "utf8");
const NEW_MIGRATION = fs.readFileSync(path.join(MIG_DIR, "20261230g_autorenew_first_charge.sql"), "utf8");

// Minimal shapes of the tables the migration reads and writes (columns per its pre-flight checks)
const BASELINE = `
  CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN;
  CREATE TABLE public.plans (code text PRIMARY KEY, is_active boolean NOT NULL DEFAULT true, price_paise int NOT NULL, duration_days int NOT NULL);
  CREATE TABLE public.subscriptions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid UNIQUE NOT NULL, subscription_id text, plan_id text,
    provider text, status text, current_period_start timestamptz, current_period_end timestamptz,
    cancel_at_period_end boolean DEFAULT false, grace_period_end timestamptz, metadata jsonb NOT NULL DEFAULT '{}',
    currency text, amount numeric, updated_at timestamptz, created_at timestamptz DEFAULT now());
  CREATE TABLE public.payment_orders (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, provider_order_id text, provider text,
    mode text, status text, plan_code text, addon_code text, amount_paise int, currency text DEFAULT 'INR',
    paid_at timestamptz, created_at timestamptz DEFAULT now());
  CREATE TABLE public.blocked_users (user_id uuid PRIMARY KEY);
  CREATE TABLE public.user_addon_credits (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, pack_code text,
    sets_total int, sets_remaining int, expires_at timestamptz, order_id uuid UNIQUE, created_at timestamptz);
  CREATE TABLE public.addon_packs (code text PRIMARY KEY, sets int, validity_days int);
  CREATE TABLE public.webhook_events (event_id text PRIMARY KEY, provider text, event_type text);
  INSERT INTO public.plans (code, price_paise, duration_days) VALUES ('weekly', 49900, 7), ('monthly', 79900, 30), ('quarterly', 179900, 90);
`;

const freePort = () =>
  new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });

let passed = 0;
let failed = 0;
async function check(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    failed++;
    console.log(`  ✗ ${name}\n      ${e?.message || e}`);
  }
}

async function main() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "cm-autorenew-first-"));
  const dataDir = path.join(base, "data");
  const init = spawnSync(INITDB, ["-D", dataDir, "-U", "postgres", "-A", "trust", "-E", "UTF8", "--no-instructions"], { encoding: "utf8" });
  if (init.status !== 0) refuse(`initdb failed: ${(init.stderr || init.stdout).slice(0, 400)}`);
  const port = await freePort();
  const opts = `-p ${port} -c listen_addresses=127.0.0.1 -c unix_socket_directories=`;
  const start = spawnSync(PG_CTL, ["-D", dataDir, "-o", opts, "-l", path.join(base, "server.log"), "-w", "-t", "60", "start"], { stdio: "ignore" });
  if (start.status !== 0) refuse(`pg_ctl start failed (status ${start.status})`);
  const stop = () => {
    spawnSync(PG_CTL, ["-D", dataDir, "-m", "fast", "-w", "stop"], { stdio: "ignore" });
    fs.rmSync(base, { recursive: true, force: true }); // our own mkdtemp directory only
  };

  const psql = (sql) => {
    const res = spawnSync(PSQL, ["-X", "-q", "-t", "-A", "-v", "ON_ERROR_STOP=1", "-h", "127.0.0.1", "-p", String(port), "-U", "postgres", "-d", "postgres", "-f", "-"], {
      input: sql,
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
    });
    if (res.status !== 0) throw new Error(`psql failed (${res.status}): ${(res.stderr || res.stdout || "").slice(0, 800)}`);
    return (res.stdout || "").trim();
  };

  try {
    const where = psql(`SELECT current_setting('data_directory') || '|' || inet_server_addr()::text;`).split("\n").pop();
    const [dir, addr] = where.split("|");
    if (path.resolve(dir).toLowerCase() !== path.resolve(dataDir).toLowerCase() || !String(addr).startsWith("127.0.0.1")) {
      refuse("connected server is not the disposable cluster");
    }

    const renew = (subId, paymentId, amount, ts, mode = "live") => {
      const amountSql = amount === null ? "NULL" : String(amount);
      const out = psql(
        `SELECT public.fulfil_subscription_renewal('${subId}', '${paymentId}', '${mode}', ${amountSql}, ${ts})::text;`
      );
      return JSON.parse(out.split("\n").pop());
    };
    const subRow = (userId) => {
      const out = psql(`SELECT row_to_json(s)::text FROM public.subscriptions s WHERE user_id = '${userId}';`);
      const line = out.split("\n").pop();
      return line ? JSON.parse(line) : undefined;
    };
    const daysLeft = (end) => Math.round((new Date(end).getTime() - Date.now()) / 86_400_000);

    // A discounted mandate as the create route will write it: the subscription row carries the two amounts,
    // and the order row carries the first charge (which is what 20261229d reads as the agreed amount).
    const newDiscountedMandate = (subId, planCode, firstCharge, recurring, mode = "live") => {
      const meta = JSON.stringify({ mode, first_charge_paise: firstCharge, recurring_paise: recurring }).replace(/'/g, "''");
      return psql(
        `WITH u AS (
           INSERT INTO public.subscriptions (user_id, subscription_id, plan_id, provider, status, metadata, currency, amount)
           VALUES (gen_random_uuid(), '${subId}', '${planCode}', 'razorpay', 'created', '${meta}'::jsonb, 'INR', NULL)
           RETURNING user_id
         )
         INSERT INTO public.payment_orders (user_id, provider_order_id, provider, mode, status, plan_code, amount_paise)
         SELECT user_id, '${subId}', 'razorpay', '${mode}', 'created', '${planCode}', ${firstCharge} FROM u
         RETURNING user_id::text;`
      );
    };
    const newPlainMandate = (subId, planCode, amount, mode = "live") =>
      psql(
        `INSERT INTO public.payment_orders (user_id, provider_order_id, provider, mode, status, plan_code, amount_paise)
         VALUES (gen_random_uuid(), '${subId}', 'razorpay', '${mode}', 'created', '${planCode}', ${amount})
         RETURNING user_id::text;`
      );

    const t0 = 1_800_000_000;

    psql(BASELINE);
    psql(OLD_MIGRATION);
    psql(LIVE_MIGRATION);
    psql(BASE_MIGRATION);

    // ---- Today's code (20261229d): the defect, proved on the function the live webhook calls today ----
    await check("TODAY: the first cycle grants, then every renewal is refused because the agreed amount is the one-off charge", async () => {
      const user = newDiscountedMandate("sub_today_discount", "monthly", 47900, 79900);
      const first = renew("sub_today_discount", "pay_today_discount_1", 47900, t0);
      assert.strictEqual(first.success, true, `the discounted first charge is accepted today: ${JSON.stringify(first)}`);
      assert.strictEqual(first.agreed_amount_source, "payment_orders.amount_paise");
      assert.strictEqual(first.agreed_amount_paise, 47900, "the agreed amount resolved to the one-off first charge");
      assert.strictEqual(daysLeft(subRow(user).current_period_end), 30, "one month was granted for the first charge");

      // Next month the mandate charges the recurring amount, which is not the amount 20261229d recorded.
      const renewal = renew("sub_today_discount", "pay_today_discount_2", 79900, t0 + 60);
      assert.strictEqual(renewal.success, false, `expected 20261229d to refuse the renewal, got ${JSON.stringify(renewal)}`);
      assert.strictEqual(renewal.code, "PLAN_AMOUNT_MISMATCH");
      assert.match(renewal.error, /agreed amount 47900/);
      assert.strictEqual(daysLeft(subRow(user).current_period_end), 30, "no second month: the paid buyer lapses a month after buying");
    });

    // ---- The fix ----
    psql(NEW_MIGRATION);

    await check("FIX: the migration re-applies as a no-op and keeps the same signature and grants", async () => {
      psql(NEW_MIGRATION);
      const sig = "public.fulfil_subscription_renewal(text, text, text, numeric, numeric)";
      const out = psql(
        `SELECT has_function_privilege('anon', '${sig}', 'EXECUTE')::text || ',' || has_function_privilege('authenticated', '${sig}', 'EXECUTE')::text || ',' || has_function_privilege('service_role', '${sig}', 'EXECUTE')::text;`
      );
      assert.strictEqual(out.split("\n").pop(), "false,false,true");
    });

    // Per plan: the same rule, each plan's own numbers. This is the scope the owner set.
    const plans = [
      { code: "weekly", first: 29900, recurring: 49900, days: 7 },
      { code: "monthly", first: 47900, recurring: 79900, days: 30 },
      { code: "quarterly", first: 107900, recurring: 179900, days: 90 },
    ];

    for (const p of plans) {
      await check(`FIX ${p.code}: the discounted first charge grants once, and the row records the recurring amount`, async () => {
        const subId = `sub_first_${p.code}`;
        const user = newDiscountedMandate(subId, p.code, p.first, p.recurring);
        const first = renew(subId, `pay_first_${p.code}_1`, p.first, t0);
        assert.strictEqual(first.success, true, JSON.stringify(first));
        assert.strictEqual(first.first_charge_applied, true, "the first charge was spent by this grant");
        assert.strictEqual(first.refund_due_paise, null, "nothing is owed when the discounted amount was charged");
        assert.strictEqual(first.duration_days, p.days);
        const row = subRow(user);
        assert.strictEqual(daysLeft(row.current_period_end), p.days, "the first cycle granted its period");
        assert.strictEqual(Number(row.amount), p.recurring, "the row records what a renewal costs, not the first charge");
        assert.strictEqual(row.metadata.agreed_amount_paise, p.recurring);
        assert.strictEqual(row.metadata.first_charge_paise, p.first);
        assert.ok(row.metadata.first_charge_applied_at, "the first charge is marked spent");
      });

      await check(`FIX ${p.code}: the next cycle at the recurring amount renews, and a third one does too`, async () => {
        const subId = `sub_first_${p.code}`;
        const user = subRow(
          psql(`SELECT user_id::text FROM public.subscriptions WHERE subscription_id = '${subId}';`)
        ).user_id;
        const second = renew(subId, `pay_first_${p.code}_2`, p.recurring, t0 + 60);
        assert.strictEqual(second.success, true, `the renewal must succeed: ${JSON.stringify(second)}`);
        assert.strictEqual(second.first_charge_applied, false, "the first charge is not offered again");
        assert.strictEqual(daysLeft(subRow(user).current_period_end), p.days * 2);
        const third = renew(subId, `pay_first_${p.code}_3`, p.recurring, t0 + 120);
        assert.strictEqual(third.success, true, JSON.stringify(third));
        assert.strictEqual(daysLeft(subRow(user).current_period_end), p.days * 3);
      });

      await check(`FIX ${p.code}: CONTROL - the first charge is refused once it has been spent`, async () => {
        const subId = `sub_first_${p.code}`;
        const before = subRow(psql(`SELECT user_id::text FROM public.subscriptions WHERE subscription_id = '${subId}';`)).current_period_end;
        const again = renew(subId, `pay_first_${p.code}_again`, p.first, t0 + 180);
        assert.strictEqual(again.success, false, `a second first charge must be refused: ${JSON.stringify(again)}`);
        assert.strictEqual(again.code, "PLAN_AMOUNT_MISMATCH");
        assert.match(again.error, new RegExp(`recurring amount ${p.recurring}`), "the refusal names the recurring amount");
        const after = subRow(psql(`SELECT user_id::text FROM public.subscriptions WHERE subscription_id = '${subId}';`)).current_period_end;
        assert.strictEqual(after, before, "no period was granted for the spent first charge");
      });
    }

    await check("FIX: charged the full price on the first cycle - access granted, the difference recorded for a refund", async () => {
      const user = newDiscountedMandate("sub_first_fullprice", "monthly", 47900, 79900);
      const first = renew("sub_first_fullprice", "pay_fullprice_1", 79900, t0);
      assert.strictEqual(first.success, true, `a buyer who paid full price must be granted: ${JSON.stringify(first)}`);
      assert.strictEqual(first.first_charge_applied, true);
      assert.strictEqual(first.refund_due_paise, 32000, "79900 - 47900 is recorded as refund due");
      const row = subRow(user);
      assert.strictEqual(row.metadata.first_charge_refund_due_paise, 32000);
      assert.strictEqual(Number(row.amount), 79900);
      assert.strictEqual(daysLeft(row.current_period_end), 30);
      const next = renew("sub_first_fullprice", "pay_fullprice_2", 79900, t0 + 60);
      assert.strictEqual(next.success, true, JSON.stringify(next));
      assert.strictEqual(next.refund_due_paise, null, "the refund record is a first-cycle fact, not a per-cycle one");
      assert.strictEqual(daysLeft(subRow(user).current_period_end), 60);
    });

    await check("FIX: CONTROL - an amount that is neither the first charge nor the recurring amount is refused", async () => {
      const user = newDiscountedMandate("sub_first_wrong", "monthly", 47900, 79900);
      const wrong = renew("sub_first_wrong", "pay_first_wrong_1", 50000, t0);
      assert.strictEqual(wrong.success, false, JSON.stringify(wrong));
      assert.strictEqual(wrong.code, "PLAN_AMOUNT_MISMATCH");
      assert.match(wrong.error, /neither the first charge 47900 nor the recurring amount 79900/);
      const row = subRow(user);
      assert.strictEqual(row.current_period_end, null, "nothing was granted");
      assert.strictEqual(row.metadata.first_charge_applied_at, undefined, "the first charge was not spent");
    });

    await check("FIX: CONTROL - no first_charge_paise behaves exactly as 20261229d", async () => {
      const user = newPlainMandate("sub_plain", "monthly", 79900);
      const first = renew("sub_plain", "pay_plain_1", 79900, t0);
      assert.strictEqual(first.success, true, JSON.stringify(first));
      assert.strictEqual(first.first_charge_paise, null, "nothing is invented when none was stored");
      assert.strictEqual(first.first_charge_applied, false);
      assert.strictEqual(Number(subRow(user).amount), 79900);
      const wrong = renew("sub_plain", "pay_plain_2", 79901, t0 + 60);
      assert.strictEqual(wrong.success, false, JSON.stringify(wrong));
      assert.strictEqual(wrong.code, "PLAN_AMOUNT_MISMATCH");
      assert.match(wrong.error, /does not match agreed amount 79900/, "the 20261229d refusal is unchanged");
      assert.strictEqual(daysLeft(subRow(user).current_period_end), 30);
    });

    await check("FIX: CONTROL - a mandate with no recorded amount still fails closed with AGREED_AMOUNT_UNKNOWN", async () => {
      const user = psql(
        `INSERT INTO public.subscriptions (user_id, subscription_id, plan_id, provider, status, metadata, currency, amount)
         VALUES (gen_random_uuid(), 'sub_no_amount_first', 'monthly', 'razorpay', 'active', '{"mode":"live"}'::jsonb, 'INR', 79900)
         RETURNING user_id::text;`
      );
      const res = renew("sub_no_amount_first", "pay_no_amount_first_1", 79900, t0);
      assert.strictEqual(res.success, false, JSON.stringify(res));
      assert.strictEqual(res.code, "AGREED_AMOUNT_UNKNOWN");
      assert.strictEqual(subRow(user).current_period_end, null);
    });

    await check("FIX: the same first payment twice is already_processed, and no second period is granted", async () => {
      const user = newDiscountedMandate("sub_first_idem", "monthly", 47900, 79900);
      const first = renew("sub_first_idem", "pay_idem_1", 47900, t0);
      assert.strictEqual(first.success, true, JSON.stringify(first));
      const again = renew("sub_first_idem", "pay_idem_1", 47900, t0 + 5);
      assert.strictEqual(again.success, true, JSON.stringify(again));
      assert.strictEqual(again.already_processed, true);
      assert.strictEqual(daysLeft(subRow(user).current_period_end), 30, "the duplicate granted nothing");
    });

    await check("FIX: test mode is unchanged - marks the order paid and grants nothing", async () => {
      const user = newDiscountedMandate("sub_first_test", "monthly", 47900, 79900, "test");
      const res = renew("sub_first_test", "pay_first_test_1", 47900, t0, "test");
      assert.deepStrictEqual([res.success, res.test_mode, res.is_pro], [true, true, false]);
      assert.strictEqual(subRow(user).current_period_end, null);
      assert.strictEqual(subRow(user).metadata.first_charge_applied_at, undefined);
    });
  } finally {
    stop();
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
