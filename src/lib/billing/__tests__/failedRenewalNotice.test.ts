import { beforeEach, describe, expect, it, vi } from "vitest";

const logger = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
const mockProcess = vi.hoisted(() => vi.fn(async (_payload?: any) => undefined));

vi.mock("@/lib/observability/logger", () => ({ createLogger: () => logger }));
vi.mock("../dunning", () => ({ processFailedRenewalDunning: (payload?: any) => mockProcess(payload) }));

import { queueFailedRenewalNotice } from "../failedRenewalNotice";

const NOW = new Date("2027-01-02T06:00:00Z");
const DAY = 24 * 60 * 60 * 1000;

interface State {
  byColumn?: any;
  byMetadata?: any;
  recentNotice?: any;
  recentError?: any;
  email?: string | null;
}

function makeClient(state: State) {
  const reads: string[] = [];
  const from = (table: string) => {
    const filters: Record<string, any> = {};
    const q: any = {
      select: () => q,
      eq: (col: string, val: any) => ((filters[col] = val), q),
      gte: () => q,
      limit: () => q,
      maybeSingle: async () => {
        if (table === "subscriptions") {
          reads.push(filters.subscription_id ? "sub:column" : "sub:metadata");
          return { data: (filters.subscription_id ? state.byColumn : state.byMetadata) ?? null, error: null };
        }
        if (table === "dunning_logs") {
          reads.push("dunning_logs");
          return { data: state.recentNotice ?? null, error: state.recentError ?? null };
        }
        return { data: null, error: null };
      },
    };
    return q;
  };
  return {
    client: {
      from,
      auth: { admin: { getUserById: async () => ({ data: { user: { email: state.email ?? null } }, error: null }) } },
    },
    reads,
  };
}

const activeRow = { id: "sub_row_1", user_id: "user_1", status: "active", grace_period_end: null };

describe("failed-renewal notice", () => {
  beforeEach(() => {
    mockProcess.mockClear();
    logger.info.mockReset();
    logger.warn.mockReset();
    logger.error.mockReset();
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test-key";
  });

  it("queues the notice and grants the grace period when the row is not in one", async () => {
    const { client } = makeClient({ byColumn: activeRow, email: "candidate@example.com" });

    const result = await queueFailedRenewalNotice({
      supabase: client,
      subscriptionId: "sub_1",
      providerPaymentId: "pay_1",
      failureReason: "card_declined",
      now: NOW,
    });

    expect(result).toEqual({ requested: true, reason: "queued", userId: "user_1", gracePeriodEnd: undefined });
    expect(mockProcess).toHaveBeenCalledTimes(1);
    expect(mockProcess.mock.calls[0][0]).toMatchObject({
      userId: "user_1",
      provider: "razorpay",
      subscriptionId: "sub_1",
      failureReason: "card_declined",
      userEmail: "candidate@example.com",
      noticeOnlyGraceEnd: undefined,
    });
  });

  it("does not extend a live grace period: the deadline travels through and only the notice is queued", async () => {
    const liveEnd = new Date(NOW.getTime() + 5 * DAY).toISOString();
    const { client } = makeClient({
      byColumn: { ...activeRow, status: "in_grace_period", grace_period_end: liveEnd },
      email: "candidate@example.com",
    });

    const result = await queueFailedRenewalNotice({ supabase: client, subscriptionId: "sub_1", now: NOW });

    expect(result).toEqual({
      requested: true,
      reason: "queued_without_grace_extension",
      userId: "user_1",
      gracePeriodEnd: liveEnd,
    });
    expect(mockProcess.mock.calls[0][0]).toMatchObject({ noticeOnlyGraceEnd: liveEnd });
  });

  it("grants a fresh grace period when the recorded one has already expired", async () => {
    const expired = new Date(NOW.getTime() - DAY).toISOString();
    const { client } = makeClient({
      byColumn: { ...activeRow, status: "in_grace_period", grace_period_end: expired },
      email: "candidate@example.com",
    });

    const result = await queueFailedRenewalNotice({ supabase: client, subscriptionId: "sub_1", now: NOW });

    expect(result.reason).toBe("queued");
    expect(mockProcess.mock.calls[0][0]).toMatchObject({ noticeOnlyGraceEnd: undefined });
  });

  it("reads the mandate from metadata when the column does not carry it", async () => {
    const { client, reads } = makeClient({ byColumn: null, byMetadata: activeRow, email: "a@b.co" });

    const result = await queueFailedRenewalNotice({ supabase: client, subscriptionId: "sub_legacy", now: NOW });

    expect(reads).toEqual(["sub:column", "sub:metadata", "dunning_logs"]);
    expect(result.requested).toBe(true);
  });

  it("does nothing when no subscription row matches the failed attempt", async () => {
    const { client } = makeClient({ byColumn: null, byMetadata: null, email: "a@b.co" });

    const result = await queueFailedRenewalNotice({ supabase: client, subscriptionId: "order_pay_1", now: NOW });

    expect(result).toEqual({ requested: false, reason: "no_subscription_row" });
    expect(mockProcess).not.toHaveBeenCalled();
  });

  it("queues at most one notice per cycle, however many times Razorpay retries", async () => {
    const { client } = makeClient({ byColumn: activeRow, recentNotice: { id: "dunning_1" }, email: "a@b.co" });

    const result = await queueFailedRenewalNotice({ supabase: client, subscriptionId: "sub_1", now: NOW });

    expect(result).toEqual({ requested: false, reason: "already_notified", userId: "user_1" });
    expect(mockProcess).not.toHaveBeenCalled();
  });

  it("queues anyway when the outbox could not be read, and says why", async () => {
    const { client } = makeClient({
      byColumn: activeRow,
      recentError: { message: "connection reset" },
      email: "a@b.co",
    });

    const result = await queueFailedRenewalNotice({ supabase: client, subscriptionId: "sub_1", now: NOW });

    expect(result.requested).toBe(true);
    expect(logger.warn).toHaveBeenCalled();
  });

  it("refuses without a service-role key rather than writing as someone else", async () => {
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    const { client } = makeClient({ byColumn: activeRow, email: "a@b.co" });

    const result = await queueFailedRenewalNotice({ supabase: client, subscriptionId: "sub_1", now: NOW });

    expect(result).toEqual({ requested: false, reason: "no_service_role_key" });
    expect(mockProcess).not.toHaveBeenCalled();
  });

  it("still records the notice when no address could be resolved, and says the send will fail", async () => {
    const { client } = makeClient({ byColumn: activeRow, email: null });

    const result = await queueFailedRenewalNotice({ supabase: client, subscriptionId: "sub_1", now: NOW });

    expect(result.requested).toBe(true);
    expect(mockProcess.mock.calls[0][0].userEmail).toBeUndefined();
    expect(logger.warn).toHaveBeenCalled();
  });

  it("names the failed payment in the reason when the provider sent no error code", async () => {
    const { client } = makeClient({ byColumn: activeRow, email: "a@b.co" });

    await queueFailedRenewalNotice({
      supabase: client,
      subscriptionId: "sub_1",
      providerPaymentId: "pay_9",
      now: NOW,
    });

    expect(mockProcess.mock.calls[0][0].failureReason).toBe("payment pay_9 failed");
  });
});
