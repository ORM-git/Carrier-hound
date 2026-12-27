// @vitest-environment jsdom
// filter_changed takes its surface from where the control was used, so one control covers every route.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ph = vi.hoisted(() => ({ phCapture: vi.fn() }));
vi.mock("@/lib/analytics/posthog", () => ph);

import { trackFilterChanged } from "../filters";

beforeEach(() => {
  ph.phCapture.mockReset();
  window.history.replaceState(null, "", "/jobs");
});
afterEach(() => window.history.replaceState(null, "", "/"));

describe("trackFilterChanged", () => {
  it("records the surface the control was used on", () => {
    window.history.replaceState(null, "", "/radar?country=IN");
    trackFilterChanged();
    expect(ph.phCapture).toHaveBeenCalledWith("filter_changed", { path: "/radar" });
  });

  it("takes an explicit surface when the caller knows it better than the URL", () => {
    trackFilterChanged("/jobs");
    expect(ph.phCapture).toHaveBeenCalledWith("filter_changed", { path: "/jobs" });
  });

  it("never throws when analytics does", () => {
    ph.phCapture.mockImplementation(() => {
      throw new Error("boom");
    });
    expect(() => trackFilterChanged("/jobs")).not.toThrow();
  });
});
