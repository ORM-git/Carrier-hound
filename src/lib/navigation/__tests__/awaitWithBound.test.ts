import { describe, expect, it, vi, afterEach } from "vitest";
import { awaitWithBound, TERMINAL_BOUND_MS } from "../hardNavigate";

/**
 * Every terminal exit in the product - sign-in, the Terms gate, sign-out, account deletion, onboarding finish - waits
 * for one network answer before it can leave. This is the bound they all share, so it is tested once.
 */
afterEach(() => vi.useRealTimers());

describe("awaitWithBound", () => {
  it("passes the answer through when it arrives", async () => {
    await expect(awaitWithBound(Promise.resolve("ok"), 50, "Read")).resolves.toBe("ok");
  });

  it("rejects with a message that names what did not answer, once the bound passes", async () => {
    vi.useFakeTimers();
    const never = new Promise<string>(() => {});
    const p = awaitWithBound(never, 1000, "Account deletion");
    const assertion = expect(p).rejects.toThrow("Account deletion did not answer within 1000ms");
    await vi.advanceTimersByTimeAsync(1000);
    await assertion;
  });

  it("a failure of the work itself is passed through, not turned into a timeout", async () => {
    await expect(awaitWithBound(Promise.reject(new Error("boom")), 5000, "Read")).rejects.toThrow("boom");
  });

  it("is the same eight seconds everywhere", () => {
    expect(TERMINAL_BOUND_MS).toBe(8000);
  });
});
