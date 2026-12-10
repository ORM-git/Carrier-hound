import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { settleWithin } from "../settleWithin";

describe("settleWithin", () => {
  it("passes a resolved value straight through", async () => {
    await expect(settleWithin(Promise.resolve([1, 2]), 50, [])).resolves.toEqual([1, 2]);
  });

  it("falls back when the promise never settles, so a hang cannot hold the caller", async () => {
    vi.useFakeTimers();
    try {
      const never = new Promise<number[]>(() => {});
      const result = settleWithin(never, 1000, [-1]);
      await vi.advanceTimersByTimeAsync(1000);
      await expect(result).resolves.toEqual([-1]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a rejection visible to the caller instead of hiding it behind the fallback", async () => {
    await expect(settleWithin(Promise.reject(new Error("boom")), 50, [])).rejects.toThrow("boom");
  });

  it("clears its timer once the value arrives", async () => {
    vi.useFakeTimers();
    try {
      await settleWithin(Promise.resolve("ok"), 1000, "late");
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("jobs page second context batch", () => {
  const source = readFileSync("src/app/jobs/page.tsx", "utf8");

  it("never awaits the tracker unbounded", () => {
    expect(source).not.toMatch(/await\s+Promise\.all\(\[\s*getTrackedApplications\(/);
    expect(source).toMatch(/settleWithin\(appsPromise, CONTEXT_READ_TIMEOUT_MS/);
  });

  it("bounds the preference read on the same path", () => {
    expect(source).toMatch(/settleWithin\(getUserPreferences\(u\.id\)/);
  });

  it("applies a late tracker answer so the counts do not stay at a quiet zero", () => {
    expect(source).toMatch(/appsPromise\.then\(\(late\) => applyTrackedApps\(late\)\)/);
  });
});
