import { describe, expect, it } from "vitest";
import { bootstrapNoticeDue } from "../bootstrapNotice";
import { FEED_BOOTSTRAP_GATE_MS } from "../feedBootstrapGate";

/**
 * Owner, 14 Dec: the notice must measure the request, not the reader's patience. Measured live: page 1 took 5.9-6.4s
 * and the retry prompt was on screen for the last three seconds of that, over skeletons with nothing to tap.
 */
describe("the slow-list notice measures the request, not the mount", () => {
  const gate = FEED_BOOTSTRAP_GATE_MS;
  const started = 1_000_000;

  it("says nothing before a request has started, however long the page has been open", () => {
    // The old rule: three seconds after mount with no rows. That is the bug, stated as an assertion.
    expect(bootstrapNoticeDue(started + 60_000, null, gate)).toBe(false);
  });

  it("waits the gate from the request's own start, not from the mount", () => {
    // Mount at `started`, request actually leaves 3s later (the gate), so at mount+3s the request is 0ms old.
    expect(bootstrapNoticeDue(started + gate, started + gate, gate)).toBe(false);
    expect(bootstrapNoticeDue(started + gate + gate - 1, started + gate, gate)).toBe(false);
    expect(bootstrapNoticeDue(started + gate + gate, started + gate, gate)).toBe(true);
  });

  it("gives a re-attempt its own window", () => {
    const retry = started + 20_000;
    expect(bootstrapNoticeDue(retry + 100, retry, gate)).toBe(false);
    expect(bootstrapNoticeDue(retry + gate, retry, gate)).toBe(true);
  });
});
