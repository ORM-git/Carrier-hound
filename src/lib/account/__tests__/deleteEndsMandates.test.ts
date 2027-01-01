// 1 Jan 2027: deleting an account marked our subscription row canceled and never told Razorpay, so the mandate could go
// on charging a reader with no account left to cancel it from.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleAccountDeleteRequest } from "@/lib/account/deleteHandler";
import { createFakeSupabase, seedCompletedAccount } from "@/lib/auth/__tests__/fakeSupabase";

let status: string;
let cancelWorks: boolean;
let gateway: string[];

beforeEach(() => {
  (globalThis as any).__mockSentry = { captureMessage: () => {} };
  vi.stubEnv("NEXT_PUBLIC_RAZORPAY_KEY_ID", "rzp_live_fake");
  vi.stubEnv("RAZORPAY_KEY_SECRET", "secret-fake");
  status = "active";
  cancelWorks = true;
  gateway = [];
});
afterEach(() => vi.unstubAllEnvs());

async function run(seed: (add: (table: string, row: any) => Promise<unknown>, userId: string) => Promise<unknown>) {
  const db = createFakeSupabase();
  const user = db.signUp("reader@example.test");
  seedCompletedAccount(db, user.id);
  await seed((table, row) => db.client.from(table).upsert(row), user.id);
  const fetchFn = (async (url: any, init: any) => {
    gateway.push(`${init.method} ${String(url).split("/v1")[1]} user=${db.hasUser(user.id)}`);
    if (init.method === "POST") {
      if (!cancelWorks) return new Response("{}", { status: 400 });
      status = "cancelled";
    }
    return new Response(JSON.stringify({ id: "sub_1", status }), { status: 200 });
  }) as typeof fetch;
  const req = new Request("http://localhost/api/account/delete", { method: "POST", headers: { authorization: `Bearer ${user.id}` } });
  const res = await handleAccountDeleteRequest(req, { getSupabaseAdmin: () => db.client, fetchFn });
  return { db, user, status: res.status, body: await res.json() };
}

describe("deleting an account that has a mandate", () => {
  it("ends the mandate at Razorpay before the account goes", async () => {
    const r = await run((add, user_id) => add("subscriptions", { id: "s1", user_id, status: "active", subscription_id: "sub_1", metadata: { mode: "live" } }));
    expect(r.status).toBe(200);
    expect(gateway).toEqual(["POST /subscriptions/sub_1/cancel user=true"]);
    expect(r.db.hasUser(r.user.id)).toBe(false);
  });

  it("ends it whatever our own row says", async () => {
    await run((add, user_id) => add("subscriptions", { id: "s1", user_id, status: "past_due", subscription_id: "sub_1", metadata: {} }));
    expect(status).toBe("cancelled");
  });

  it("ends a checkout that was opened and never closed", async () => {
    await run((add, user_id) => add("payment_orders", { id: "o1", user_id, status: "created", mode: "live", provider_order_id: "sub_1" }));
    expect(status).toBe("cancelled");
  });

  it("deletes nothing when Razorpay does not confirm", async () => {
    cancelWorks = false;
    const r = await run((add, user_id) => add("subscriptions", { id: "s1", user_id, status: "active", subscription_id: "sub_1", metadata: {} }));
    expect(r.status).toBe(503);
    expect(r.body.code).toBe("MANDATE_NOT_ENDED");
    expect(r.db.hasUser(r.user.id)).toBe(true);
    expect(r.db.rowsOf("subscriptions")[0].status).toBe("active");
    expect(r.db.calls.some((c) => c.startsWith("delete:"))).toBe(false);
  });

  it("asks Razorpay nothing when there is no mandate", async () => {
    const r = await run((add, user_id) => add("subscriptions", { id: "s1", user_id, status: "active", subscription_id: null, metadata: {} }));
    expect(r.status).toBe(200);
    expect(gateway).toEqual([]);
  });
});
