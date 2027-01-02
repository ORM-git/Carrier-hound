/**
 * Daily subscription reconciliation against Razorpay (row 339, 2 Jan 2027).
 *
 * A webhook that never lands leaves a subscription row at whatever the database last guessed, and nothing compares the
 * two, so it stays wrong. This reads the provider's own subscription list, compares it with our rows for plans that are
 * open or recently changed, and then either writes the record fix down (status, period end, grace end, the cancel flag -
 * the four columns src/lib/billing/subscriptionReconcile.ts allows) or prints the disagreement for a person.
 *
 * It never charges, refunds, cancels at the provider, or changes a plan: a disagreement that would need any of those is
 * printed and left alone.
 *
 * Usage: npx tsx scripts/reconcile-subscriptions-with-provider.ts [--dry-run] [--days <n>]
 *   --dry-run  read and compare, print the corrections it would write, write nothing.
 *   --days     how far back a row counts as "recently changed" (default 3).
 * Env: NEXT_PUBLIC_SUPABASE_URL (or SUPABASE_URL), SUPABASE_SERVICE_ROLE_KEY, RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET.
 * Exit codes: 0 = nothing to correct and no disagreement, 1 = disagreements (a person must look), 2 = a read failed.
 * The log carries subscription ids, statuses and dates, never a user id or an email.
 */
import {
  applySubscriptionCorrections,
  planFromProviderList,
  shouldReconcile,
  type DbSubscriptionRow,
  type ProviderSubscriptionState,
} from "../src/lib/billing/subscriptionReconcile";

const DAY_MS = 24 * 60 * 60 * 1000;
const dryRun = process.argv.includes("--dry-run");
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
  if (!keyId!.startsWith("rzp_live_")) return "RAZORPAY_KEY_ID is not a live key, and only live subscriptions are reconciled";
  return null;
}

async function readProviderSubscriptions(): Promise<ProviderSubscriptionState[]> {
  const out: ProviderSubscriptionState[] = [];
  for (;;) {
    const res = await fetch(`https://api.razorpay.com/v1/subscriptions?count=100&skip=${out.length}`, {
      headers: { Authorization: `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString("base64")}` },
    });
    if (!res.ok) throw new Error(`Razorpay subscriptions read failed: HTTP ${res.status}`);
    const items = ((await res.json()) as any)?.items;
    if (!Array.isArray(items)) throw new Error("Razorpay subscriptions read failed: no list in the answer");
    for (const item of items) {
      out.push({
        id: String(item.id),
        status: String(item.status ?? ""),
        plan_id: item.plan_id ? String(item.plan_id) : null,
        current_end: typeof item.current_end === "number" ? item.current_end : null,
        grace_end: typeof item.grace_end === "number" ? item.grace_end : null,
        cancel_at_period_end: typeof item.cancel_at_period_end === "number" ? item.cancel_at_period_end === 1 : Boolean(item.cancel_at_period_end),
      });
    }
    if (items.length < 100) return out;
  }
}

async function readOurRows(): Promise<DbSubscriptionRow[]> {
  const select = "id,user_id,plan_id,status,current_period_end,grace_period_end,cancel_at_period_end,provider,customer_id,subscription_id,updated_at";
  const out: DbSubscriptionRow[] = [];
  for (;;) {
    const res = await fetch(`${url}/rest/v1/subscriptions?select=${select}&order=id.asc`, {
      headers: { apikey: serviceKey!, Authorization: `Bearer ${serviceKey}`, Range: `${out.length}-${out.length + 999}`, "Range-Unit": "items" },
    });
    if (!res.ok) throw new Error(`subscriptions read failed: HTTP ${res.status}`);
    const rows = (await res.json()) as DbSubscriptionRow[];
    out.push(...rows);
    if (rows.length < 1000) return out;
  }
}

/** The four record columns, written through PostgREST. The allow-list itself lives in the lib, not here. */
const supabaseLike = {
  from: (_table: string) => ({
    update: (values: Record<string, unknown>) => ({
      eq: async (column: string, value: string) => {
        const res = await fetch(`${url}/rest/v1/subscriptions?${column}=eq.${encodeURIComponent(value)}`, {
          method: "PATCH",
          headers: { apikey: serviceKey!, Authorization: `Bearer ${serviceKey}`, "Content-Type": "application/json", Prefer: "return=minimal" },
          body: JSON.stringify(values),
        });
        return { error: res.ok ? null : { message: `HTTP ${res.status}` } };
      },
    }),
  }),
};

async function main() {
  const skip = skipReason();
  if (skip) {
    console.log(`SKIP subscription reconciliation: ${skip}. Nothing was read and nothing is proven.`);
    return;
  }
  if (!(days > 0)) throw new Error("--days must be a positive number");
  const nowMs = Date.now();
  let provider: ProviderSubscriptionState[];
  let rows: DbSubscriptionRow[];
  try {
    provider = await readProviderSubscriptions();
    rows = await readOurRows();
  } catch (error) {
    console.error(`READ FAILED: ${(error as Error).message}. Nothing was compared and nothing is proven.`);
    process.exit(2);
  }
  const asked = rows.filter((row) => shouldReconcile(row, nowMs, { recentMs: days * DAY_MS }));
  const plan = planFromProviderList({ rows: asked, providerSubscriptions: provider, nowMs });

  console.log(`Compared ${asked.length} of ${rows.length} subscription row(s) against ${provider.length} at the provider.`);
  for (const correction of plan.corrections) {
    console.log(`${dryRun ? "WOULD CORRECT" : "CORRECTED"} ${correction.subscriptionId}: ${correction.because}`);
  }
  for (const disagreement of plan.disagreements) {
    console.log(`DISAGREEMENT ${disagreement.kind} ${disagreement.subscriptionId ?? "(no row)"}: ${disagreement.detail}`);
  }
  if (dryRun) {
    console.log(`Dry run: ${plan.corrections.length} correction(s) not written.`);
  } else if (plan.corrections.length > 0) {
    const result = await applySubscriptionCorrections(supabaseLike as any, plan.corrections);
    console.log(`Wrote ${result.applied.length} correction(s).`);
    for (const refusal of result.refused) console.log(`REFUSED ${refusal.subscriptionId}: ${refusal.columns.join(", ")} is not a record column`);
  }
  // A disagreement is not a crash: the run says so and exits 1 so the workflow surfaces it.
  process.exit(plan.disagreements.length > 0 ? 1 : 0);
}

main().catch((error) => {
  console.error(`Subscription reconciliation failed: ${(error as Error).message}`);
  process.exit(2);
});
