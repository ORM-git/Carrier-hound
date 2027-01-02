/**
 * Daily payment check against Razorpay. Read-only: GET requests only, at Razorpay and at our database.
 * It compares payments (rules in src/lib/billing/providerCheck.ts) and auto-renew mandates (src/lib/billing/mandateCheck.ts).
 * docs/payment-reconciliation.md says what each finding means.
 *
 * Usage: npx tsx scripts/check-payments-with-provider.ts [--days <n>]     (default 3, so one missed run loses nothing)
 * Env: NEXT_PUBLIC_SUPABASE_URL (or SUPABASE_URL), SUPABASE_SERVICE_ROLE_KEY, RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET.
 * A missing key is not a failure: the run says which one is missing and stops.
 * Exit codes: 0 = no findings, or skipped. 1 = findings. 2 = a read failed, so nothing is proven.
 *
 * The log is public: it carries payment, order and mandate ids, amounts and dates, never a user id, an email or a contact.
 */
import { checkAgainstProvider, type ProviderPayment } from "../src/lib/billing/providerCheck";
import { checkMandates, type ProviderMandate } from "../src/lib/billing/mandateCheck";
import { pagingDone, parseContentRangeTotal } from "../src/lib/billing/reconcile";

const DAY_MS = 24 * 60 * 60 * 1000;
const daysArg = process.argv.indexOf("--days");
const days = daysArg >= 0 ? Number(process.argv[daysArg + 1]) : 3;

const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const keyId = process.env.RAZORPAY_KEY_ID;
const keySecret = process.env.RAZORPAY_KEY_SECRET;

function skipReason(): string | null {
  const missing = Object.entries({ NEXT_PUBLIC_SUPABASE_URL: url, SUPABASE_SERVICE_ROLE_KEY: serviceKey, RAZORPAY_KEY_ID: keyId, RAZORPAY_KEY_SECRET: keySecret })
    .filter(([, value]) => !value)
    .map(([name]) => name);
  if (missing.length > 0) return `${missing.join(", ")} not set in this environment`;
  if (!keyId!.startsWith("rzp_live_")) return "RAZORPAY_KEY_ID is not a live key, and only live payments are checked";
  return null;
}

async function readRazorpay<T>(list: "payments" | "subscriptions", period = ""): Promise<T[]> {
  const out: T[] = [];
  for (;;) {
    const res = await fetch(`https://api.razorpay.com/v1/${list}?${period}count=100&skip=${out.length}`, {
      headers: { Authorization: `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString("base64")}` },
    });
    if (!res.ok) throw new Error(`Razorpay ${list} read failed: HTTP ${res.status}`);
    const items = ((await res.json()) as any)?.items;
    if (!Array.isArray(items)) throw new Error(`Razorpay ${list} read failed: no list in the answer`);
    out.push(...items);
    if (items.length < 100) return out;
  }
}

async function readAll(table: string, query: string): Promise<any[]> {
  const out: any[] = [];
  for (;;) {
    const res = await fetch(`${url}/rest/v1/${table}?${query}&order=id.asc`, {
      headers: { apikey: serviceKey!, Authorization: `Bearer ${serviceKey}`, Range: `${out.length}-${out.length + 999}`, "Range-Unit": "items", Prefer: "count=exact" },
    });
    if (!res.ok) throw new Error(`${table} read failed: HTTP ${res.status}`);
    const rows = (await res.json()) as any[];
    out.push(...rows);
    if (pagingDone(out.length, rows.length, parseContentRangeTotal(res.headers.get("content-range")), 1000)) return out;
  }
}

async function main() {
  const skip = skipReason();
  if (skip) {
    console.log(`SKIP payment check: ${skip}. Nothing was read and nothing is proven.`);
    return;
  }
  if (!(days > 1)) throw new Error("--days must be a number above 1");
  const nowMs = Date.now();
  const fromMs = nowMs - days * DAY_MS;
  // Razorpay first: a payment recorded between the reads is then found in ours, and not reported as missing.
  const payments = await readRazorpay<ProviderPayment>("payments", `from=${Math.floor(fromMs / 1000)}&to=${Math.floor(nowMs / 1000)}&`);
  // Every mandate and not only recent ones: one that was missed stays wrong however old it is.
  const mandates = await readRazorpay<ProviderMandate>("subscriptions");
  const [orders, plans] = await Promise.all([
    readAll("payment_orders", "select=id,provider_order_id,provider_payment_id,payment_id:metadata->>payment_id,status,amount_paise,paid_at&provider=eq.razorpay&mode=eq.live"),
    readAll("subscriptions", "select=id,processed:metadata->processed_payments,initial:metadata->>initial_payment_id,last:metadata->>last_payment_id,user_id,subscription_id,status,cancel_at_period_end,current_period_end,mode:metadata->>mode,older_id:metadata->>razorpay_subscription_id,pending:metadata->>pending_subscription_id"),
  ]);
  const findings = [
    ...checkAgainstProvider({ payments, orders, plans, fromMs, nowMs }),
    ...checkMandates({
      mandates,
      plans: plans.map((p) => ({ ...p, subscription_id: p.subscription_id ?? p.older_id, has_user: Boolean(p.user_id) })),
      orderIds: new Set(orders.map((o) => o.provider_order_id)),
      nowMs,
    }),
  ];
  console.log(`CHECK days=${days} razorpay_payments=${payments.length} orders=${orders.length} plans=${plans.length} findings=${findings.length} mandates=${mandates.length}`);
  for (const f of findings) console.log(`${f.kind} ${f.ref}: ${f.detail}`);
  if (findings.length > 0) process.exitCode = 1;
}

main().catch((e) => {
  console.error(`FAILED payment check: ${String(e?.message ?? e)}`);
  process.exitCode = 2;
});
