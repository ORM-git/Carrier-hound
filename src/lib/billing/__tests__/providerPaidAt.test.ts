import { describe, expect, it } from "vitest";
import { providerPaidAt, recordProviderPaidAt } from "../providerPaidAt";

const NOW = Date.parse("2026-12-31T13:36:30Z");
const secs = (iso: string) => Math.round(Date.parse(iso) / 1000);

function client(row: any, opts: { readError?: any; writeError?: any } = {}) {
  const updates: any[] = [];
  const stub: any = {
    from: () => ({
      select: () => ({
        eq: () => ({ maybeSingle: async () => ({ data: opts.readError ? null : row, error: opts.readError ?? null }) }),
      }),
      update: (u: any) => {
        updates.push(u);
        const chain: any = { eq: () => chain, then: (r: any) => r({ error: opts.writeError ?? null }) };
        return chain;
      },
    }),
  };
  return { stub, updates };
}

describe("the provider's paid time", () => {
  it("comes from the payment entity's own timestamp", () => {
    expect(providerPaidAt({ created_at: secs("2026-12-31T13:35:58Z") }, secs("2026-12-31T13:36:04Z"), NOW)).toBe(
      "2026-12-31T13:35:58.000Z"
    );
  });

  it("falls back to the event's timestamp when the payment entity carries none", () => {
    expect(providerPaidAt({}, secs("2026-12-31T13:36:00Z"), NOW)).toBe("2026-12-31T13:36:00.000Z");
  });

  it("is nothing when the payload has no usable timestamp", () => {
    expect(providerPaidAt(null, undefined, NOW)).toBeNull();
    expect(providerPaidAt({ created_at: 0 }, "not-a-number", NOW)).toBeNull();
    expect(providerPaidAt({ created_at: "1750000000" }, null, NOW)).toBeNull();
  });

  it("refuses a timestamp from the future by more than the tolerance", () => {
    expect(providerPaidAt({ created_at: secs("2026-12-31T14:00:00Z") }, null, NOW)).toBeNull();
  });
});

describe("recording it on the order", () => {
  const paidRow = { id: "po-1", status: "paid", paid_at: "2026-12-31T13:36:05.173935+00:00" };

  it("corrects a paid order whose time is our own later write", async () => {
    const { stub, updates } = client(paidRow);
    expect(await recordProviderPaidAt(stub, { orderId: "po-1", paidAt: "2026-12-31T13:35:58.000Z" })).toBe("corrected");
    expect(updates).toEqual([{ paid_at: "2026-12-31T13:35:58.000Z" }]);
  });

  it("leaves an order already at the provider's time alone, so a replay writes nothing", async () => {
    const { stub, updates } = client({ ...paidRow, paid_at: "2026-12-31T13:35:58+00:00" });
    expect(await recordProviderPaidAt(stub, { orderId: "po-1", paidAt: "2026-12-31T13:35:58.000Z" })).toBe("unchanged");
    expect(updates).toEqual([]);
  });

  it("never moves a paid order's time forward", async () => {
    const { stub, updates } = client({ ...paidRow, paid_at: "2026-12-31T13:30:00+00:00" });
    expect(await recordProviderPaidAt(stub, { orderId: "po-1", paidAt: "2026-12-31T13:35:58.000Z" })).toBe("unchanged");
    expect(updates).toEqual([]);
  });

  it("does not write onto an order that is not paid", async () => {
    const { stub, updates } = client({ ...paidRow, status: "created" });
    expect(await recordProviderPaidAt(stub, { orderId: "po-1", paidAt: "2026-12-31T13:35:58.000Z" })).toBe("skipped");
    expect(updates).toEqual([]);
  });

  it("skips without an order id or a usable time, and never throws on a read or write failure", async () => {
    const { stub } = client(paidRow);
    expect(await recordProviderPaidAt(stub, { orderId: null, paidAt: "2026-12-31T13:35:58.000Z" })).toBe("skipped");
    expect(await recordProviderPaidAt(stub, { orderId: "po-1", paidAt: null })).toBe("skipped");
    expect(await recordProviderPaidAt(stub, { orderId: "po-1", paidAt: "nonsense" })).toBe("skipped");
    const readFail = client(paidRow, { readError: { message: "boom" } });
    expect(await recordProviderPaidAt(readFail.stub, { orderId: "po-1", paidAt: "2026-12-31T13:35:58.000Z" })).toBe("skipped");
    const writeFail = client(paidRow, { writeError: { message: "boom" } });
    expect(await recordProviderPaidAt(writeFail.stub, { orderId: "po-1", paidAt: "2026-12-31T13:35:58.000Z" })).toBe("skipped");
  });
});
