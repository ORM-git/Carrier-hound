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

  it("bounds a stalled retry and keeps the plan unknown", async () => {
    vi.useFakeTimers();
    try {
      const read = vi.fn(() => new Promise<never>(() => {}));
      const result = resolveFeedEntitlement(read, { budgetMs: 50 });
      await vi.advanceTimersByTimeAsync(100);
      expect(read).toHaveBeenCalledTimes(2);
      expect(vi.getTimerCount()).toBe(0);
      await expect(result).resolves.toBeNull();
    } finally {
      vi.useRealTimers();
    }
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

  it("a read that throws SYNCHRONOUSLY is unknown too, not a rejection the caller has to catch", async () => {
    // 16 Dec: a mocked module missing the read left the route serving a Free-shaped page with the reader's company
    // filters dropped, because a synchronous throw escaped this function instead of answering null. A throw is a read
    // that failed, and a failed read is unknown.
    const read = vi.fn(() => { throw new Error("not a function"); }) as any;
    await expect(resolveFeedEntitlement(read, { budgetMs: 10 })).resolves.toBeNull();
  });

  it("a genuine Free answer is passed through unchanged", async () => {
    const read = vi.fn(async () => free);
    await expect(resolveFeedEntitlement(read, { budgetMs: 50 })).resolves.toEqual(free);
  });
});
