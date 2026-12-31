/**
 * Read-only payment diagnostics: what the provider told us, and what we recorded.
 *
 * Why this exists (23 Dec 2026): two Razorpay orders sat at `payment_orders.status = 'created'` and the provider's
 * webhook was reported silent since 13 Dec. Whether that silence is "nothing happened" or "every delivery was
 * rejected" is decided by two tables, and neither is reachable from outside this workflow - `webhook_events` is
 * service-role only and `payment_orders` is RLS-scoped to each reader. This script runs where those keys already are
 * (the dunning workflow's secrets) and prints the facts.
 *
 * Read-only by construction: GET requests only, one table read each, no writes, no provider calls, no keys printed.
 * Output is a public log - order ids, event types, statuses, amounts, timestamps. Never a user id, an email, a
 * receipt or order notes.
 *
 * Usage: npx tsx scripts/report-webhook-events.ts [--since 2026-12-13T00:00:00Z] [--events 25]
 * Env: NEXT_PUBLIC_SUPABASE_URL (or SUPABASE_URL), SUPABASE_SERVICE_ROLE_KEY.
 * Exit codes: 0 = report printed, 2 = env or argument missing, 1 = a read failed.
 */

const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

function argValue(flag: string): string | null {
  const i = process.argv.indexOf(flag);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : null;
}

const since = argValue("--since") || "2026-12-13T00:00:00Z";
const eventsLimit = Number(argValue("--events") || "25");

if (!url || !serviceKey) {
  console.error("Supabase env not configured; cannot read billing tables.");
  process.exit(2);
}
if (!Number.isFinite(Date.parse(since))) {
  console.error(`--since must be an ISO timestamp, got "${since}"`);
  process.exit(2);
}
if (!Number.isInteger(eventsLimit) || eventsLimit < 1 || eventsLimit > 100) {
  console.error("--events must be an integer between 1 and 100");
  process.exit(2);
}

const authHeaders = {
  apikey: serviceKey,
  Authorization: `Bearer ${serviceKey}`,
};

async function read(pathAndQuery: string): Promise<{ rows: any[]; total: number | null }> {
  const res = await fetch(`${url}/rest/v1/${pathAndQuery}`, {
    method: "GET",
    headers: { ...authHeaders, Prefer: "count=exact" },
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`GET ${pathAndQuery} failed: HTTP ${res.status} ${body.slice(0, 200)}`);
  }
  const rows = (await res.json()) as any[];
  const range = res.headers.get("content-range") || "";
  const total = /\/\s*(\d+)\s*$/.exec(range);
  return { rows, total: total ? Number(total[1]) : null };
}

function line(label: string, value: unknown) {
  console.log(`${label.padEnd(28)} ${value === null || value === undefined ? "-" : String(value)}`);
}

async function main() {
  console.log("Payment report (read-only)");
  line("run at", new Date().toISOString());
  line("paid_at since", since);
  console.log("");

  // 1. The newest webhook receipts. One row per delivered event (dedupe is the primary key), so the newest
  //    processed_at answers "is the endpoint receiving anything at all" without a dashboard.
  const events = await read(
    `webhook_events?select=*&order=processed_at.desc&limit=${eventsLimit}`,
  );
  line("webhook_events total", events.total ?? "unknown");
  line("newest event at", events.rows[0]?.processed_at ?? "none recorded");
  if (events.rows.length === 0) {
    console.log("  (no webhook event has ever been recorded)");
  }
  for (const row of events.rows) {
    console.log(
      `  ${row.processed_at}  ${row.provider || "-"}  ${row.event_type || "-"}  ${row.event_id}  ` +
        `${row.entity_id || "-"} order=${row.order_id || "-"} amount=${row.amount_paise ?? "-"} ${row.status || "-"}`,
    );
  }
  console.log("");

  // 2. Anything actually paid since the window opened. A paid row means access was granted by /verify or by the
  //    webhook; a paid row with no webhook event beside it means the browser path did the granting.
  const paid = await read(
    `payment_orders?select=id,provider_order_id,plan_code,addon_code,amount_paise,currency,status,mode,created_at,paid_at` +
      `&paid_at=gte.${encodeURIComponent(since)}&order=paid_at.desc&limit=50`,
  );
  line("paid orders since", paid.total ?? paid.rows.length);
  for (const row of paid.rows) {
    console.log(
      `  paid_at=${row.paid_at} created_at=${row.created_at} ${row.mode || "-"} ${row.status} ` +
        `${row.plan_code || row.addon_code || "-"} ${row.amount_paise} ${row.currency} order=${row.provider_order_id || row.id}`,
    );
  }
  console.log("");

  // 3. Every order still at `created`, oldest first: the population the abandoned-order sweep is meant to retire.
  const created = await read(
    `payment_orders?select=id,provider_order_id,plan_code,addon_code,amount_paise,currency,mode,created_at,updated_at` +
      `&status=eq.created&order=created_at.asc&limit=50`,
  );
  line("orders at created", created.total ?? created.rows.length);
  for (const row of created.rows) {
    console.log(
      `  created_at=${row.created_at} updated_at=${row.updated_at || "-"} ${row.mode || "-"} ` +
        `${row.plan_code || row.addon_code || "-"} ${row.amount_paise} ${row.currency} order=${row.provider_order_id || row.id}`,
    );
  }
}

main().catch((err) => {
  console.error(err?.message || String(err));
  process.exit(1);
});

export {};
