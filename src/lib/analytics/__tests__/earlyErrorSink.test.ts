// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const capture = vi.hoisted(() => vi.fn());
vi.mock("@/lib/analytics/posthog", () => ({ phCapture: (...a: any[]) => capture(...a) }));

import { installEarlyErrorSink } from "@/lib/analytics/earlyErrorSink";

beforeEach(() => {
  capture.mockReset();
  (window as any).__cmEarlyErrors = undefined;
  (window as any).__cmEarlyErrorSink = undefined;
  (window as any).__cmEarlyErrorStop = undefined;
});

describe("the early error sink", () => {
  it("drains what the inline script buffered before the bundle existed", () => {
    (window as any).__cmEarlyErrors = [
      { error_name: "ScriptLoadError", error_message: "https://x.test/_next/static/chunks/app.js", route: "/" },
      { error_name: "TypeError", error_message: "boom", route: "/jobs" },
    ];
    installEarlyErrorSink();
    expect(capture).toHaveBeenCalledTimes(2);
    expect(capture.mock.calls[0]).toEqual([
      "$exception",
      { error_name: "ScriptLoadError", error_message: "https://x.test/_next/static/chunks/app.js", frame_count: 0, route: "/", early: true },
    ]);
    // The buffer is emptied, so a second install cannot send the same entries twice.
    expect((window as any).__cmEarlyErrors).toEqual([]);
  });

  it("sends entries that arrive after the sink is installed", () => {
    installEarlyErrorSink();
    (window as any).__cmEarlyErrorSink({ error_name: "UnhandledRejection", error_message: "nope", route: "/pricing" });
    expect(capture).toHaveBeenCalledTimes(1);
    expect(capture.mock.calls[0][1]).toMatchObject({ error_name: "UnhandledRejection", route: "/pricing", early: true });
  });

  it("cuts long messages instead of sending them whole", () => {
    (window as any).__cmEarlyErrors = [{ error_name: "Error", error_message: "x".repeat(500), route: "/" }];
    installEarlyErrorSink();
    expect(String(capture.mock.calls[0][1].error_message).length).toBeLessThanOrEqual(201);
  });

  it("goes through phCapture, which is where the consent gate lives", () => {
    (window as any).__cmEarlyErrors = [{ error_name: "Error", error_message: "boom", route: "/" }];
    installEarlyErrorSink();
    expect(capture.mock.calls[0][0]).toBe("$exception");
  });

  it("stops the early path once it has drained, so a post-load error is not recorded twice", () => {
    (window as any).__cmEarlyErrors = [{ error_name: "TypeError", error_message: "boom", route: "/" }];
    installEarlyErrorSink();
    expect(capture).toHaveBeenCalledTimes(1);
    // The head script checks this flag before sending: the post-load capture owns errors from here.
    expect((window as any).__cmEarlyErrorStop).toBe(true);
  });
});
