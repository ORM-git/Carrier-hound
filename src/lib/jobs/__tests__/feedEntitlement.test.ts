import { describe, expect, it, vi } from "vitest";
import { resolveFeedEntitlement } from "@/lib/jobs/feedEntitlement";

const pro = { isPro: true, status: "active", planName: "Pro", inGracePeriod: false };
const free = { isPro: false, status: "none", planName: "Free Tier", inGracePeriod: false };

describe("the feed and the pro route cannot disagree about one user (owner, 12 Dec)", () => {
  it("uses the first answer when it lands inside the budget", async () => {
    const read = vi.fn(async () => pro);
    await expect(resolveFeedEntitlement(read, { budgetMs: 50 })).resolves.toEqual(pro);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("a slow first read is retried instead of being reported as Free", async () => {
    let call = 0;
    const read = vi.fn(async () => {
      call += 1;
      if (call === 1) await new Promise((r) => setTimeout(r, 60));
      return pro;
    });
    const out = await resolveFeedEntitlement(read, { budgetMs: 20 });
    expect(out).toEqual(pro);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("a first read that rejects is retried, not treated as Free", async () => {
    let call = 0;
    const read = vi.fn(async () => {
      call += 1;
      if (call === 1) throw new Error("boom");
      return pro;
    });
    await expect(resolveFeedEntitlement(read, { budgetMs: 50 })).resolves.toEqual(pro);
  });

  it("both attempts failing is unknown, and never a Free verdict", async () => {
    const read = vi.fn(async () => { throw new Error("offline"); });
    await expect(resolveFeedEntitlement(read, { budgetMs: 10 })).resolves.toBeNull();
  });

  it("a genuine Free answer is passed through unchanged", async () => {
    const read = vi.fn(async () => free);
    await expect(resolveFeedEntitlement(read, { budgetMs: 50 })).resolves.toEqual(free);
  });
});
