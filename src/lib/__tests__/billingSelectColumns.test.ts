import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";

// Guard for DB sheet rank 72 (select-star narrowing), billing-critical reads.
// Each case pins a narrowed .select() list to the exact set of row fields the
// surrounding code reads, so a narrowed billing read can never silently drop a
// field the entitlement/period/quota logic consumes (or carry an unused one).

const ROOT = join(__dirname, "..", "..", "..");

interface Case {
  label: string;
  selectFile: string;
  selectStart: string;
  selectEnd: string;
  table: string;
  readFile: string;
  readStart: string;
  readEnd: string;
  vars: string[];
  /** Extra windows whose field reads also count: a reader that hands its row to shared code
   *  still has to select every field that code reads. */
  extraReadFiles?: Array<{ file: string; start: string; end: string }>;
}

const CASES: Case[] = [
  {
    label: "quota.ts subscriptions",
    selectFile: "src/lib/billing/quota.ts",
    selectStart: "export async function getPlanQuota",
    selectEnd: '.from("plans")',
    table: "subscriptions",
    readFile: "src/lib/billing/quota.ts",
    readStart: "export async function getPlanQuota",
    readEnd: "// 5. Query plan usage events",
    vars: ["sub"],
  },
  {
    label: "quota.ts plans",
    selectFile: "src/lib/billing/quota.ts",
    selectStart: '.from("plans")',
    selectEnd: "PLAN_DEFINITIONS",
    table: "plans",
    readFile: "src/lib/billing/quota.ts",
    readStart: '.from("plans")',
    readEnd: "Fallback cleanly",
    vars: ["dbPlan"],
  },
  {
    label: "subscription.ts retry read",
    selectFile: "src/lib/billing/subscription.ts",
    selectStart: "async function querySubscriptionWithRetry",
    selectEnd: "export async function getProAccessStatus",
    table: "subscriptions",
    readFile: "src/lib/billing/subscription.ts",
    readStart: "export async function getProAccessStatus",
    readEnd: "export function setLocalProActive",
    vars: ["sub"],
    extraReadFiles: [{ file: "src/lib/billing/entitlementRules.ts", start: "export function decideEntitlement", end: "// --- end of decision table ---" }],
  },
  {
    // The select lives in readUserSubscription; getUserSubscription is a wrapper over it.
    label: "subscription.ts readUserSubscription",
    selectFile: "src/lib/billing/subscription.ts",
    selectStart: "export async function readUserSubscription",
    selectEnd: "export async function getUserSubscription",
    table: "subscriptions",
    readFile: "src/lib/billing/subscription.ts",
    readStart: "export async function readUserSubscription",
    readEnd: "export async function getUserSubscription",
    vars: ["sub"],
  },
  {
    label: "serverEntitlement.ts",
    selectFile: "src/lib/billing/serverEntitlement.ts",
    selectStart: "export async function getServerEntitlement",
    selectEnd: "catch (err)",
    table: "subscriptions",
    readFile: "src/lib/billing/serverEntitlement.ts",
    readStart: "export async function getServerEntitlement",
    readEnd: "catch (err)",
    vars: ["sub"],
    // The row's meaning is decided by the shared table now, so the fields it reads are part of
    // what the select list must cover. Same rule as before, one file further in.
    extraReadFiles: [{ file: "src/lib/billing/entitlementRules.ts", start: "export function decideEntitlement", end: "// --- end of decision table ---" }],
  },
  {
    label: "verify route order lookup",
    selectFile: "src/app/api/billing/razorpay/verify/route.ts",
    selectStart: "// Look up order in payment_orders table",
    selectEnd: "if (orderErr || !orderRow)",
    table: "payment_orders",
    readFile: "src/app/api/billing/razorpay/verify/route.ts",
    readStart: "if (orderErr || !orderRow)",
    readEnd: "// Fulfillment happens only through the atomic SQL RPC fulfil_payment_order",
    vars: ["orderRow"],
  },
];

function windowOf(file: string, start: string, end: string): string {
  const src = readFileSync(join(ROOT, file), "utf8");
  const a = src.indexOf(start);
  expect(a, `${file}: start marker not found: ${start}`).toBeGreaterThanOrEqual(0);
  const b = src.indexOf(end, a + start.length);
  expect(b, `${file}: end marker not found: ${end}`).toBeGreaterThan(a);
  return src.slice(a, b);
}

