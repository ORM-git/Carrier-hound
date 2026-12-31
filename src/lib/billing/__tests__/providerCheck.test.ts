import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkAgainstProvider, type ProviderPayment, type RecordedOrder } from "../providerCheck";

const NOW = Date.parse("2026-12-31T04:30:00Z");
const HOUR = 3_600_000;
const payment = (p: Partial<ProviderPayment> = {}): ProviderPayment => ({
  id: "pay_1", status: "captured", amount: 49900, order_id: "order_1", invoice_id: null, created_at: (NOW - 5 * HOUR) / 1000, ...p,
});
const order = (o: Partial<RecordedOrder> = {}): RecordedOrder => ({
  provider_order_id: "order_1", provider_payment_id: "pay_1", payment_id: null, status: "paid", amount_paise: 49900,
  paid_at: new Date(NOW - 5 * HOUR).toISOString(), ...o,
});
const kinds = (payments: ProviderPayment[], orders: RecordedOrder[], processed: string[] = []) =>
  checkAgainstProvider({ payments, orders, plans: [{ processed, initial: null, last: null }], fromMs: NOW - 72 * HOUR, nowMs: NOW }).map((f) => f.kind);

describe("our payment records against Razorpay's", () => {
  it.each([
    ["an order and its payment agree", [payment()], [order()], []],
    ["a payment with no record at all", [payment()], [], ["PAID_NOT_RECORDED"]],
    ["a payment whose order is still open", [payment()], [order({ status: "created", provider_payment_id: null, paid_at: null })], ["PAID_BUT_ORDER_OPEN"]],
    ["a payment id on an order that is still open grants nothing", [payment()], [order({ status: "created", paid_at: null })], ["PAID_BUT_ORDER_OPEN"]],
    ["another amount than the order", [payment({ amount: 79900 })], [order()], ["AMOUNT_DIFFERS"]],
    ["a paid order with no payment", [], [order()], ["RECORDED_NOT_PAID"]],
    ["a failed payment is not money", [payment({ status: "failed" })], [order({ status: "created", paid_at: null })], []],
    ["a payment on its way to us", [payment({ created_at: (NOW - HOUR / 2) / 1000 })], [], []],
    ["money that went back", [payment({ status: "refunded" })], [], []],
    ["a refunded payment still proves its order was paid", [payment({ status: "refunded" })], [order()], []],
    ["a free code took no money", [], [order({ amount_paise: 0 })], []],
    ["an order from before the period", [], [order({ paid_at: new Date(NOW - 60 * HOUR).toISOString() })], []],
    ["a mandate's first payment, recorded on the order itself", [payment({ order_id: "order_rzp", invoice_id: "inv_1" })], [order({ provider_order_id: "sub_1", provider_payment_id: "pay_1", payment_id: null })], []],
    ["a mandate payment the order does not carry is a finding", [payment({ order_id: "order_rzp", invoice_id: "inv_1" })], [order({ provider_order_id: "sub_1", provider_payment_id: null, payment_id: null })], ["PAID_NOT_RECORDED", "RECORDED_NOT_PAID"]],
  ] as Array<[string, ProviderPayment[], RecordedOrder[], string[]]>)("%s", (_label, payments, orders, want) => {
    expect(kinds(payments, orders)).toEqual(want);
  });

  it("a renewal has no order row: the plan's own list of payments answers for it", () => {
    const renewal = payment({ id: "pay_2", order_id: "order_rzp", invoice_id: "inv_2" });
    expect(kinds([renewal], [], ["pay_2"])).toEqual([]);
    expect(kinds([renewal], [], [])).toEqual(["PAID_NOT_RECORDED"]);
  });
});

describe("the daily script", () => {
  const KEYS = { NEXT_PUBLIC_SUPABASE_URL: "https://db.invalid", SUPABASE_SERVICE_ROLE_KEY: "k", RAZORPAY_KEY_ID: "rzp_live_x", RAZORPAY_KEY_SECRET: "s" };
  /** Runs the script whole with a stand-in network: 101 payments, of which one is not in our records. */
  const run = (env: Record<string, string>, razorpayStatus = 200) => {
    const dir = mkdtempSync(join(tmpdir(), "paycheck-"));
    const stub = join(dir, "network.cjs");
    writeFileSync(
      stub,
      `const at = Math.floor(Date.now() / 1000) - 7200;
       const all = Array.from({ length: 101 }, (_, i) => ({ id: "pay_" + i, status: "captured", amount: 49900, order_id: "order_" + i, invoice_id: null, created_at: at, email: "reader@example.com" }));
       globalThis.fetch = async (input, init) => {
         const u = new URL(String(input));
         console.log("NET " + ((init && init.method) || "GET") + " " + u.hostname + u.pathname);
         const answer = (body, status = 200) => new Response(JSON.stringify(body), { status });
         if (u.hostname === "api.razorpay.com") { const s = Number(u.searchParams.get("skip")); return answer({ items: all.slice(s, s + 100) }, ${razorpayStatus}); }
         if (u.pathname.endsWith("/subscriptions")) return answer([]);
         return answer(all.slice(0, 100).map((p) => ({ provider_order_id: p.order_id, provider_payment_id: p.id, payment_id: null, status: "paid", amount_paise: 49900, paid_at: new Date().toISOString() })));
       };`
    );
    const names = ["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "RAZORPAY_KEY_ID", "RAZORPAY_KEY_SECRET"];
    const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !names.includes(k)));
    const res = spawnSync(process.execPath, ["--require", stub, "--import", "tsx", "scripts/check-payments-with-provider.ts"], { encoding: "utf8", env: { ...clean, ...env } as NodeJS.ProcessEnv });
    rmSync(dir, { recursive: true, force: true });
    return { code: res.status, out: res.stdout + res.stderr };
  };

  it("reads every page, reports the one missing payment, and writes nothing", () => {
    const { code, out } = run(KEYS);
    expect(out).toContain("razorpay_payments=101 orders=100 plans=0 findings=1");
    expect(out).toContain("PAID_NOT_RECORDED pay_100");
    expect(code).toBe(1);
    expect(out).not.toMatch(/NET (?!GET)/);
    expect(out).not.toContain("reader@example.com");
  }, 30_000);

  it("a missing key is a skip that names it, and nothing is read", () => {
    const { RAZORPAY_KEY_SECRET: _gone, ...env } = KEYS;
    const { code, out } = run(env);
    expect(out).toContain("SKIP payment check: RAZORPAY_KEY_SECRET not set");
    expect(code).toBe(0);
    expect(out).not.toContain("NET ");
  }, 30_000);

  it("a test key is a skip", () => {
    const { code, out } = run({ ...KEYS, RAZORPAY_KEY_ID: "rzp_test_x" });
    expect(out).toContain("not a live key");
    expect(code).toBe(0);
  }, 30_000);

  it("a refused read is a failure, never a clean answer", () => {
    const { code, out } = run(KEYS, 401);
    expect(out).toContain("FAILED payment check: Razorpay payments read failed: HTTP 401");
    expect(code).toBe(2);
  }, 30_000);

  it("the scheduled step has its own switch, and the switch is off unless it is set", () => {
    const workflow = readFileSync(".github/workflows/dunning-dispatch-cron.yml", "utf8");
    const step = workflow.split("- name: ").find((s) => s.includes("check-payments-with-provider.ts"))!;
    expect(step.match(/^ +if: (.*)$/m)![1]).toBe("${{ always() && vars.PAYMENT_CHECK_ENABLED == 'true' }}");
  });
});
