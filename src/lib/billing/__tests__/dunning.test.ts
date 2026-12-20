import { beforeEach, describe, expect, it, vi } from "vitest";

const mockUpdate = vi.fn();
const mockEq = vi.fn();
const mockInsert = vi.fn();
const mockFrom = vi.fn();

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ from: mockFrom }),
}));

vi.mock("@/lib/observability/logger", () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

import { processFailedRenewalDunning } from "../dunning";

describe("failed renewal dunning", () => {
  beforeEach(() => {
    mockUpdate.mockReset().mockReturnValue({ eq: mockEq });
    mockEq.mockReset().mockResolvedValue({ error: null });
    mockInsert.mockReset().mockResolvedValue({ error: null });
    mockFrom.mockReset().mockImplementation((table: string) => {
      if (table === "subscriptions") return { update: mockUpdate };
      if (table === "dunning_logs") return { insert: mockInsert };
      throw new Error(`unexpected table ${table}`);
    });
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test-key";
  });

  it("puts the subscription in a seven-day grace period", async () => {
    const before = Date.now();
    await processFailedRenewalDunning({ userId: "user_1", provider: "razorpay", subscriptionId: "sub_1" });

    expect(mockFrom).toHaveBeenCalledWith("subscriptions");
    const update = mockUpdate.mock.calls[0][0];
    expect(update.status).toBe("in_grace_period");
    expect(mockEq).toHaveBeenCalledWith("user_id", "user_1");

    const graceEnd = new Date(update.grace_period_end).getTime();
    const sevenDays = 7 * 24 * 60 * 60 * 1000;
    expect(graceEnd - before).toBeGreaterThanOrEqual(sevenDays - 1000);
    expect(graceEnd - before).toBeLessThanOrEqual(sevenDays + 1000);
  });

  it("queues the dunning email and records the same grace end it granted", async () => {
    await processFailedRenewalDunning({ userId: "user_1", provider: "razorpay", subscriptionId: "sub_1" });

    expect(mockFrom).toHaveBeenCalledWith("dunning_logs");
    const insert = mockInsert.mock.calls[0][0];
    expect(insert.user_id).toBe("user_1");
    expect(insert.provider).toBe("razorpay");
    expect(insert.event_type).toBe("payment_failed");
    expect(insert.dunning_email_queued).toBe(true);
    expect(insert.grace_period_expires_at).toBe(mockUpdate.mock.calls[0][0].grace_period_end);
  });

  it("does nothing when no key is configured at all", async () => {
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

    await processFailedRenewalDunning({ userId: "user_1", provider: "razorpay" });

    expect(mockFrom).not.toHaveBeenCalled();
  });

  /* Security, 20 Dec. The function used to fall back to NEXT_PUBLIC_SUPABASE_ANON_KEY. Both tables have RLS enabled
     and their only write policy is TO service_role (20261008_phase3_subscriptions_and_billing.sql), so that fallback
     cannot grant a grace period or queue an email: it updates zero rows and inserts nothing, while the unread result
     lets the function log success. A misconfigured deployment would look like it was dunning and would not be. */
  it("never writes with the anon key when the service key is missing", async () => {
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key-must-not-be-used";

    await processFailedRenewalDunning({ userId: "user_1", provider: "razorpay" });

    expect(mockFrom).not.toHaveBeenCalled();
  });

  it("does nothing without a service key, rather than writing with the anon key", async () => {
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

    await processFailedRenewalDunning({ userId: "user_1", provider: "razorpay" });

    expect(mockFrom).not.toHaveBeenCalled();
  });

  it("swallows a storage failure instead of failing the webhook that called it", async () => {
    mockEq.mockRejectedValue(new Error("network down"));

    await expect(
      processFailedRenewalDunning({ userId: "user_1", provider: "razorpay" })
    ).resolves.toBeUndefined();
  });
});
