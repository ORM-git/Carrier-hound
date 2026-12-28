/**
 * The `ratelimit` mark reports the limiter call, never the wait (28 Dec 2026).
 *
 * The defect this pins: the mark was `call?.ms || (now - startedAt)`, and `||` treats 0 as "no value" - so a limiter
 * that settled inside the same millisecond, the good case, reported the wait-based number instead. That is the exact
 * number the change exists to remove, reappearing precisely when the limiter is fast.
 */
import { describe, expect, it } from "vitest";

import { limiterMarkMs } from "../limiterMark";

describe("the limiter mark", () => {
  it("reports a zero-millisecond call as zero, not as the wait", () => {
    // 0 is a measurement. Falling back here is the defect: 900 ms of handler work happened before the await.
    expect(limiterMarkMs({ ms: 0 }, Date.now() - 900)).toEqual({ ms: 0, basis: "call" });
  });

  it("reports the call's own duration when it is known", () => {
    expect(limiterMarkMs({ ms: 12 }, Date.now() - 900)).toEqual({ ms: 12, basis: "call" });
  });

  it("reports an unsettled call as a wait, and says so, rather than a fabricated zero", () => {
    // `{ ms: null }` is "not settled yet". Reporting 0 here would be the second lie: a plausible number never measured.
    expect(limiterMarkMs({ ms: null }, 1_000, 1_250)).toEqual({ ms: 250, basis: "wait" });
  });

  it("falls back to the wait only when the call never settled", () => {
    // The limiter was started but no settle was recorded: the wait is the only fact there is, and it is labelled as
    // such by the absence of a call record rather than by the number being small.
    const started = 1_000;
    expect(limiterMarkMs(undefined, started, started + 250)).toEqual({ ms: 250, basis: "wait" });
  });

  it("reports nothing when there is neither a call nor a start", () => {
    expect(limiterMarkMs(undefined, undefined)).toEqual({ ms: 0, basis: "none" });
  });
});
