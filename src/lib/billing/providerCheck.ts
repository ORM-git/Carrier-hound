/**
 * Daily payment check: Razorpay's captured payments against what our database recorded (owner, 31 Dec 2026).
 *
 * A webhook that never lands leaves no trace on our side, so our own rows cannot show it: the reader paid and has
 * nothing, or an order reads as paid with no money behind it. This compares the two lists and returns findings. It is
 * pure and it only reports. A person repairs.
 */

export interface ProviderPayment {
  id: string;
  status: string;
  amount: number;
  order_id: string | null;
  invoice_id: string | null;
  created_at: number;
}

export interface RecordedOrder {
  provider_order_id: string | null;
  provider_payment_id: string | null;
  /** `metadata.payment_id`, where the auto-renew function and older rows keep it. */
  payment_id: string | null;
  status: string;
  amount_paise: number;
  paid_at: string | null;
}

/** Every payment id an auto-renew plan row has granted access for. Renewals have no order row, only this. */
export interface RecordedPlan {
  processed: string[] | null;
  initial: string | null;
  last: string | null;
}

export type CheckFinding = {
  kind: "PAID_NOT_RECORDED" | "PAID_BUT_ORDER_OPEN" | "AMOUNT_DIFFERS" | "RECORDED_NOT_PAID";
  ref: string;
  detail: string;
};

// A refunded payment was captured first, so the order it paid is not an order without money.
const TOOK_MONEY = new Set(["captured", "refunded"]);
/** A payment this young can still be on its way to us. */
const IN_FLIGHT_MS = 60 * 60 * 1000;

export function checkAgainstProvider(input: {
  payments: ProviderPayment[];
  orders: RecordedOrder[];
  plans: RecordedPlan[];
  /** Start of the period the provider was asked about. */
  fromMs: number;
  nowMs: number;
}): CheckFinding[] {
  const { payments, orders, plans, fromMs, nowMs } = input;
  const findings: CheckFinding[] = [];
  const taken = payments.filter((p) => TOOK_MONEY.has(p.status));
  const granted = new Set<string>();
  for (const o of orders) if (o.status === "paid") for (const id of [o.provider_payment_id, o.payment_id, o.provider_order_id]) if (id) granted.add(id);
  for (const p of plans) for (const id of [...(p.processed ?? []), p.initial, p.last]) if (id) granted.add(id);
  const byOrderId = new Map(orders.filter((o) => o.provider_order_id).map((o) => [o.provider_order_id!, o]));

  for (const p of taken) {
    const order = p.order_id ? byOrderId.get(p.order_id) : undefined;
    if (order && order.amount_paise !== p.amount) {
      findings.push({ kind: "AMOUNT_DIFFERS", ref: p.id, detail: `Razorpay took ${p.amount} paise, order ${p.order_id} says ${order.amount_paise}` });
    }
    // Money that went back needs no repair.
    if (p.status === "refunded" || granted.has(p.id) || order?.status === "paid" || nowMs - p.created_at * 1000 < IN_FLIGHT_MS) continue;
    findings.push(
      order
        ? { kind: "PAID_BUT_ORDER_OPEN", ref: p.id, detail: `Razorpay took ${p.amount} paise, order ${p.order_id} is '${order.status}'` }
        : { kind: "PAID_NOT_RECORDED", ref: p.id, detail: `Razorpay took ${p.amount} paise${p.invoice_id ? " on an auto-renew plan" : ""}, and we have no record of it` }
    );
  }

  const takenIds = new Set(taken.flatMap((p) => (p.order_id ? [p.id, p.order_id] : [p.id])));
  for (const o of orders) {
    // A free code writes a paid order of 0. A payment made before the period is not in the provider's list, so an order
    // paid in the first day of the period is not judged.
    const paidAt = Date.parse(o.paid_at ?? "");
    if (o.status !== "paid" || !(o.amount_paise > 0) || !(paidAt >= fromMs + 24 * 60 * 60 * 1000)) continue;
    if ([o.provider_payment_id, o.payment_id, o.provider_order_id].some((id) => id && takenIds.has(id))) continue;
    findings.push({ kind: "RECORDED_NOT_PAID", ref: o.provider_order_id ?? "no order id", detail: `our order is paid at ${o.amount_paise} paise, and Razorpay shows no payment for it` });
  }
  return findings;
}
