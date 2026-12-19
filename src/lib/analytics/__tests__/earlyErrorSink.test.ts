// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

// Two channels, because the point of this file is that only one of them may be used. `facade` is phCapture, which is
// where the consent gate lives; `direct` is the posthog-js client, which is what a sink reaching past the facade would
// use. A test that asserts only the event name cannot tell those two apart - this one can, and fails on the bypass.
const gate = vi.hoisted(() => ({
  consent: false,
  facade: [] as Array<{ event: string; props: any }>,
  direct: vi.fn(),
}));

vi.mock("posthog-js", () => ({
  default: {
    capture: (...a: any[]) => gate.direct(...a),
    init: () => {},
    __loaded: false,
    opt_out_capturing: () => {},
    get_distinct_id: () => undefined,
  },
}));

vi.mock("@/lib/analytics/posthog", () => ({
  // Mirrors the facade's own gate (posthog.ts: `if (!readCookieConsent()) return`). The real reader has its own tests;
  // what this file needs from the facade is the boundary, so that "it went through phCapture" is observable.
  phCapture: (event: string, props?: any) => {
    if (!gate.consent) return;
    gate.facade.push({ event, props });
  },
}));

import { installEarlyErrorSink } from "@/lib/analytics/earlyErrorSink";

beforeEach(() => {
  gate.consent = false;
  gate.facade = [];
  gate.direct.mockReset();
  (window as any).__cmEarlyErrors = undefined;
  (window as any).__cmEarlyErrorSink = undefined;
  (window as any).__cmEarlyErrorStop = undefined;
});

