import { beforeEach, describe, expect, it, vi } from "vitest";

const incr = vi.fn(async (_key: string) => 1);
const isEnabled = vi.fn(() => true);

vi.mock("@/lib/cache/redis", () => ({
  getRedis: () => ({ incr, isEnabled }),
}));

import { countDegradedAnswer } from "@/lib/jobs/degradedCounter";

const NOW = Date.parse("2026-12-21T02:30:00Z");

const answer = (degraded?: string) =>
  new Response("{}", { status: 200, headers: degraded ? { "x-cm-degraded": degraded } : {} });

describe("counting degraded feed answers", () => {
  beforeEach(() => {
    incr.mockClear();
    isEnabled.mockReturnValue(true);
  });

  it("counts a degraded answer under its reason and in the day's total", async () => {
    countDegradedAnswer(answer("pool-timeout"), NOW);
    await Promise.resolve();
    const keys = incr.mock.calls.map(([key]) => key);
    expect(keys).toEqual([
      "cm:feed:degraded:2026-12-21:pool-timeout",
      "cm:feed:degraded:2026-12-21:all",
    ]);
  });

  it("counts the deadline fallback too, because it is the answer the header names", async () => {
    countDegradedAnswer(answer("deadline-fallback"), NOW);
    await Promise.resolve();
    expect(incr.mock.calls.map(([key]) => key)).toContain(
      "cm:feed:degraded:2026-12-21:deadline-fallback"
    );
  });

  it("counts nothing on a healthy answer", async () => {
    countDegradedAnswer(answer(), NOW);
    await Promise.resolve();
    expect(incr).not.toHaveBeenCalled();
  });

  it("counts nothing when the cache is not configured, and never throws", async () => {
    isEnabled.mockReturnValue(false);
    expect(() => countDegradedAnswer(answer("pool-timeout"), NOW)).not.toThrow();
    await Promise.resolve();
    expect(incr).not.toHaveBeenCalled();
  });

  it("keeps the reason out of the key's shape: a hostile header value cannot forge a key path", async () => {
    countDegradedAnswer(answer("bad reason:with spaces/and/slashes"), NOW);
    await Promise.resolve();
    const keys = incr.mock.calls.map(([key]) => key);
    expect(keys[0]).toBe("cm:feed:degraded:2026-12-21:badreasonwithspacesandslashes");
  });

  it("does not reject into the caller when the counter itself fails", async () => {
    incr.mockRejectedValueOnce(new Error("redis down"));
    expect(() => countDegradedAnswer(answer("pool-timeout"), NOW)).not.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
});
