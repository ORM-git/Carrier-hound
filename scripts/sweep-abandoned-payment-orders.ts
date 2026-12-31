/**
 * Sweep abandoned checkouts out of `payment_orders.status = 'created'`.
 *
 * A reader who opens a checkout and closes it leaves a `created` row that nothing ever touches, and the pricing
 * page reads those rows into a banner ("a payment from an earlier checkout is still being checked"). This script
 * retires such a row to `expired` (the value the reader-facing Cancel button already writes), but only when the
 * payment provider proves nothing was paid and nothing was attempted against it.
 *
 * The decision rules live in src/lib/billing/orderSweep.ts and are pinned by scripts/test-order-sweep.ts. This
 * file is only the IO: read candidates, ask Razorpay, print, and (with --apply) write one row at a time.
 *
 * Usage:
 *   npx tsx scripts/sweep-abandoned-payment-orders.ts --window-hours 24 --mode live            # dry run
 *   npx tsx scripts/sweep-abandoned-payment-orders.ts --window-hours 24 --mode live --apply    # writes
 * Env: NEXT_PUBLIC_SUPABASE_URL (or SUPABASE_URL), SUPABASE_SERVICE_ROLE_KEY,
 *      RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET (the key pair for --mode).
 * Exit codes: 0 = run completed (whatever it decided), 2 = env or argument missing.
 *
 * Output is a public log: it carries order ids, the provider's own counters and a reason code. Never a user id,
 * an email, a receipt or order notes.
 */
import {
  decideSweep,
  formatSweepLine,
  isMandateId,
  isSweepCandidate,
  planWrites,
  ProviderOrderFacts,
  SWEEP_LINE_HEADER,
  SweepCandidate,
  SweepVerdict,
} from "../src/lib/billing/orderSweep";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const razorpayKeyId = process.env.RAZORPAY_KEY_ID;
const razorpayKeySecret = process.env.RAZORPAY_KEY_SECRET;

function argValue(flag: string): string | null {
  const i = process.argv.indexOf(flag);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : null;
}
const windowHours = Number(argValue("--window-hours"));
const modeArg = argValue("--mode");
const apply = process.argv.includes("--apply");
const capRaw = argValue("--cap");
const cap = capRaw === null ? 50 : Number(capRaw);

if (!url || !serviceKey) {
  console.error("Supabase env not configured; cannot read payment_orders.");
  process.exit(2);
}
if (!isFinite(windowHours) || windowHours <= 0) {
  console.error("--window-hours <positive number> is required (no default; the window is a written decision).");
  process.exit(2);
}
// The check is the same one it always was, expressed so the compiler can see the result: `process.exit` is not
// typed `never` under tsconfig.scripts.json, so a guard that only exits narrows nothing and `mode` stayed
// `string | null` all the way into isSweepCandidate's `mode: string`.
const mode = ((): "live" | "test" => {
  if (modeArg === "live" || modeArg === "test") return modeArg;
  console.error("--mode live|test is required; the key pair and the rows must be the same mode.");
  process.exit(2);
  throw new Error("unreachable");
})();
if (!isFinite(cap) || cap <= 0) {
  console.error("--cap must be a positive number of rows.");
  process.exit(2);
}
if (!razorpayKeyId || !razorpayKeySecret) {
  console.error("RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET not configured; cannot prove anything about an order.");
  process.exit(2);
}

const rest = (path: string) => `${url}/rest/v1/${path}`;
const serviceHeaders = {
  apikey: serviceKey as string,
  Authorization: `Bearer ${serviceKey}`,
  "Content-Type": "application/json",
};
const razorpayAuth = `Basic ${Buffer.from(`${razorpayKeyId}:${razorpayKeySecret}`).toString("base64")}`;

