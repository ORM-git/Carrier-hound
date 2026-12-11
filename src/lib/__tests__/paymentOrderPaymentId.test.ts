/**
 * Records the Razorpay payment on the order it settled, next to the flip to paid, so the id is never a second pass.
 * These tests pin the three properties that matter: only a paid row is written, an existing id is never replaced, and
 * a bookkeeping problem never throws back into the webhook.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { recordProviderPayment } from "../billing/paymentOrderPaymentId";

interface FakeOptions {
  updateResult?: { data?: any[] | null; error?: any };
  row?: any;
}

function fakeClient(opts: FakeOptions = {}) {
  const calls: any[] = [];
  const client: any = {
    from(table: string) {
      const chain: any = { _op: null, filters: [] as any[] };
      chain.update = (payload: any) => {
        chain._op = "update";
        chain.payload = payload;
        calls.push({ table, op: "update", payload });
        return chain;
      };
      chain.select = () => {
        if (!chain._op) {
          chain._op = "select";
          calls.push({ table, op: "select" });
        }
        return chain;
      };
      chain.eq = (k: string, v: any) => {
        chain.filters.push(["eq", k, v]);
        return chain;
      };
      chain.is = (k: string, v: any) => {
        chain.filters.push(["is", k, v]);
        return chain;
      };
      chain.maybeSingle = async () => ({ data: opts.row ?? null, error: null });
      chain.then = (res: any, rej: any) =>
        Promise.resolve(
          chain._op === "update" ? opts.updateResult ?? { data: [{ id: "po_1" }], error: null } : { data: null, error: null }
        ).then(res, rej);
      return chain;
    },
  };
  return { client, calls };
}

describe("recordProviderPayment", () => {
  it("writes the payment id, method and captured amount onto a paid row that has none", async () => {
    const { client, calls } = fakeClient();
    const outcome = await recordProviderPayment(client, {
      providerOrderId: "order_ABC",
      paymentId: "pay_XYZ",
      method: "upi",
      amountPaise: 47900,
    });
    expect(outcome).toBe("recorded");
    expect(calls[0]).toMatchObject({
      table: "payment_orders",
      op: "update",
      payload: { provider_payment_id: "pay_XYZ", provider_payment_method: "upi", provider_amount_paise: 47900 },
    });
  });

  it("only ever targets a paid row with no payment id recorded", async () => {
    const { client } = fakeClient();
    let filters: any[] = [];
    const spy = {
      from: () => {
        const chain: any = { update: () => chain, select: () => chain, then: (r: any) => Promise.resolve({ data: [{ id: "po_1" }], error: null }).then(r) };
        chain.eq = (k: string, v: any) => {
          filters.push(["eq", k, v]);
          return chain;
        };
        chain.is = (k: string, v: any) => {
          filters.push(["is", k, v]);
          return chain;
        };
        return chain;
      },
    };
    await recordProviderPayment(spy as any, { providerOrderId: "order_ABC", paymentId: "pay_XYZ" });
    expect(filters).toContainEqual(["eq", "provider_order_id", "order_ABC"]);
    expect(filters).toContainEqual(["eq", "status", "paid"]);
    expect(filters).toContainEqual(["is", "provider_payment_id", null]);
  });

  it("does not overwrite a different payment id already on the row", async () => {
    const { client } = fakeClient({
      updateResult: { data: [], error: null },
      row: { id: "po_1", status: "paid", provider_payment_id: "pay_OTHER" },
    });
    expect(await recordProviderPayment(client, { providerOrderId: "order_ABC", paymentId: "pay_XYZ" })).toBe("conflict");
  });

  it("treats the same payment id already recorded as done, not as a conflict", async () => {
    const { client } = fakeClient({
      updateResult: { data: [], error: null },
      row: { id: "po_1", status: "paid", provider_payment_id: "pay_XYZ" },
    });
    expect(await recordProviderPayment(client, { providerOrderId: "order_ABC", paymentId: "pay_XYZ" })).toBe("already_recorded");
  });

  it("never writes onto a row that is not paid yet", async () => {
    const { client } = fakeClient({
      updateResult: { data: [], error: null },
      row: { id: "po_1", status: "created", provider_payment_id: null },
    });
    expect(await recordProviderPayment(client, { providerOrderId: "order_ABC", paymentId: "pay_XYZ" })).toBe("not_paid");
  });

  it("reports a unique-index collision instead of failing the webhook", async () => {
    const { client } = fakeClient({ updateResult: { data: null, error: { code: "23505", message: "duplicate key" } } });
    expect(await recordProviderPayment(client, { providerOrderId: "order_ABC", paymentId: "pay_XYZ" })).toBe("conflict");
  });

  it("swallows other database errors as skipped, so a captured payment is never retried into a storm", async () => {
    const { client } = fakeClient({ updateResult: { data: null, error: { code: "42501", message: "denied" } } });
    expect(await recordProviderPayment(client, { providerOrderId: "order_ABC", paymentId: "pay_XYZ" })).toBe("skipped");
  });

  it("never throws when the client itself throws, which is what took the webhook down once", async () => {
    const throwing = {
      from() {
        throw new Error("client exploded");
      },
    };
    await expect(
      recordProviderPayment(throwing as any, { providerOrderId: "order_ABC", paymentId: "pay_XYZ" })
    ).resolves.toBe("skipped");
  });

  it("never throws when the query promise rejects instead of returning an error", async () => {
    const rejecting = {
      from() {
        const chain: any = {
          update: () => chain,
          select: () => chain,
          eq: () => chain,
          is: () => chain,
          then: (_resolve: any, reject: any) => Promise.reject(new Error("connection dropped")).then(_resolve, reject),
        };
        return chain;
      },
    };
    await expect(
      recordProviderPayment(rejecting as any, { providerOrderId: "order_ABC", paymentId: "pay_XYZ" })
    ).resolves.toBe("skipped");
  });

  it("does nothing at all without a payment id or an order id", async () => {
    const { client, calls } = fakeClient();
    expect(await recordProviderPayment(client, { providerOrderId: "order_ABC" })).toBe("skipped");
    expect(await recordProviderPayment(client, { paymentId: "pay_XYZ" })).toBe("skipped");
    expect(calls).toHaveLength(0);
  });
});

describe("webhook wiring", () => {
  const src = (p: string) => readFileSync(p, "utf8");

  it("both webhook implementations record the payment from the captured payment entity", () => {
    for (const file of [
      "netlify/functions/billing-razorpay-webhook.ts",
      "src/app/api/billing/razorpay/webhook/route.ts",
    ]) {
      const text = src(file);
      expect(text).toContain("await recordProviderPayment(supabaseAdmin, {");
      expect(text).toContain("paymentId: paymentEntity?.id,");
      expect(text).toContain("const paymentEntity = payload.payload?.payment?.entity;");
    }
  });
});
