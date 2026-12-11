import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_RESPONSE_DEADLINE_MS,
  MIN_RESPONSE_DEADLINE_MS,
  resolveResponseDeadlineMs,
  withResponseDeadline,
} from "@/lib/api/responseDeadline";

// The feed-path hang (10-11 Dec): an await above the route's own query budget never settled, so the request
// had no response at all. The bound is one deadline around the whole handler, and it has to be a real bound:
// it answers inside the budget, it never leaves a rejection dangling, and it clears its timer.

const hang = () => new Promise<never>(() => {});

describe("resolveResponseDeadlineMs", () => {
  it("defaults when unset, empty or unparsable, so a bad env value cannot remove the bound", () => {
    expect(resolveResponseDeadlineMs(undefined)).toBe(DEFAULT_RESPONSE_DEADLINE_MS);
    expect(resolveResponseDeadlineMs("")).toBe(DEFAULT_RESPONSE_DEADLINE_MS);
    expect(resolveResponseDeadlineMs("not-a-number")).toBe(DEFAULT_RESPONSE_DEADLINE_MS);
    expect(resolveResponseDeadlineMs("0")).toBe(DEFAULT_RESPONSE_DEADLINE_MS);
    expect(resolveResponseDeadlineMs("-5")).toBe(DEFAULT_RESPONSE_DEADLINE_MS);
  });

  it("honours a positive override and clamps it to the floor", () => {
    expect(resolveResponseDeadlineMs("9000")).toBe(9000);
    expect(resolveResponseDeadlineMs("1")).toBe(MIN_RESPONSE_DEADLINE_MS);
  });
});

describe("withResponseDeadline", () => {
  it("returns the work's value untouched when it settles inside the budget", async () => {
    const onExpire = vi.fn(() => "expired");
    const value = await withResponseDeadline(async () => "answer", 500, onExpire);
    expect(value).toBe("answer");
    expect(onExpire).not.toHaveBeenCalled();
  });

  it("answers through onExpire inside the budget when the work never settles", async () => {
    const started = Date.now();
    const value = await withResponseDeadline(hang, 120, () => "expired");
    const elapsed = Date.now() - started;
    expect(value).toBe("expired");
    expect(elapsed).toBeGreaterThanOrEqual(100);
    expect(elapsed).toBeLessThan(2000);
  });

  it("passes the elapsed wall time to onExpire", async () => {
    let seen = -1;
    await withResponseDeadline(hang, 100, (elapsedMs) => {
      seen = elapsedMs;
      return "expired";
    });
    expect(seen).toBeGreaterThanOrEqual(90);
  });

  it("leaves no unhandled rejection when the losing branch rejects after the answer", async () => {
    const seen: unknown[] = [];
    const onUnhandled = (err: unknown) => seen.push(err);
    process.on("unhandledRejection", onUnhandled);
    try {
      const work = () =>
        new Promise<string>((_resolve, reject) => {
          setTimeout(() => reject(new Error("late failure after the deadline")), 60);
        });
      await expect(withResponseDeadline(work, 20, () => "expired")).resolves.toBe("expired");
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(seen).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("still rejects when the work itself rejects inside the budget, so a real error is not hidden", async () => {
    await expect(withResponseDeadline(async () => { throw new Error("boom"); }, 500, () => "expired")).rejects.toThrow("boom");
  });

  it("does not keep the process alive: the budget timer is cleared on the settled path", async () => {
    const clearSpy = vi.spyOn(globalThis, "clearTimeout");
    try {
      await withResponseDeadline(async () => "answer", 60000, () => "expired");
      expect(clearSpy).toHaveBeenCalled();
    } finally {
      clearSpy.mockRestore();
    }
  });
});