describe("the early error sink", () => {
  it("drains what the head script buffered before the bundle existed", () => {
    gate.consent = true;
    (window as any).__cmEarlyErrors = [
      { error_name: "ScriptLoadError", error_message: "https://x.test/_next/static/chunks/app.js", route: "/", consent: true },
      { error_name: "TypeError", error_message: "boom", route: "/jobs", consent: true },
    ];
    installEarlyErrorSink();
    // Two entries in, two signals out - but the script failure is no longer an exception. It keeps its own event with
    // the chunk URL, so an ad blocker eating a chunk and a deploy that fails to serve one are still distinguishable
    // from each other and neither disappears.
    expect(gate.facade).toHaveLength(2);
    expect(gate.facade[0]).toEqual({
      event: "cm_script_load_failed",
      props: { chunk: "https://x.test/_next/static/chunks/app.js", route: "/", early: true },
    });
    expect(gate.facade[1]).toEqual({
      event: "$exception",
      props: { error_name: "TypeError", error_message: "boom", frame_count: 0, route: "/jobs", early: true },
    });
    // The stamp is bookkeeping, not analytics: it must not ride along into the event.
    expect(Object.keys(gate.facade[1].props)).not.toContain("consent");
    // The buffer is emptied, so a second install cannot send the same entries twice.
    expect((window as any).__cmEarlyErrors).toEqual([]);
  });

  it("never lets a script-load failure reach $exception", () => {
    gate.consent = true;
    installEarlyErrorSink();
    (window as any).__cmEarlyErrorSink({ error_name: "ScriptLoadError", error_message: "https://x.test/_next/static/chunks/other.js", route: "/pricing", consent: true });
    expect(gate.facade.map((c: any) => c.event)).toEqual(["cm_script_load_failed"]);
  });

  it("keeps the chunk URL on the script-load signal, because that is what makes it useful", () => {
    gate.consent = true;
    installEarlyErrorSink();
    (window as any).__cmEarlyErrorSink({ error_name: "ScriptLoadError", error_message: "https://x.test/_next/static/chunks/pricing.js", route: "/pricing", consent: true });
    expect(gate.facade[0].props).toMatchObject({ chunk: "https://x.test/_next/static/chunks/pricing.js", route: "/pricing", early: true });
  });

  it("still sends a real exception unchanged when it arrives beside a script-load failure", () => {
    gate.consent = true;
    installEarlyErrorSink();
    (window as any).__cmEarlyErrorSink({ error_name: "ScriptLoadError", error_message: "https://x.test/a.js", route: "/", consent: true });
    (window as any).__cmEarlyErrorSink({ error_name: "TypeError", error_message: "boom", route: "/jobs", consent: true });
    expect(gate.facade.map((c: any) => c.event)).toEqual(["cm_script_load_failed", "$exception"]);
    expect(gate.facade[1].props).toMatchObject({ error_name: "TypeError", error_message: "boom" });
  });

  it("sends entries that arrive after the sink is installed", () => {
    gate.consent = true;
    installEarlyErrorSink();
    (window as any).__cmEarlyErrorSink({ error_name: "UnhandledRejection", error_message: "nope", route: "/pricing", consent: true });
    expect(gate.facade).toHaveLength(1);
    expect(gate.facade[0].props).toMatchObject({ error_name: "UnhandledRejection", route: "/pricing", early: true });
  });

  it("cuts long messages instead of sending them whole", () => {
    gate.consent = true;
    (window as any).__cmEarlyErrors = [{ error_name: "Error", error_message: "x".repeat(500), route: "/", consent: true }];
    installEarlyErrorSink();
    expect(String(gate.facade[0].props.error_message).length).toBeLessThanOrEqual(201);
  });

  // Owner, 18 Dec: the consent hole. phCapture decides consent at the moment it is CALLED, so a one-shot drain that
  // ran at 1200ms would send the errors captured at 200ms to a visitor who agreed at 900ms. The stamp is the fix, and
  // this is the test that fails without it: consent is present when the drain runs, and the entry is still dropped.
  it("drops an entry captured before consent, even though consent is present when the drain runs", () => {
    gate.consent = true;
    (window as any).__cmEarlyErrors = [{ error_name: "TypeError", error_message: "boom", route: "/", consent: false }];
    installEarlyErrorSink();
    expect(gate.facade).toEqual([]);
    expect(gate.direct).not.toHaveBeenCalled();
  });

  it("drops an entry that carries no stamp at all, because it cannot be shown to be post-consent", () => {
    // Version skew: a `public/early-errors.js` cached from a build before the stamp existed still buffers unstamped
    // entries. Dropping them is the deliberate choice - the alternative sends errors nobody can place either side of
    // the consent line.
    gate.consent = true;
    (window as any).__cmEarlyErrors = [{ error_name: "TypeError", error_message: "boom", route: "/" }];
    installEarlyErrorSink();
    expect(gate.facade).toEqual([]);
  });

  // The named claim, made testable: the sink goes through the facade, which is where the gate lives. A sink that
  // reached past it to the posthog client would capture here without consent, and this fails.
  it("goes through phCapture, so a sink that reached past the facade fails this", () => {
    (window as any).__cmEarlyErrors = [{ error_name: "Error", error_message: "boom", route: "/", consent: true }];
    installEarlyErrorSink();
    // No consent: nothing on either channel, even though the entry itself is stamped post-consent.
    expect(gate.facade).toEqual([]);
    expect(gate.direct).not.toHaveBeenCalled();

    // With consent: the event is on the facade channel and still never on the client channel directly.
    gate.consent = true;
    (window as any).__cmEarlyErrors = [{ error_name: "Error", error_message: "boom", route: "/", consent: true }];
    installEarlyErrorSink();
    expect(gate.facade.map((c) => c.event)).toEqual(["$exception"]);
    expect(gate.direct).not.toHaveBeenCalled();
  });

  it("stops the early path once it has drained, so a post-load error is not recorded twice", () => {
    gate.consent = true;
    (window as any).__cmEarlyErrors = [{ error_name: "TypeError", error_message: "boom", route: "/", consent: true }];
    installEarlyErrorSink();
    expect(gate.facade).toHaveLength(1);
    // The head script checks this flag before sending: the post-load capture owns errors from here.
    expect((window as any).__cmEarlyErrorStop).toBe(true);
  });

  // Keeper, 18 Dec: the case above seeds a non-empty buffer, so the empty-buffer drain was unasserted even though the
  // code sets the stop flag on both paths. A visitor whose page loaded cleanly is the common case: the flag has to be
  // set there too, or the early path keeps listening and every post-load error is recorded twice.
  it("sets the stop flag on an empty-buffer drain too", () => {
    (window as any).__cmEarlyErrors = [];
    installEarlyErrorSink();
    expect((window as any).__cmEarlyErrorStop).toBe(true);
    expect(gate.facade).toEqual([]);
  });
});
