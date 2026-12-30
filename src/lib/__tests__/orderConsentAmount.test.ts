import { describe, it, expect } from "vitest";
import { ensureOrderConsent, consentCoversAmount } from "../billing/orderConsent";

/**
 * A consent is a statement about a price. It is kept for a reused pending order only when it was given for the
 * amount this checkout charges, and a record that states no amount covers nothing once amounts are recorded.
 */

const order = (metadata: Record<string, any> = {}) => ({ provider_order_id: "sub_pending", metadata });

const admin = () => {
  const writes: any[] = [];
  const chain: any = {
    update: (v: any) => {
      writes.push(v);
      return chain;
    },
    eq: () => chain,
    then: (r: any) => r({ error: null }),
  };
  return { writes, client: { from: () => chain } };
};

const consent = (recurring_paise?: number) => ({
  agreed: true,
  version: "2026-12-30",
  timestamp: "2026-12-30T13:00:00.000Z",
  recorded_at: "2026-12-30T13:00:01.000Z",
  ...(recurring_paise === undefined ? {} : { recurring_paise }),
});

describe("consent is kept only for the amount it was given for", () => {
  it("keeps any stored consent when neither side states an amount (unchanged behaviour)", async () => {
    const a = admin();
    const ok = await ensureOrderConsent(a.client, "u1", order({ consent: consent() }), consent());
    expect(ok).toBe(true);
    expect(a.writes).toHaveLength(0);
  });

  it("keeps a stored consent given for the same recurring amount, and writes nothing", async () => {
    const a = admin();
    const ok = await ensureOrderConsent(a.client, "u1", order({ consent: consent(47900) }), consent(47900));
    expect(ok).toBe(true);
    expect(a.writes).toHaveLength(0);
  });

  it("replaces a consent given for a different amount and keeps the earlier one beside it", async () => {
    const a = admin();
    const stored = consent(79900);
    const ok = await ensureOrderConsent(a.client, "u1", order({ consent: stored, other: "kept" }), consent(47900));
    expect(ok).toBe(true);
    expect(a.writes).toHaveLength(1);
    const meta = a.writes[0].metadata;
    expect(meta.consent.recurring_paise).toBe(47900);
    expect(meta.consent_history).toEqual([stored]);
    expect(meta.other).toBe("kept"); // unrelated metadata survives
  });

  it("does not treat a stored consent with no amount as covering a priced checkout", async () => {
    const a = admin();
    const ok = await ensureOrderConsent(a.client, "u1", order({ consent: consent() }), consent(47900));
    expect(ok).toBe(true);
    expect(a.writes).toHaveLength(1);
    expect(a.writes[0].metadata.consent.recurring_paise).toBe(47900);
  });

  it("writes the consent when the order carries none", async () => {
    const a = admin();
    const ok = await ensureOrderConsent(a.client, "u1", order(), consent(47900));
    expect(ok).toBe(true);
    expect(a.writes).toHaveLength(1);
    expect(a.writes[0].metadata.consent_history).toBeUndefined();
  });

  it("fails closed when the write fails", async () => {
    const chain: any = { update: () => chain, eq: () => chain, then: (r: any) => r({ error: { message: "boom" } }) };
    const ok = await ensureOrderConsent({ from: () => chain }, "u1", order(), consent(47900));
    expect(ok).toBe(false);
  });

  it("consentCoversAmount compares amounts, not presence", () => {
    expect(consentCoversAmount(consent(47900), 47900)).toBe(true);
    expect(consentCoversAmount(consent(47900), 79900)).toBe(false);
    expect(consentCoversAmount(consent(), 47900)).toBe(false);
    expect(consentCoversAmount(consent(47900), null)).toBe(false);
  });
});
