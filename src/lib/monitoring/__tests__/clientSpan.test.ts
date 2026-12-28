/**
 * The rule: wrapping client work in a span must never change what the work does, and must never make the work wait for
 * an SDK that is loaded lazily.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const state = vi.hoisted(() => ({ sdk: null as any }));
vi.mock("../sentryClient", () => ({ peekSentryClient: () => state.sdk }));

import { withClientSpan } from "../clientSpan";

beforeEach(() => {
  state.sdk = null;
});

describe("withClientSpan", () => {
  it("runs the work untouched when the SDK has not loaded yet", () => {
    const fn = vi.fn(() => "value");
    expect(withClientSpan("profile.loadProfileData", "ui.load", fn)).toBe("value");
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("opens a named span and passes the work's result through", async () => {
    const startSpan = vi.fn((ctx: any, cb: any) => cb());
    state.sdk = { startSpan };
    const result = await withClientSpan("profile.loadProfileData", "ui.load", async () => "rows");
    expect(result).toBe("rows");
    expect(startSpan).toHaveBeenCalledWith({ name: "profile.loadProfileData", op: "ui.load" }, expect.any(Function));
  });

  it("still runs the work when the SDK throws before reaching it", () => {
    const fn = vi.fn(() => "value");
    state.sdk = {
      startSpan: () => {
        throw new Error("sdk exploded");
      },
    };
    expect(withClientSpan("profile.loadProfileData", "ui.load", fn)).toBe("value");
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("does not re-run the work when the work itself throws", () => {
    const fn = vi.fn(() => {
      throw new Error("work failed");
    });
    state.sdk = { startSpan: (_ctx: any, cb: any) => cb() };
    expect(() => withClientSpan("profile.loadProfileData", "ui.load", fn)).toThrow("work failed");
    expect(fn).toHaveBeenCalledTimes(1);
  });
});