async function readCandidates(cutoffIso: string): Promise<SweepCandidate[]> {
  const query = [
    "select=id,provider_order_id,amount_paise,currency,created_at,mode",
    "status=eq.created",
    "provider=eq.razorpay",
    "provider_order_id=not.is.null",
    "amount_paise=gt.0",
    `mode=eq.${mode}`,
    `created_at=lt.${cutoffIso}`,
    "order=created_at.asc",
    "limit=500",
  ].join("&");
  const res = await fetch(rest(`payment_orders?${query}`), { method: "GET", headers: serviceHeaders });
  if (!res.ok) throw new Error(`payment_orders read failed: HTTP ${res.status}`);
  const rows = (await res.json()) as any[];
  return rows.map((r) => ({
    id: String(r.id),
    providerOrderId: String(r.provider_order_id),
    amountPaise: Number(r.amount_paise),
    currency: String(r.currency),
    createdAt: String(r.created_at),
    mode: String(r.mode),
  }));
}

/** One GET at Razorpay. "The id provided does not exist" is not a failed call, and neither is proof of anything. */
async function mandateFacts(subscriptionId: string): Promise<ProviderOrderFacts> {
  try {
    const res = await fetch(`https://api.razorpay.com/v1/subscriptions/${encodeURIComponent(subscriptionId)}`, {
      method: "GET",
      headers: { Authorization: razorpayAuth },
    });
    if (res.status === 400 || res.status === 404) return { ok: false, notFound: true };
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    const sub: any = await res.json();
    return {
      ok: true,
      id: typeof sub?.id === "string" ? sub.id : undefined,
      status: typeof sub?.status === "string" ? sub.status : undefined,
      paymentsCount: typeof sub?.paid_count === "number" ? sub.paid_count : null,
    };
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e) };
  }
}

async function providerFacts(providerOrderId: string): Promise<ProviderOrderFacts> {
  if (isMandateId(providerOrderId)) return mandateFacts(providerOrderId);
  let orderRes: Response;
  try {
    orderRes = await fetch(`https://api.razorpay.com/v1/orders/${encodeURIComponent(providerOrderId)}`, {
      method: "GET",
      headers: { Authorization: razorpayAuth },
    });
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e) };
  }
  if (orderRes.status === 400 || orderRes.status === 404) {
    // "The id provided does not exist" is what a mode mismatch or a foreign account looks like. Not proof.
    return { ok: false, notFound: true };
  }
  if (!orderRes.ok) return { ok: false, error: `HTTP ${orderRes.status}` };

  let order: any;
  try {
    order = await orderRes.json();
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e) };
  }

  const facts: ProviderOrderFacts = {
    ok: true,
    id: typeof order?.id === "string" ? order.id : undefined,
    status: typeof order?.status === "string" ? order.status : undefined,
    amount: typeof order?.amount === "number" ? order.amount : undefined,
    amountPaid: typeof order?.amount_paid === "number" ? order.amount_paid : undefined,
    attempts: typeof order?.attempts === "number" ? order.attempts : undefined,
    currency: typeof order?.currency === "string" ? order.currency : undefined,
    paymentsCount: null,
  };

  // Only ask for the payments list once the order itself still looks untouched; the list is the second witness,
  // and a failed call must never be read as "no payments".
  try {
    const payRes = await fetch(`https://api.razorpay.com/v1/orders/${encodeURIComponent(providerOrderId)}/payments`, {
      method: "GET",
      headers: { Authorization: razorpayAuth },
    });
    if (payRes.ok) {
      const body: any = await payRes.json();
      if (Array.isArray(body?.items) && typeof body?.count === "number") {
        facts.paymentsCount = Math.max(body.count, body.items.length);
      } else if (Array.isArray(body?.items)) {
        facts.paymentsCount = body.items.length;
      }
    }
  } catch {
    facts.paymentsCount = null;
  }
  return facts;
}

/**
 * Retire exactly one row, with the state re-checked in the write itself. A row that changed since the read
 * (a webhook or verify set it to `paid`, or the reader cancelled it) matches nothing and is reported, not retried.
 */
