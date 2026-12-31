/**
 * Offline test for the abandoned-order sweep (src/lib/billing/orderSweep.ts + scripts/sweep-abandoned-payment-orders.ts).
 *
 * The cell that matters most is "an order with one failed attempt is left alone": a reader who tried a card and
 * failed may come back and pay, and `fulfil_payment_order` refuses any order outside ('created','paid'), so
 * expiring that row would take money and grant nothing.
 *
 * Run: npx tsx scripts/test-order-sweep.ts
 */
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { execFileSync } from "child_process";
import {
  decideSweep,
  formatSweepLine,
  isSweepCandidate,
  planWrites,
  ProviderOrderFacts,
  SweepCandidate,
} from "../src/lib/billing/orderSweep";
import { decideReopen } from "../src/lib/billing/expiredOrderRecovery";

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean) {
  if (cond) {
    passed++;
    console.log(`PASS ${name}`);
  } else {
    failed++;
    console.log(`FAIL ${name}`);
  }
}

const NOW = Date.parse("2026-12-21T12:00:00Z");
const H = 3600000;
const candidate = (p: Partial<SweepCandidate> = {}): SweepCandidate => ({
  id: "0b1c9f7e-0000-4000-8000-000000000001",
  providerOrderId: "order_U1ChjyEgqLFf8J",
  amountPaise: 49900,
  currency: "INR",
  createdAt: new Date(NOW - 25 * H).toISOString(),
  mode: "live",
  ...p,
});
const untouched = (p: Partial<ProviderOrderFacts> = {}): ProviderOrderFacts => ({
  ok: true,
  id: "order_U1ChjyEgqLFf8J",
  status: "created",
  amount: 49900,
  amountPaid: 0,
  attempts: 0,
  currency: "INR",
  paymentsCount: 0,
  ...p,
});

// 1. The happy cell: the provider says nothing was paid, nothing was attempted, no payment objects.
check(
  "created 25h, provider created/0/0/no payments: expires",
  decideSweep(candidate(), untouched()).decision === "EXPIRE" &&
    decideSweep(candidate(), untouched()).reason === "OK_ZERO_ATTEMPTS"
);

// 2. THE CELL: one failed attempt is left alone, even with amount_paid 0.
{
  const failedAttempt = untouched({
    status: "attempted",
    attempts: 1,
    amountPaid: 0,
    paymentsCount: 1,
  });
  const v = decideSweep(candidate(), failedAttempt);
  check("an order with one failed attempt is skipped, ATTEMPT_EXISTS", v.decision === "SKIP" && v.reason === "ATTEMPT_EXISTS");
  // The provider can report status 'attempted' with the counter at 0; that is still an attempt.
  const v2 = decideSweep(candidate(), untouched({ status: "attempted", attempts: 0 }));
  check("provider status 'attempted' alone is enough to skip", v2.decision === "SKIP" && v2.reason === "ATTEMPT_EXISTS");
  // And a payment object with zeroed counters is still an attempt.
  const v3 = decideSweep(candidate(), untouched({ paymentsCount: 1 }));
  check("a payment object with attempts 0 still skips", v3.decision === "SKIP" && v3.reason === "ATTEMPT_EXISTS");
}

// 3. A paid order is never touched, in either of the two ways the provider says it.
check(
  "provider status paid: skipped",
  decideSweep(candidate(), untouched({ status: "paid", amountPaid: 49900, attempts: 1 })).reason === "PROVIDER_PAID"
);
check(
  "amount_paid above zero with status created: skipped as paid",
  decideSweep(candidate(), untouched({ amountPaid: 100 })).reason === "PROVIDER_PAID"
);

// 4-5. Not provable: a missing order and a provider failure are different reasons, both skips.
check("provider says the id does not exist: skipped", decideSweep(candidate(), { ok: false, notFound: true }).reason === "ORDER_NOT_FOUND");
check("provider 5xx/timeout: skipped", decideSweep(candidate(), { ok: false, error: "HTTP 502" }).reason === "PROVIDER_ERROR");

// 6-8. The order we read must be the order we wrote.
check("amount differs from our row: skipped", decideSweep(candidate(), untouched({ amount: 99900 })).reason === "AMOUNT_MISMATCH");
check("currency differs from our row: skipped", decideSweep(candidate(), untouched({ currency: "USD" })).reason === "CURRENCY_MISMATCH");
check("provider id differs from provider_order_id: skipped", decideSweep(candidate(), untouched({ id: "order_OTHER" })).reason === "ID_MISMATCH");

// 9-11. Missing facts are skips, never zeros.
check("missing attempts: skipped", decideSweep(candidate(), untouched({ attempts: undefined })).reason === "PROVIDER_ERROR");
check("payments call failed (null): skipped", decideSweep(candidate(), untouched({ paymentsCount: null })).reason === "PROVIDER_ERROR");
check("unknown provider status: skipped", decideSweep(candidate(), untouched({ status: "something_new" })).reason === "STATUS_UNKNOWN");

