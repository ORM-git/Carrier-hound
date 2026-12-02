// Audit pass 1: the Razorpay webhook takes the Supabase URL from env only and fails closed without it.
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { beforeEach, expect, it, vi } from "vitest";

const createClient = vi.hoisted(() => vi.fn());
vi.mock("@supabase/supabase-js", () => ({ createClient }));
const cf = vi.hoisted(() => ({ env: {} as Record<string, string> }));
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: cf.env }) }));

import { POST } from "@/app/api/billing/razorpay/webhook/route";

const SECRET = "fixture-webhook-secret";
const post = () => {
  const body = JSON.stringify({
    event: "payment.captured",
    payload: { payment: { entity: { id: "pay_1", order_id: "order_1", amount: 29900, currency: "INR", status: "captured" } } },
  });
  return POST(new Request("http://localhost/api/billing/razorpay/webhook", {
    method: "POST",
    headers: {
      "x-razorpay-signature": createHmac("sha256", SECRET).update(body).digest("hex"),
      "x-razorpay-event-id": "evt_1",
    },
    body,
  }));
};

beforeEach(() => {
  vi.unstubAllEnvs();
  createClient.mockReset();
  createClient.mockImplementation(() => { throw new Error("stop after client creation"); });
  for (const k of ["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_SERVICE_KEY"]) vi.stubEnv(k, "");
  cf.env = {
    NEXT_PUBLIC_BILLING_ENABLED: "true",
    NEXT_PUBLIC_RAZORPAY_KEY_ID: "rzp_test_fixture",
    RAZORPAY_WEBHOOK_SECRET: SECRET,
    SUPABASE_SERVICE_ROLE_KEY: "service-fixture",
  };
});

it("missing URL: 500 with a clear error and no client is ever created", async () => {
  const res = await post();
  expect([res.status, await res.json()]).toEqual([500, { error: "Supabase service configuration missing" }]);
  expect(createClient).not.toHaveBeenCalled();
});

it.each(["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_URL"])("%s set: the client is created with exactly that URL", async (name) => {
  cf.env[name] = "https://env-only.supabase.co";
  await post();
  expect(createClient).toHaveBeenCalledWith("https://env-only.supabase.co", "service-fixture", { auth: { persistSession: false } });
});

it("no project URL is hardcoded in the route", () => {
  expect(readFileSync("src/app/api/billing/razorpay/webhook/route.ts", "utf8")).not.toMatch(/https:\/\/[a-z]+\.supabase\.co/);
});
