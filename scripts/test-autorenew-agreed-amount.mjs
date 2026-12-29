/**
 * scripts/test-autorenew-agreed-amount.mjs
 *
 * Gate for 20261229d_autorenew_agreed_amount.sql: a renewal is keyed to the amount the customer agreed
 * to at purchase, not to today's plans.price_paise.
 *
 * Fails on today's code. The first check applies only 20261115a_autorenew.sql and proves the live defect:
 * change the plan price, renew at the amount the mandate actually charges, and the old function refuses
 * the cycle with PLAN_AMOUNT_MISMATCH. The new migration is applied after that, and the same scenario
 * must then succeed while a genuinely wrong amount is still refused.
 *
 * Same safety posture as scripts/test-autorenew-plans-postgres.ts: initdb into a fresh temp directory,
 * 127.0.0.1 only, random port, trust auth, deleted afterwards. Never takes a connection URL and ignores
 * PG* / DATABASE_URL. Nothing is ever applied to Supabase.
 *
 * Driven through psql on purpose: the check needs the server binaries anyway, and psql ships with them,
 * so the gate has no npm dependency to install before it can run.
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
// The live definition the webhook calls today: 20261218a, the current live definition, which lets a paid order replace a
// promo-granted subscription row. The new migration is based on this one and must keep that behaviour.
const LIVE_MIGRATION = fs.readFileSync(path.join(MIG_DIR, "20261218a_fulfil_renewal_after_promo_grant.sql"), "utf8");
const NEW_MIGRATION = fs.readFileSync(path.join(MIG_DIR, "20261229d_autorenew_agreed_amount.sql"), "utf8");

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
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "cm-autorenew-agreed-"));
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

    // A mandate created at purchase: the create route writes payment_orders.amount_paise from the
    // Razorpay plan it validated. That row is the record of what the customer agreed to.
    const newMandate = (subId, planCode, agreedAmount, mode = "live") =>
      psql(
        `INSERT INTO public.payment_orders (user_id, provider_order_id, provider, mode, status, plan_code, amount_paise)
         VALUES (gen_random_uuid(), '${subId}', 'razorpay', '${mode}', 'created', '${planCode}', ${agreedAmount})
         RETURNING user_id::text;`
      );

    const t0 = 1_800_000_000;

    psql(BASELINE);
    psql(OLD_MIGRATION);
    psql(LIVE_MIGRATION);

    // ---- Today's code: the defect, proved on the function the live webhook calls today ----
    await check("TODAY: a plan price change breaks a renewal the mandate still charges at the agreed amount", async () => {
      const subId = "sub_today_price_change";
      const user = newMandate(subId, "monthly", 79900);
      const first = renew(subId, "pay_today_1", 79900, t0);
      assert.strictEqual(first.success, true, JSON.stringify(first));

      // Owner raises the monthly plan from Rs 799 to Rs 999. The existing mandate still charges Rs 799.
      psql(`UPDATE public.plans SET price_paise = 99900 WHERE code = 'monthly';`);
      const next = renew(subId, "pay_today_2", 79900, t0 + 60);
      assert.strictEqual(next.success, false, `expected today's code to refuse, got ${JSON.stringify(next)}`);
      assert.strictEqual(next.code, "PLAN_AMOUNT_MISMATCH");
      assert.strictEqual(daysLeft(subRow(user).current_period_end), 30, "no period was granted");

      // Put the catalogue back so the next checks start from the seeded prices.
      psql(`UPDATE public.plans SET price_paise = 79900 WHERE code = 'monthly';`);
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

    await check("FIX: a price change no longer breaks the renewal, and the agreed amount is kept on the row", async () => {
      const subId = "sub_fixed_price_change";
      const user = newMandate(subId, "monthly", 79900);
      const first = renew(subId, "pay_fixed_1", 79900, t0);
      assert.strictEqual(first.success, true, JSON.stringify(first));
      assert.strictEqual(first.agreed_amount_paise, 79900);
      assert.strictEqual(first.agreed_amount_source, "payment_orders.amount_paise");

      psql(`UPDATE public.plans SET price_paise = 99900 WHERE code = 'monthly';`);
      const next = renew(subId, "pay_fixed_2", 79900, t0 + 60);
      assert.strictEqual(next.success, true, `renewal must still succeed: ${JSON.stringify(next)}`);
      assert.strictEqual(next.duration_days, 30);
      const row = subRow(user);
      assert.strictEqual(daysLeft(row.current_period_end), 60);
      assert.strictEqual(Number(row.amount), 79900, "the subscription row keeps the agreed amount, not the new price");
      assert.strictEqual(row.metadata.agreed_amount_paise, 79900);

      // A third cycle with the order row no longer carrying a usable amount still resolves from the row.
      psql(`UPDATE public.payment_orders SET amount_paise = NULL WHERE provider_order_id = '${subId}';`);
      const third = renew(subId, "pay_fixed_3", 79900, t0 + 120);
      assert.strictEqual(third.success, true, JSON.stringify(third));
      assert.strictEqual(third.agreed_amount_source, "subscriptions.metadata.agreed_amount_paise");

      psql(`UPDATE public.plans SET price_paise = 79900 WHERE code = 'monthly';`);
    });

    await check("FIX: a genuinely wrong amount is still refused", async () => {
      const subId = "sub_fixed_wrong_amount";
      const user = newMandate(subId, "monthly", 79900);
      renew(subId, "pay_wrong_1", 79900, t0);
      const wrong = renew(subId, "pay_wrong_2", 79901, t0 + 60);
      assert.strictEqual(wrong.success, false, JSON.stringify(wrong));
      assert.strictEqual(wrong.code, "PLAN_AMOUNT_MISMATCH");
      assert.match(wrong.error, /agreed amount 79900/);
      assert.strictEqual(daysLeft(subRow(user).current_period_end), 30, "no period was granted for the wrong amount");

      const other = "sub_fixed_wrong_other";
      newMandate(other, "quarterly", 179900);
      renew(other, "pay_other_1", 179900, t0);
      const wrong2 = renew(other, "pay_other_2", 79900, t0 + 60);
      assert.strictEqual(wrong2.code, "PLAN_AMOUNT_MISMATCH");
    });

    await check("FIX: no recorded agreed amount fails closed with a distinct code and a named remedy", async () => {
      // A mandate bound to a subscription row but with no order row and no recorded amount: the state a
      // mandate created before the amount was ever stored would be in.
      const user = psql(
        `INSERT INTO public.subscriptions (user_id, subscription_id, plan_id, provider, status, metadata, currency, amount)
         VALUES (gen_random_uuid(), 'sub_no_amount', 'monthly', 'razorpay', 'active', '{"mode":"live"}'::jsonb, 'INR', 79900)
         RETURNING user_id::text;`
      );
      const res = renew("sub_no_amount", "pay_no_amount_1", 79900, t0);
      assert.strictEqual(res.success, false, JSON.stringify(res));
      assert.strictEqual(res.code, "AGREED_AMOUNT_UNKNOWN");
      assert.match(res.error, /agreed_amount_paise/, "the error names the remedy");
      assert.strictEqual(subRow(user).current_period_end, null, "nothing was granted");
      assert.strictEqual(Number(subRow(user).amount), 79900, "the recorded amount is not overwritten");

      // The named remedy works, and the mandate renews from then on.
      psql(`UPDATE public.subscriptions SET metadata = metadata || '{"agreed_amount_paise":79900}'::jsonb WHERE user_id = '${user}';`);
      const after = renew("sub_no_amount", "pay_no_amount_2", 79900, t0 + 60);
      assert.strictEqual(after.success, true, JSON.stringify(after));
      assert.strictEqual(after.agreed_amount_source, "subscriptions.metadata.agreed_amount_paise");
      assert.strictEqual(daysLeft(subRow(user).current_period_end), 30);
    });

    await check("FIX: test mode with NO order row and no agreed amount grants nothing and leaves the amount alone", async () => {
      const user = psql(
        `INSERT INTO public.subscriptions (user_id, subscription_id, plan_id, provider, status, metadata, currency, amount)
         VALUES (gen_random_uuid(), 'sub_test_no_order', 'monthly', 'razorpay', 'active', '{"mode":"test"}'::jsonb, 'INR', 79900)
         RETURNING user_id::text;`
      );
      const res = renew("sub_test_no_order", "pay_test_no_order_1", 79900, t0, "test");
      assert.strictEqual(res.success, true, JSON.stringify(res));
      assert.strictEqual(res.test_mode, true);
      assert.strictEqual(res.is_pro, false);
      const row = subRow(user);
      assert.strictEqual(Number(row.amount), 79900, "test mode must not write NULL over the stored amount");
      assert.strictEqual(row.metadata.agreed_amount_paise, undefined, "test mode records nothing");
      assert.strictEqual(row.current_period_end, null);
    });

    await check("FIX: the promo-provider exception from 20261218a survives (a paid order still replaces a promo row)", async () => {
      const user = psql(
        `INSERT INTO public.subscriptions (user_id, subscription_id, plan_id, provider, status, metadata, currency, amount)
         VALUES (gen_random_uuid(), NULL, 'weekly', 'promo', 'active', '{"mode":"live"}'::jsonb, 'INR', 0)
         RETURNING user_id::text;`
      );
      psql(
        `INSERT INTO public.payment_orders (user_id, provider_order_id, provider, mode, status, plan_code, amount_paise)
         VALUES ('${user}', 'sub_promo_then_paid', 'razorpay', 'live', 'created', 'monthly', 79900);`
      );
      const res = renew("sub_promo_then_paid", "pay_promo_1", 79900, t0);
      assert.strictEqual(res.success, true, JSON.stringify(res));
      const row = subRow(user);
      assert.strictEqual(row.provider, "razorpay");
      assert.strictEqual(row.plan_id, "monthly");
    });

    await check("FIX: test mode is unchanged - marks the order paid and grants nothing", async () => {
      const user = newMandate("sub_agreed_test", "monthly", 79900, "test");
      const res = renew("sub_agreed_test", "pay_agreed_test_1", 79900, t0, "test");
      assert.deepStrictEqual([res.success, res.test_mode, res.is_pro], [true, true, false]);
      assert.strictEqual(subRow(user), undefined);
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
