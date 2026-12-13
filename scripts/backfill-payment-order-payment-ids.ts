/**
 * scripts/backfill-payment-order-payment-ids.ts
 *
 * Fills payment_orders.provider_payment_id (plus the method and captured amount) for orders that were paid before the
 * column existed, by asking Razorpay for the order's payments. Nothing is guessed: a row is written only when the
 * provider returns exactly one captured payment for that order id, and that payment's order id, amount and currency
 * match the row.
 *
 * Operational & Safety Guarantees:
 * 1. DRY-RUN BY DEFAULT: no write happens without --apply.
 * 2. PROVIDER IS THE SOURCE: each row is matched by its provider_order_id against GET /v1/orders/{id}/payments.
 * 3. NO OVERWRITE: the write goes through recordProviderPayment, which only fills a paid row that has no payment id.
 * 4. AMBIGUITY IS REPORTED, NOT RESOLVED: zero captured payments, more than one, or any field mismatch leaves the row
 *    untouched and prints why.
 *
 * Usage:
 *   npx tsx scripts/backfill-payment-order-payment-ids.ts            # dry run, prints what it would write
 *   npx tsx scripts/backfill-payment-order-payment-ids.ts --apply    # writes
 *
 * Requires: NEXT_PUBLIC_SUPABASE_URL (or SUPABASE_URL), SUPABASE_SERVICE_ROLE_KEY,
 *           RAZORPAY_KEY_ID (or NEXT_PUBLIC_RAZORPAY_KEY_ID), RAZORPAY_KEY_SECRET.
 */

import { createClient } from "@supabase/supabase-js";
import * as dotenv from "dotenv";
import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";
import { recordProviderPayment } from "../src/lib/billing/paymentOrderPaymentId";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const envLocalPath = path.resolve(__dirname, "../.env.local");
if (fs.existsSync(envLocalPath)) dotenv.config({ path: envLocalPath, override: true });
dotenv.config();

const APPLY = process.argv.includes("--apply");

interface PaidOrderRow {
  id: string;
  provider_order_id: string | null;
  status: string;
  amount_paise: number | null;
  currency: string | null;
  mode: string | null;
  provider_payment_id: string | null;
}

function env(name: string, fallbacks: string[] = []): string {
  for (const key of [name, ...fallbacks]) {
    const v = process.env[key];
    if (v && v.trim()) return v.trim();
  }
  return "";
}

async function razorpayPaymentsForOrder(orderId: string, auth: string): Promise<any[]> {
  const res = await fetch(`https://api.razorpay.com/v1/orders/${encodeURIComponent(orderId)}/payments`, {
    headers: { Authorization: `Basic ${auth}` },
  });
  if (!res.ok) throw new Error(`Razorpay GET orders/${orderId}/payments -> ${res.status}`);
  const body: any = await res.json();
  return Array.isArray(body?.items) ? body.items : [];
}

async function main() {
  const supabaseUrl = env("NEXT_PUBLIC_SUPABASE_URL", ["SUPABASE_URL"]);
  const serviceKey = env("SUPABASE_SERVICE_ROLE_KEY");
  const keyId = env("RAZORPAY_KEY_ID", ["NEXT_PUBLIC_RAZORPAY_KEY_ID"]);
  const keySecret = env("RAZORPAY_KEY_SECRET");

  const missing = [
    ["NEXT_PUBLIC_SUPABASE_URL", supabaseUrl],
    ["SUPABASE_SERVICE_ROLE_KEY", serviceKey],
    ["RAZORPAY_KEY_ID", keyId],
    ["RAZORPAY_KEY_SECRET", keySecret],
  ].filter(([, v]) => !v).map(([k]) => k);
  if (missing.length) {
    console.error(`Missing environment: ${missing.join(", ")}`);
    process.exit(1);
  }

  const auth = Buffer.from(`${keyId}:${keySecret}`).toString("base64");
  const supabase = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });

  const { data, error } = await supabase
    .from("payment_orders")
    .select("id, provider_order_id, status, amount_paise, currency, mode, provider_payment_id")
    .eq("status", "paid")
    .is("provider_payment_id", null)
    .order("paid_at", { ascending: true });

  if (error) {
    console.error(`Failed to read paid orders: ${error.message}`);
    process.exit(1);
  }

  const rows = (data ?? []) as PaidOrderRow[];
  console.log(`${APPLY ? "APPLY" : "DRY RUN"}: ${rows.length} paid order(s) with no provider_payment_id`);
  if (rows.length === 0) return;

  const counts = { recorded: 0, would_record: 0, skipped: 0 };
  const skipped: Array<{ order: string; reason: string }> = [];

  for (const row of rows) {
    const orderId = row.provider_order_id?.trim();
    if (!orderId) {
      skipped.push({ order: row.id, reason: "row has no provider_order_id" });
      counts.skipped++;
      continue;
    }

    let payments: any[];
    try {
      payments = await razorpayPaymentsForOrder(orderId, auth);
    } catch (err: any) {
      skipped.push({ order: orderId, reason: `provider error: ${err?.message || err}` });
      counts.skipped++;
      continue;
    }

    const captured = payments.filter((p) => p?.status === "captured");
    if (captured.length !== 1) {
      skipped.push({ order: orderId, reason: `${captured.length} captured payment(s) returned, need exactly 1` });
      counts.skipped++;
      continue;
    }

    const payment = captured[0];
    if (payment.order_id && payment.order_id !== orderId) {
      skipped.push({ order: orderId, reason: `payment ${payment.id} belongs to order ${payment.order_id}` });
      counts.skipped++;
      continue;
    }
    if (typeof payment.amount === "number" && typeof row.amount_paise === "number" && payment.amount !== row.amount_paise) {
      skipped.push({ order: orderId, reason: `captured ${payment.amount} paise, row says ${row.amount_paise}` });
      counts.skipped++;
      continue;
    }
    if (payment.currency && row.currency && payment.currency !== row.currency) {
      skipped.push({ order: orderId, reason: `captured in ${payment.currency}, row says ${row.currency}` });
      counts.skipped++;
      continue;
    }

    const line = `${orderId} -> ${payment.id} (${payment.method ?? "method unknown"}, ${payment.amount ?? "?"} paise, order row ${row.id})`;
    if (!APPLY) {
      console.log(`WOULD WRITE ${line}`);
      counts.would_record++;
      continue;
    }

    const outcome = await recordProviderPayment(supabase, {
      providerOrderId: orderId,
      paymentId: payment.id,
      method: payment.method,
      amountPaise: payment.amount,
    });
    if (outcome === "recorded" || outcome === "already_recorded") {
      console.log(`WROTE ${line} [${outcome}]`);
      counts.recorded++;
    } else {
      console.log(`SKIPPED ${line} [${outcome}]`);
      skipped.push({ order: orderId, reason: `write outcome ${outcome}` });
      counts.skipped++;
    }
  }

  console.log(`\nSummary: ${APPLY ? counts.recorded + " written" : counts.would_record + " to write"}, ${counts.skipped} skipped`);
  if (skipped.length) {
    console.log("Skipped rows (left untouched):");
    for (const s of skipped) console.log(`  ${s.order}: ${s.reason}`);
  }
  if (APPLY) {
    console.log("\nVerify with:");
    console.log("  SELECT provider_order_id, provider_payment_id, provider_payment_method, provider_amount_paise");
    console.log("  FROM public.payment_orders WHERE status = 'paid' ORDER BY paid_at;");
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