describe("billing narrowed select lists (DB sheet rank 72)", () => {
  CASES.forEach((c) => {
    it(`${c.label}: select list equals the fields the code reads`, () => {
      const selWin = windowOf(c.selectFile, c.selectStart, c.selectEnd);
      const re = new RegExp('\\.from\\("' + c.table + '"\\)\\s*\\.select\\("([^"]+)"\\)');
      const m = re.exec(selWin);
      expect(m, `${c.label}: named select list not found (still select("*")?)`).not.toBeNull();
      const selected = (m as RegExpExecArray)[1].split(",").map((x) => x.trim()).sort();

      const readWin = windowOf(c.readFile, c.readStart, c.readEnd);
      const read: string[] = [];
      const collect = (win: string) => {
        c.vars.forEach((v) => {
          const rr = new RegExp("\\b" + v + "\\??\\.([a-z_]+)", "g");
          let r: RegExpExecArray | null = null;
          while ((r = rr.exec(win)) !== null) {
            if (read.indexOf(r[1]) === -1) read.push(r[1]);
          }
        });
      };
      collect(readWin);
      for (const extra of c.extraReadFiles || []) {
        collect(windowOf(extra.file, extra.start, extra.end));
      }      expect(selected, `${c.label}: select list must equal the fields read`).toEqual(read.sort());
    });
  });

  it("verify route uses RPC-only fulfilment with zero JS grant writes to subscriptions or credits", () => {
    const src = readFileSync(join(ROOT, "src/app/api/billing/razorpay/verify/route.ts"), "utf8");
    expect(src).toContain('supabaseAdmin.rpc("fulfil_payment_order"');
    expect(src).not.toContain('.from("subscriptions")');
    expect(src).not.toContain('.from("user_addon_credits")');
    expect(src).not.toContain('.update({ status: "paid"');
  });

  it("migration 20261113a enforces strict ACL revoking from public, anon, and authenticated and granting only service_role", () => {
    const migPath = join(ROOT, "supabase/migrations/20261113a_addon_credit_expiry_subscription_sync.sql");
    const content = readFileSync(migPath, "utf8");
    expect(content).toContain("REVOKE ALL ON FUNCTION public.fulfil_payment_order(text, uuid, text) FROM public;");
    expect(content).toContain("REVOKE ALL ON FUNCTION public.fulfil_payment_order(text, uuid, text) FROM anon;");
    expect(content).toContain("REVOKE ALL ON FUNCTION public.fulfil_payment_order(text, uuid, text) FROM authenticated;");
    expect(content).toContain("GRANT EXECUTE ON FUNCTION public.fulfil_payment_order(text, uuid, text) TO service_role;");

    const grantLines = content
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => /^GRANT\s+/i.test(l));
    expect(grantLines).toEqual(["GRANT EXECUTE ON FUNCTION public.fulfil_payment_order(text, uuid, text) TO service_role;"]);
  });
});

// The behavioural form of the case above: no source slicing. The fake client returns ONLY the columns the
// read asked for, the way a real database does, so a field the code consumes but the select omits arrives
// undefined and the mapping assertion below fails. A column selected and never consumed fails the reverse
// check. This survives refactors; the marker window does not.
const SELECTED_TO_FIELD: Record<string, string> = {
  id: "id",
  user_id: "userId",
  provider: "provider",
  subscription_id: "subscriptionId",
  plan_id: "planId",
  currency: "currency",
  amount: "amount",
  status: "status",
  current_period_start: "currentPeriodStart",
  current_period_end: "currentPeriodEnd",
  grace_period_end: "gracePeriodEnd",
  cancel_at_period_end: "cancelAtPeriodEnd",
  metadata: "metadata",
};

describe("readUserSubscription reads exactly the columns it consumes", () => {
  it("every selected column reaches the returned subscription, and nothing it reads is missing", async () => {
    const { readUserSubscription } = await import("@/lib/billing/subscription");
    const periodStart = "2026-12-01T00:00:00.000Z";
    const periodEnd = "2027-01-01T00:00:00.000Z"; // future, so an active row stays active
    const row: Record<string, unknown> = {
      id: "sub-1",
      user_id: "u-1",
      provider: "razorpay",
      subscription_id: "rzp-1",
      plan_id: "pro",
      currency: "INR",
      amount: 49900,
      status: "active",
      current_period_start: periodStart,
      current_period_end: periodEnd,
      grace_period_end: null,
      cancel_at_period_end: false,
      metadata: { razorpay_subscription_id: "rzp-1" },
    };
    let asked: string[] = [];
    const client = {
      auth: { getSession: async () => ({ data: { session: { user: { id: "u-1" } } } }) },
      from: () => ({
        select: (cols: string) => {
          asked = cols.split(",").map((c) => c.trim());
          // A real database returns the requested columns only.
          const projected = Object.fromEntries(asked.filter((c) => c in row).map((c) => [c, row[c]]));
          const result = { data: projected, error: null };
          return {
            eq: () => ({ order: () => ({ limit: () => ({ maybeSingle: async () => result }) }) }),
          };
        },
      }),
    };

    const { subscription, status } = await readUserSubscription("u-1", client);
    expect(status).toBe("ready");
    expect(subscription).not.toBeNull();
    expect(asked).not.toContain("*");

    // Reverse direction: nothing selected that the code never consumes.
    expect(asked.slice().sort()).toEqual(Object.keys(SELECTED_TO_FIELD).sort());

    // Forward direction: every consumed field survived the projection, so nothing it reads was left out.
    const sub = subscription as unknown as Record<string, unknown>;
    expect(sub.id).toBe("sub-1");
    expect(sub.userId).toBe("u-1");
    expect(sub.provider).toBe("razorpay");
    expect(sub.subscriptionId).toBe("rzp-1");
    expect(sub.currency).toBe("INR");
    expect(sub.amount).toBe(499); // paise to rupees
    expect(sub.status).toBe("active");
    expect(sub.currentPeriodStart).toBe(periodStart);
    expect(sub.currentPeriodEnd).toBe(periodEnd);
    expect(sub.gracePeriodEnd ?? null).toBeNull();
    expect(sub.cancelAtPeriodEnd).toBe(false);
    expect(sub.metadata).toEqual({ razorpay_subscription_id: "rzp-1" });
    expect(sub.planId).toBeTruthy();
  });
});
