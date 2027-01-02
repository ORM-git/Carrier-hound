import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkMandates, type PlanRow, type ProviderMandate } from "../mandateCheck";

const NOW = Date.parse("2027-01-02T04:30:00Z");
const DAY = 86_400_000;
const sec = (days: number) => (NOW + days * DAY) / 1000;
const iso = (days: number) => new Date(NOW + days * DAY).toISOString();

const mandate = (m: Partial<ProviderMandate> = {}): ProviderMandate => ({
  id: "sub_1", status: "active", paid_count: 1, current_start: sec(-10), current_end: sec(21), ended_at: null, created_at: sec(-10), ...m,
});
const plan = (p: Partial<PlanRow> = {}): PlanRow => ({
  subscription_id: "sub_1", pending: null, has_user: true, status: "active", cancel_at_period_end: false, current_period_end: iso(21), mode: "live", ...p,
});
const check = (mandates: ProviderMandate[], plans: PlanRow[], orderIds: string[] = []) =>
  checkMandates({ mandates, plans, orderIds: new Set(orderIds), nowMs: NOW }).map((f) => f.kind);

describe("Razorpay's mandates against our plans", () => {
  it.each([
    ["both agree", [mandate()], [plan()], [], []],
    ["a checkout nobody answered", [mandate({ status: "created", paid_count: 0 })], [], [], []],
    ["Razorpay charges a mandate we never recorded", [mandate()], [], [], ["MANDATE_NOT_RECORDED"]],
    ["a checkout of ours was paid and no plan was made", [mandate()], [], ["sub_1"], ["MANDATE_NOT_RECORDED"]],
    ["approved, not charged yet, and our checkout knows it", [mandate({ status: "authenticated", paid_count: 0 })], [], ["sub_1"], []],
    ["approved, not charged yet, and a plan waits for it", [mandate({ status: "authenticated", paid_count: 0 })], [plan({ subscription_id: null, pending: "sub_1" })], [], []],
    ["approved, not charged yet, and nothing of ours knows it", [mandate({ status: "authenticated", paid_count: 0 })], [], [], ["MANDATE_NOT_RECORDED"]],
    ["made a minute ago", [mandate({ created_at: sec(-0.001) })], [], [], []],
    ["the account was deleted", [mandate()], [plan({ has_user: false, status: "canceled" })], [], ["MANDATE_WITHOUT_ACCOUNT"]],
    ["ended here, charging there", [mandate()], [plan({ status: "canceled" })], [], ["ENDED_HERE_LIVE_AT_RAZORPAY"]],
    ["the reader cancelled and the paid period still runs", [mandate()], [plan({ cancel_at_period_end: true })], [], []],
    ["the reader cancelled, the period is over, and it still charges", [mandate()], [plan({ cancel_at_period_end: true, current_period_end: iso(-2) })], [], ["ENDED_HERE_LIVE_AT_RAZORPAY"]],
    ["a renewal we never heard of", [mandate({ paid_count: 2 })], [plan({ current_period_end: iso(-10) })], [], ["PAID_PERIOD_NOT_GRANTED"]],
    ["a renewal on a plan with no end date", [mandate()], [plan({ current_period_end: null })], [], ["PAID_PERIOD_NOT_GRANTED"]],
    ["a renewal taken a minute ago", [mandate({ current_start: sec(-0.001) })], [plan({ current_period_end: iso(0) })], [], []],
    ["a quarter that is two days longer at Razorpay", [mandate({ current_end: sec(23) })], [plan()], [], []],
    ["a failed charge we never heard of", [mandate({ status: "pending" })], [plan()], [], ["FAILED_CHARGE_NOT_RECORDED"]],
    ["a failed charge we know of", [mandate({ status: "pending" })], [plan({ status: "in_grace_period" })], [], []],
    ["halted, and we never heard of it", [mandate({ status: "halted" })], [plan()], [], ["FAILED_CHARGE_NOT_RECORDED"]],
    ["ended there, renewing here", [mandate({ status: "cancelled", ended_at: sec(-3) })], [plan()], [], ["ENDED_AT_RAZORPAY_LIVE_HERE"]],
    ["ended there a minute ago", [mandate({ status: "cancelled", ended_at: sec(-0.001) })], [plan()], [], []],
    ["ended there, and we know", [mandate({ status: "cancelled", ended_at: sec(-3) })], [plan({ cancel_at_period_end: true })], [], []],
    ["Razorpay does not list ours", [], [plan()], [], ["MANDATE_NOT_AT_RAZORPAY"]],
    ["a test-mode plan", [], [plan({ mode: "test" })], [], []],
    ["a one-time plan has no mandate", [], [plan({ subscription_id: null })], [], []],
  ] as Array<[string, ProviderMandate[], PlanRow[], string[], string[]]>)("%s", (_label, mandates, plans, orderIds, want) => {
    expect(check(mandates, plans, orderIds)).toEqual(want);
  });
});

describe("the daily script", () => {
  // Row 8 is an older one that keeps its mandate id in metadata alone.
  it("reads every mandate, reports the two that are wrong, writes nothing and prints no user id", () => {
    const dir = mkdtempSync(join(tmpdir(), "mandates-"));
    const stub = join(dir, "network.cjs");
    writeFileSync(
      stub,
      `const now = Math.floor(Date.now() / 1000), day = 86400;
       const all = Array.from({ length: 101 }, (_, i) => ({ id: "sub_" + i, status: "active", paid_count: 1, current_start: now - 5 * day, current_end: now + 20 * day, ended_at: null, created_at: now - 5 * day, customer_email: "reader@example.com" }));
       globalThis.fetch = async (input, init) => {
         const u = new URL(String(input));
         console.log("NET " + ((init && init.method) || "GET") + " " + u.hostname + u.pathname);
         const answer = (body) => new Response(JSON.stringify(body));
         if (u.hostname === "api.razorpay.com") { const s = Number(u.searchParams.get("skip")); return answer({ items: u.pathname.endsWith("/subscriptions") ? all.slice(s, s + 100) : [] }); }
         if (!u.pathname.endsWith("/subscriptions")) return answer([]);
         const asked = u.searchParams.get("select").split(",").map((c) => c.split(":")[0]);
         const row = (m, i) => ({ id: i, user_id: i === 7 ? null : "user-id-" + i, subscription_id: i === 8 ? null : m.id, older_id: i === 8 ? m.id : null, status: "active", cancel_at_period_end: false, current_period_end: new Date(m.current_end * 1000).toISOString(), mode: "live", pending: null, processed: [], initial: null, last: null });
         return answer(all.slice(0, 100).map(row).map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => asked.includes(k)))));
       };`
    );
    const env = { ...process.env, NEXT_PUBLIC_SUPABASE_URL: "https://db.invalid", SUPABASE_SERVICE_ROLE_KEY: "k", RAZORPAY_KEY_ID: "rzp_live_x", RAZORPAY_KEY_SECRET: "s" };
    const res = spawnSync(process.execPath, ["--require", stub, "--import", "tsx", "scripts/check-payments-with-provider.ts"], { encoding: "utf8", env });
    rmSync(dir, { recursive: true, force: true });
    const out = res.stdout + res.stderr;
    expect(out).toContain("findings=2 mandates=101");
    expect(out).toContain("MANDATE_WITHOUT_ACCOUNT sub_7:");
    expect(out).toContain("MANDATE_NOT_RECORDED sub_100:");
    expect(res.status).toBe(1);
    expect(out).not.toMatch(/NET (?!GET)/);
    expect(out).not.toMatch(/reader@example\.com|user-id-/);
  }, 30_000);
});
