import { beforeEach, describe, expect, it, vi } from "vitest";

const mockUpdate = vi.fn();
const mockEq = vi.fn();
const mockSelect = vi.fn();
const mockInsert = vi.fn();
const mockFrom = vi.fn();
const logger = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ from: mockFrom }),
}));

vi.mock("@/lib/observability/logger", () => ({
  createLogger: () => logger,
}));

import { processFailedRenewalDunning } from "../dunning";

const successLogged = () =>
  logger.info.mock.calls.some((c) => String(c[0]).includes("placed in 7-day grace period"));

describe("failed renewal dunning", () => {
  beforeEach(() => {
    mockUpdate.mockReset().mockReturnValue({ eq: mockEq });
    mockEq.mockReset().mockReturnValue({ select: mockSelect });
    mockSelect.mockReset().mockResolvedValue({ data: [{ id: "sub_row_1" }], error: null });
    mockInsert.mockReset().mockResolvedValue({ error: null });
    mockFrom.mockReset().mockImplementation((table: string) => {
      if (table === "subscriptions") return { update: mockUpdate };
      if (table === "dunning_logs") return { insert: mockInsert };
      throw new Error(`unexpected table ${table}`);
    });
    logger.info.mockReset();
    logger.warn.mockReset();
    logger.error.mockReset();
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
    expect(successLogged()).toBe(true);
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
    mockEq.mockReturnValue({ select: vi.fn().mockRejectedValue(new Error("network down")) });

    await expect(
      processFailedRenewalDunning({ userId: "user_1", provider: "razorpay" })
    ).resolves.toBeUndefined();
  });

  /* Row 243, the half that was still open: a write that returned an error, or changed no rows, still ended in
     "placed in 7-day grace period, dunning email queued". Each case below reds if the error is read again as success. */
  it("an error on the grace-period update is never logged as a granted grace period", async () => {
    mockSelect.mockResolvedValue({ data: null, error: { message: "permission denied for table subscriptions" } });

    await processFailedRenewalDunning({ userId: "user_1", provider: "razorpay" });

    expect(successLogged()).toBe(false);
    expect(logger.error).toHaveBeenCalled();
    const audit = mockInsert.mock.calls[0][0];
    expect(audit.dunning_email_queued).toBe(false);
    expect(audit.metadata.grace_days_granted).toBe(0);
    expect(audit.metadata.grace_grant_failure_reason).toContain("permission denied");
  });

  it("a zero-row update is a failure, not a silence: no grace period is claimed", async () => {
    mockSelect.mockResolvedValue({ data: [], error: null });

    await processFailedRenewalDunning({ userId: "user_1", provider: "razorpay" });

    expect(successLogged()).toBe(false);
    expect(logger.error).toHaveBeenCalled();
    const audit = mockInsert.mock.calls[0][0];
    expect(audit.dunning_email_queued).toBe(false);
    expect(audit.metadata.grace_grant_failed).toBe(true);
    expect(audit.metadata.grace_grant_failure_reason).toContain("no subscription row");
  });

  /* Card #4444: a declined renewal whose mandate is already inside a live grace period owes the notice and not a
     second week of access. The caller reads the existing deadline and passes it in; nothing is written to the row. */
  it("notice-only: an existing deadline is not extended, and the row is not written", async () => {
    const existingEnd = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString();

    await processFailedRenewalDunning({
      userId: "user_1",
      provider: "razorpay",
      subscriptionId: "sub_1",
      noticeOnlyGraceEnd: existingEnd,
    });

    expect(mockUpdate).not.toHaveBeenCalled();
    const row = mockInsert.mock.calls[0][0];
    expect(row.grace_period_expires_at).toBe(existingEnd);
    expect(row.dunning_email_queued).toBe(true);
    expect(row.metadata.grace_days_granted).toBe(0);
    expect(row.metadata.notice_only).toBe(true);
    expect(successLogged()).toBe(false);
    expect(String(logger.info.mock.calls[0][0])).toContain("deadline did not move");
  });

  it("notice-only with an unreadable deadline falls back to granting the seven days", async () => {
    await processFailedRenewalDunning({
      userId: "user_1",
      provider: "razorpay",
      noticeOnlyGraceEnd: "not-a-date",
    });

    expect(mockUpdate).toHaveBeenCalled();
    expect(successLogged()).toBe(true);
  });

  it("a failed email insert says the grace period landed and the email did not", async () => {
    mockInsert.mockResolvedValue({ error: { message: "insert refused" } });

    await processFailedRenewalDunning({ userId: "user_1", provider: "razorpay" });

    expect(successLogged()).toBe(false);
    expect(logger.error).toHaveBeenCalled();
    const line = String(logger.error.mock.calls[0][0]);
    expect(line).toContain("Grace period granted");
    expect(line).toContain("NOT queued");
  });
});