// 12. Candidate selection is the second line behind the query.
{
  const opts = { nowMs: NOW, windowHours: 24, mode: "live" };
  check("23h old is not a candidate", !isSweepCandidate(candidate({ createdAt: new Date(NOW - 23 * H).toISOString() }), opts));
  check("25h old is a candidate", isSweepCandidate(candidate(), opts));
  check("amount 0 is not a candidate", !isSweepCandidate(candidate({ amountPaise: 0 }), opts));
  check("no provider order id is not a candidate", !isSweepCandidate(candidate({ providerOrderId: "" }), opts));
  check("another mode is not a candidate", !isSweepCandidate(candidate({ mode: "test" }), opts));
  check("an unreadable date is not a candidate", !isSweepCandidate(candidate({ createdAt: "not a date" }), opts));
}

// 13. The cap defers rather than writes.
{
  const many = Array.from({ length: 51 }, (_, i) => ({
    candidate: candidate({ id: `id-${i}` }),
    verdict: { decision: "EXPIRE" as const, reason: "OK_ZERO_ATTEMPTS" as const },
  }));
  const plan = planWrites(many, 50);
  check("51 candidates with cap 50: 50 written, 1 deferred", plan.write.length === 50 && plan.deferred.length === 1);
}

// 14. Output carries no personal data.
{
  const line = formatSweepLine(candidate(), untouched(), { decision: "EXPIRE", reason: "OK_ZERO_ATTEMPTS" }, NOW);
  const fields = line.split("\t");
  check("a dry-run line has ten fields", fields.length === 10);
  check("a dry-run line carries no user id or email", !/@/.test(line) && !/user/i.test(line));
  check("a dry-run line starts with the order id", fields[0] === candidate().id);
}

// 15. The write can never be widened by a later edit: the predicates are in the statement.
{
  const script = fs.readFileSync(path.join(__dirname, "sweep-abandoned-payment-orders.ts"), "utf8");
  const writeFn = script.slice(script.indexOf("async function expireOne"), script.indexOf("async function postCheck"));
  check("the write filters on status=created", writeFn.includes('"status=eq.created"'));
  check("the write filters on provider_order_id", writeFn.includes("provider_order_id=eq."));
  check("the write filters on the same cutoff", writeFn.includes("created_at=lt."));
  check("the write sets updated_at explicitly", writeFn.includes("updated_at: new Date().toISOString()"));
  check("the candidate read never selects user_id", !script.includes("user_id"));
  check("the script refuses to run without the window", script.includes("--window-hours <positive number> is required"));
  check("the script refuses to run without provider keys", script.includes("RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET not configured"));
  check("dry run is the default", script.includes("const apply = process.argv.includes(\"--apply\")"));
}

// 16. A captured payment on an order we expired still grants, without double-granting.
{
  const row = {
    status: "expired",
    paid_at: null as string | null,
    plan_code: "weekly",
    addon_code: null as string | null,
    amount_paise: 49900,
    currency: "INR",
  };
  const proof = { capturedAmountPaise: 49900, capturedCurrency: "INR", hasAddonCredit: false };

  check("a created row needs no recovery", decideReopen({ ...row, status: "created" }, proof) === "NOT_EXPIRED");
  check("a paid row needs no recovery", decideReopen({ ...row, status: "paid" }, proof) === "NOT_EXPIRED");
  check("an expired row with paid_at set is already granted", decideReopen({ ...row, paid_at: "2026-12-01T00:00:00Z" }, proof) === "ALREADY_GRANTED");
  check(
    "an expired add-on with a credit row for this order is already granted",
    decideReopen({ ...row, plan_code: null, addon_code: "addon_30" }, { ...proof, hasAddonCredit: true }) === "ALREADY_GRANTED"
  );
  check(
    "a captured amount that differs from the row is not proof",
    decideReopen(row, { ...proof, capturedAmountPaise: 100 }) === "NO_PROOF"
  );
  check(
    "a captured currency that differs from the row is not proof",
    decideReopen(row, { ...proof, capturedCurrency: "USD" }) === "NO_PROOF"
  );
  check("a missing captured currency is not proof", decideReopen(row, { ...proof, capturedCurrency: "" }) === "NO_PROOF");
  check("an expired row with nothing granted reopens", decideReopen(row, proof) === "REOPENED");
}

// 17. Both fulfilment paths reopen before they grant, and the reopen cannot overwrite a grant.
{
  const recovery = fs.readFileSync(path.join(__dirname, "../src/lib/billing/expiredOrderRecovery.ts"), "utf8");
  check("the reopen write re-checks status=expired", recovery.includes('.eq("status", "expired")'));
  check("the reopen write re-checks paid_at is null", recovery.includes('.is("paid_at", null)'));
  const verifyRoute = fs.readFileSync(path.join(__dirname, "../src/app/api/billing/razorpay/verify/route.ts"), "utf8");
  const webhookRoute = fs.readFileSync(path.join(__dirname, "../src/app/api/billing/razorpay/webhook/route.ts"), "utf8");
  check(
    "verify reopens an expired order before the RPC",
    verifyRoute.indexOf("reopenExpiredOrderForCapture(") > 0 &&
      verifyRoute.indexOf("reopenExpiredOrderForCapture(") < verifyRoute.indexOf('rpc("fulfil_payment_order"')
  );
  check(
    "webhook reopens an expired order before the RPC",
    webhookRoute.indexOf("reopenExpiredOrderForCapture(") > 0 &&
      webhookRoute.indexOf("reopenExpiredOrderForCapture(") < webhookRoute.indexOf('rpc("fulfil_payment_order"')
  );
}

