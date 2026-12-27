// @vitest-environment node
//
// The gate fails open in two different situations that used to look identical: a read that failed, and a
// deploy with no service-role client. The first is a database blip and must never block a paying reader.
// The second is a deploy fault: the gate is not running at all, and nobody would see it from outside.
// Owner, 21 Dec 2026, via main: "a deploy that cannot gate should be loud, not quiet."
//
// These cells pin the distinction and, more importantly, that the new state is still not the one that may
// send a reader to pricing.
import { beforeEach, describe, expect, it, vi } from "vitest";

const read = vi.hoisted(() => ({ impl: async (..._args: unknown[]): Promise<any> => null, calls: 0 }));

vi.mock("@/lib/billing/serverEntitlement", () => ({
  getServerEntitlementOrNull: async (...args: unknown[]) => {
    read.calls += 1;
    return read.impl(...args);
  },
}));

import { evaluatePaidGate } from "@/lib/auth/paidOnboardingGate";

const READER = "11111111-1111-4111-8111-111111111111";

beforeEach(() => {
  read.calls = 0;
  read.impl = async () => null;
});

describe("the paid gate tells a deploy fault apart from a reader state", () => {
  it("answers 'unconfigured', never 'unpaid', when the deploy has no service-role client", async () => {
    const state = await evaluatePaidGate(null, READER);

    expect(state).toBe("unconfigured");
    // The whole point: "unpaid" is the only state a caller may act on, and a deploy that cannot read must not
    // produce it. If this ever becomes "unpaid", every unpaid reader is sent to pricing on a broken deploy.
    expect(state).not.toBe("unpaid");
    expect(read.calls).toBe(0);
  });

  it("still answers 'unknown' when the client is there but the read failed", async () => {
    read.impl = async () => {
      throw new Error("database blip");
    };
    expect(await evaluatePaidGate({}, READER)).toBe("unknown");
  });

  it("still answers 'unknown' when the read found nothing to say", async () => {
    read.impl = async () => null;
    expect(await evaluatePaidGate({}, READER)).toBe("unknown");
  });

  it("answers 'unknown' when there is no reader, which is not a deploy fault", async () => {
    expect(await evaluatePaidGate({}, null)).toBe("unknown");
    expect(read.calls).toBe(0);
  });

  it("passes the two real answers through unchanged", async () => {
    read.impl = async () => ({ isPro: true });
    expect(await evaluatePaidGate({}, READER)).toBe("paid");
    read.impl = async () => ({ isPro: false });
    expect(await evaluatePaidGate({}, READER)).toBe("unpaid");
  });
});
