// @vitest-environment jsdom
// The guard's wiring, which is the half no pure cell covers (29 Dec 2026, lifecycle audit on #4178).
//
// The failure this pins is not "does it reload" - staleBuild.test.ts owns that - but "does it leave anything behind".
// The guard used to register its four listeners itself and return a cleanup from a nested function: the audit read
// that as listeners that are never removed, and it was right about the runtime too, because a second init stacked
// another four on `window` that never came off. On a long-lived tab that is a slow leak and on a remount it is
// duplicate work every time.
//
// What has to be true: the cleanup removes the SAME function references it added (removing with a fresh arrow removes
// nothing and would pass a shallow reading of this file), it removes all four, and it is safe to run twice.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import React from "react";
import { StaleBuildWatcher } from "@/components/build/StaleBuildWatcher";

/** The four events the guard wires. Filtered by name so React's own delegated listeners cannot muddy the count. */
const GUARD_EVENTS = ["visibilitychange", "focus", "error", "unhandledrejection"];

type Entry = { where: "document" | "window"; event: string; fn: unknown };

let added: Entry[] = [];
let removed: Entry[] = [];

function watch(target: any, where: "document" | "window") {
  const realAdd = target.addEventListener.bind(target);
  const realRemove = target.removeEventListener.bind(target);
  // Typed as the DOM's own signatures so the spy compiles; the guard only ever passes (event, handler).
  vi.spyOn(target, "addEventListener").mockImplementation(((event: string, fn: any, opts?: any) => {
    if (GUARD_EVENTS.includes(event)) added.push({ where, event, fn });
    return realAdd(event, fn, opts);
  }) as typeof target.addEventListener);
  vi.spyOn(target, "removeEventListener").mockImplementation(((event: string, fn: any, opts?: any) => {
    if (GUARD_EVENTS.includes(event)) removed.push({ where, event, fn });
    return realRemove(event, fn, opts);
  }) as typeof target.removeEventListener);
}

beforeEach(() => {
  added = [];
  removed = [];
  // The guard is a production-only behaviour, the same rule the service worker registrar follows.
  vi.stubEnv("NODE_ENV", "production");
  watch(document, "document");
  watch(window, "window");
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("the stale-build guard's listeners", () => {
  it("adds all four and removes the same references on unmount", () => {
    const view = render(<StaleBuildWatcher />);
    expect(added.map((e) => e.event).sort()).toEqual([...GUARD_EVENTS].sort());

    view.unmount();

    expect(removed.map((e) => e.event).sort()).toEqual([...GUARD_EVENTS].sort());
    // Identity, not just a count: a remove with a fresh arrow removes nothing and would satisfy the line above.
    for (const a of added) {
      expect(removed.some((r) => r.where === a.where && r.event === a.event && r.fn === a.fn), `not removed: ${a.where}:${a.event}`).toBe(true);
    }
  });

  it("leaves nothing behind across two mounts, which is the leak the audit found", () => {
    const first = render(<StaleBuildWatcher />);
    first.unmount();
    const second = render(<StaleBuildWatcher />);
    second.unmount();

    expect(added).toHaveLength(GUARD_EVENTS.length * 2);
    expect(removed).toHaveLength(added.length);
    // Every listener the two mounts added has been taken off again: the net live count is zero.
    const live = added.filter((a) => !removed.some((r) => r.where === a.where && r.event === a.event && r.fn === a.fn));
    expect(live, `listeners left on the tab: ${live.map((l) => `${l.where}:${l.event}`).join(", ")}`).toEqual([]);
  });

  it("clears the first-look timer, so an unmounted guard cannot fire a check later", () => {
    const clear = vi.spyOn(window, "clearTimeout");
    const view = render(<StaleBuildWatcher />);
    view.unmount();
    expect(clear).toHaveBeenCalled();
  });
});