// 18. An auto-renew checkout is a subscription at the provider, not an order (30 Dec 2026). Every `sub_` row used to be
// asked for at /v1/orders, answered "no such order", and was skipped for ever.
{
  const mandate = candidate({ providerOrderId: "sub_U1abandoned" });
  const says = (p: Partial<ProviderOrderFacts> = {}): ProviderOrderFacts => ({ ok: true, id: "sub_U1abandoned", status: "expired", paymentsCount: 0, ...p });
  const reason = (p: Partial<ProviderOrderFacts>) => decideSweep(mandate, says(p)).reason;
  check("a mandate the provider ended, never charged: expires", decideSweep(mandate, says()).decision === "EXPIRE" && reason({}) === "OK_MANDATE_ENDED_UNPAID");
  check("a cancelled mandate, never charged: expires", reason({ status: "cancelled" }) === "OK_MANDATE_ENDED_UNPAID");
  check("a mandate that can still be paid is left alone", reason({ status: "created" }) === "MANDATE_STILL_PAYABLE");
  check("an authorised mandate is left alone", reason({ status: "authenticated" }) === "MANDATE_AUTHORISED" && reason({ status: "active" }) === "MANDATE_AUTHORISED");
  check("a mandate that was charged is left alone, ended or not", reason({ paymentsCount: 1 }) === "PROVIDER_PAID" && reason({ status: "active", paymentsCount: 1 }) === "PROVIDER_PAID");
  check("no paid_count is not zero charges", reason({ paymentsCount: null }) === "PROVIDER_ERROR");
  check("another mandate's answer is not proof", reason({ id: "sub_OTHER" }) === "ID_MISMATCH");
  check("a mandate state we do not know is not proof", reason({ status: "halted" }) === "STATUS_UNKNOWN");
}

// 19. The script itself, run whole with a stand-in network: which address it asks, and what it writes.
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sweep-"));
  const stub = path.join(dir, "network.cjs");
  fs.writeFileSync(
    stub,
    `const old = new Date(Date.now() - 48 * 3600000).toISOString();
     const row = (id, ref) => ({ id, provider_order_id: ref, amount_paise: 47900, currency: "INR", created_at: old, mode: "live" });
     const subs = { sub_dead: { status: "expired", paid_count: 0 }, sub_open: { status: "created", paid_count: 0 }, sub_paid: { status: "active", paid_count: 1 } };
     globalThis.fetch = async (input, init) => {
       const u = new URL(String(input)); const method = (init && init.method) || "GET";
       console.log("NET " + method + " " + u.pathname + (method === "PATCH" ? " " + u.searchParams.get("id") : ""));
       const answer = (body, status = 200) => new Response(JSON.stringify(body), { status });
       if (u.hostname === "api.razorpay.com") {
         const id = u.pathname.split("/").pop();
         return u.pathname.startsWith("/v1/subscriptions/") ? answer({ id, ...subs[id] }) : answer({ error: "no such order" }, 400);
       }
       if (method === "PATCH") return answer([{ id: "x" }]);
       if (u.searchParams.get("select") === "id,status") return answer([{ id: "row-dead", status: "expired" }]);
       return answer([row("row-dead", "sub_dead"), row("row-open", "sub_open"), row("row-paid", "sub_paid")]);
     };`
  );
  const out = execFileSync(
    process.execPath,
    ["--require", stub, "--import", "tsx", path.join(__dirname, "sweep-abandoned-payment-orders.ts"), "--window-hours", "24", "--mode", "live", "--apply"],
    {
      encoding: "utf8",
      cwd: path.join(__dirname, ".."),
      env: { ...process.env, NEXT_PUBLIC_SUPABASE_URL: "https://db.invalid", SUPABASE_SERVICE_ROLE_KEY: "k", RAZORPAY_KEY_ID: "rzp_live_x", RAZORPAY_KEY_SECRET: "s" },
    }
  );
  fs.rmSync(dir, { recursive: true, force: true });
  check("the script asks for a mandate at /v1/subscriptions, never at /v1/orders", out.includes("NET GET /v1/subscriptions/sub_dead") && !out.includes("/v1/orders/"));
  const writes = out.split("\n").filter((l) => l.startsWith("NET PATCH"));
  check("the script retires the dead mandate's row and no other", writes.length === 1 && writes[0].endsWith("eq.row-dead"));
  check("the script only reads from the provider", !/NET (POST|PATCH|DELETE) \/v1\/(subscriptions|orders)/.test(out));
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