async function expireOne(candidate: SweepCandidate, cutoffIso: string): Promise<boolean> {
  const query = [
    `id=eq.${encodeURIComponent(candidate.id)}`,
    `provider_order_id=eq.${encodeURIComponent(candidate.providerOrderId)}`,
    "status=eq.created",
    `created_at=lt.${cutoffIso}`,
  ].join("&");
  const res = await fetch(rest(`payment_orders?${query}`), {
    method: "PATCH",
    headers: { ...serviceHeaders, Prefer: "return=representation" },
    body: JSON.stringify({ status: "expired", updated_at: new Date().toISOString() }),
  });
  if (!res.ok) throw new Error(`update failed for ${candidate.id}: HTTP ${res.status}`);
  const rows = (await res.json()) as any[];
  return Array.isArray(rows) && rows.length > 0;
}

async function postCheck(ids: string[]): Promise<{ expired: number; notExpired: string[] }> {
  if (ids.length === 0) return { expired: 0, notExpired: [] };
  const list = ids.map((id) => `"${id}"`).join(",");
  const res = await fetch(rest(`payment_orders?select=id,status&id=in.(${list})`), {
    method: "GET",
    headers: serviceHeaders,
  });
  if (!res.ok) throw new Error(`post-check read failed: HTTP ${res.status}`);
  const rows = (await res.json()) as any[];
  const byId = new Map(rows.map((r) => [String(r.id), String(r.status)]));
  const notExpired = ids.filter((id) => byId.get(id) !== "expired");
  return { expired: ids.length - notExpired.length, notExpired };
}

async function main() {
  const nowMs = Date.now();
  const cutoffIso = new Date(nowMs - windowHours * 3600000).toISOString();
  const rows = await readCandidates(cutoffIso);
  const candidates = rows.filter((r) => isSweepCandidate(r, { nowMs, windowHours, mode }));

  console.log(`SWEEP ${apply ? "apply" : "dry-run"}  mode=${mode} window=${windowHours}h cutoff=${cutoffIso} candidates=${candidates.length}`);
  console.log(SWEEP_LINE_HEADER);

  const verdicts: Array<{ candidate: SweepCandidate; verdict: SweepVerdict }> = [];
  for (const candidate of candidates) {
    const facts = await providerFacts(candidate.providerOrderId);
    const verdict = decideSweep(candidate, facts);
    verdicts.push({ candidate, verdict });
    console.log(formatSweepLine(candidate, facts, verdict, nowMs));
  }

  const { write, deferred, skipped } = planWrites(verdicts, cap);
  const tally = verdicts.reduce<Record<string, number>>((acc, v) => {
    acc[v.verdict.reason] = (acc[v.verdict.reason] || 0) + 1;
    return acc;
  }, {});
  console.log(
    `SUMMARY expire=${write.length} skip=${skipped.length} deferred=${deferred.length} cap=${cap} reasons=${JSON.stringify(tally)}`
  );

  if (!apply) {
    console.log(`APPLY would write ${write.length} rows: status created -> expired, updated_at = now()`);
    return;
  }

  const written: string[] = [];
  const changed: string[] = [];
  for (const candidate of write) {
    if (await expireOne(candidate, cutoffIso)) written.push(candidate.id);
    else changed.push(candidate.id);
  }

  console.log(`WRITTEN ${written.length}`);
  written.forEach((id) => console.log(`  ${id} status created -> expired`));
  if (changed.length > 0) {
    console.log(`CHANGED_UNDER_US ${changed.length}`);
    changed.forEach((id) => console.log(`  ${id} ${"CHANGED_UNDER_US"}`));
  }
  if (deferred.length > 0) {
    console.log(`DEFERRED_CAP ${deferred.length}`);
    deferred.forEach((c) => console.log(`  ${c.id} DEFERRED_CAP`));
  }

  const check = await postCheck(written);
  console.log(`POST-CHECK reread ${written.length} rows: ${check.expired} expired, ${check.notExpired.length} not expired`);
  check.notExpired.forEach((id) => console.log(`  ${id} NOT_EXPIRED`));
}

main().catch((e) => {
  console.error(String(e && e.message ? e.message : e));
  process.exit(2);
});
