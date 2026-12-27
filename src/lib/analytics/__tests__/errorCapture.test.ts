import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const capture = vi.hoisted(() => vi.fn());
const consent = vi.hoisted(() => ({ granted: true }));

vi.mock("@/lib/analytics/posthog", () => ({ phCapture: (...a: any[]) => capture(...a) }));

import { MAX_MESSAGE_CHARS, MAX_SIGNATURES, frameCountOf, reportClientError, resetErrorCapture } from "@/lib/analytics/errorCapture";

const err = (name: string, message: string, frames = 3) => ({
  name,
  message,
  stack: ["Error: x", ...Array.from({ length: frames }, (_, i) => `    at fn${i} (file.js:${i}:1)`)].join("\n"),
});

beforeEach(() => {
  capture.mockReset();
  resetErrorCapture();
  consent.granted = true;
});
afterEach(() => resetErrorCapture());

describe("client errors reach PostHog once per signature", () => {
  it("sends the name, the message, a frame count and the route - and no stack", () => {
    reportClientError(err("TypeError", "x is not a function"), "/");
    expect(capture).toHaveBeenCalledTimes(1);
    const [event, props] = capture.mock.calls[0];
    expect(event).toBe("$exception");
    expect(props).toEqual({
      // The field PostHog requires; without it the whole event is rejected at ingestion.
      $exception_list: [
        { type: "TypeError", value: "x is not a function", mechanism: { handled: true, synthetic: false } },
      ],
      error_name: "TypeError",
      error_message: "x is not a function",
      frame_count: 3,
      route: "/",
    });
    expect(JSON.stringify(props)).not.toContain("at fn0");
  });

  it("the dedupe key is route + name + message: the same error twice is one event", () => {
    reportClientError(err("TypeError", "boom"), "/jobs");
    reportClientError(err("TypeError", "boom"), "/jobs");
    expect(capture).toHaveBeenCalledTimes(1);
    // Same message on a different route is a different fact.
    reportClientError(err("TypeError", "boom"), "/pricing");
    expect(capture).toHaveBeenCalledTimes(2);
    // A different message on the same route is too.
    reportClientError(err("TypeError", "bang"), "/jobs");
    expect(capture).toHaveBeenCalledTimes(3);
  });

  it("counts frames without sending them", () => {
    expect(frameCountOf("Error: x\n    at a (1:1)\n    at b (2:2)")).toBe(2);
    expect(frameCountOf(undefined)).toBe(0);
    expect(frameCountOf("Error: x")).toBe(0);
  });

  it("cuts a long message instead of sending the body", () => {
    reportClientError(err("Error", "x".repeat(1000)), "/");
    const props = capture.mock.calls[0][1];
    expect(String(props.error_message).length).toBeLessThanOrEqual(MAX_MESSAGE_CHARS + 1);
  });

  it("stops at the signature ceiling, so a render loop cannot flood the project", () => {
    for (let i = 0; i < MAX_SIGNATURES + 10; i += 1) reportClientError(err("Error", `failure ${i}`), "/");
    expect(capture).toHaveBeenCalledTimes(MAX_SIGNATURES);
  });
});

describe("a visitor who has not consented", () => {
  it("goes through phCapture, which is where the consent gate lives - the module never captures directly", () => {
    // Nothing here decides about consent: every error is handed to phCapture, the facade whose first line returns
    // before capturing when there is no consent record (asserted in the posthog facade's own suite). That is what makes
    // "a visitor who has not consented sends nothing at all, not a reduced event" true by construction rather than by a
    // second gate that could drift from the first.
    reportClientError(err("Error", "boom"), "/");
    expect(capture).toHaveBeenCalledTimes(1);
    expect(capture.mock.calls[0][0]).toBe("$exception");
  });
});
