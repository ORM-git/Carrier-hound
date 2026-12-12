// @vitest-environment jsdom
import React from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import RadarGlobeBoot, {
  RADAR_BOOT_FAILED_MS,
  RADAR_BOOT_SLOW_MS,
} from "../RadarGlobeBoot";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("RadarGlobeBoot", () => {
  it("keeps the initialising label for the first seconds", () => {
    render(<RadarGlobeBoot />);
    expect(screen.getByText(/INITIALIZING 3D GLOBE RADAR/)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says how long it has been once the wait stops being normal", () => {
    render(<RadarGlobeBoot />);
    act(() => {
      vi.advanceTimersByTime(RADAR_BOOT_SLOW_MS + 1000);
    });
    expect(screen.getByText(/Still starting the 3D globe/)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("stops pretending after the deadline and offers a way out", () => {
    render(<RadarGlobeBoot />);
    act(() => {
      vi.advanceTimersByTime(RADAR_BOOT_FAILED_MS + 1000);
    });
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toMatch(/did not start/i);
    expect(screen.getByRole("button", { name: /Reload the radar/ })).toBeTruthy();
    // The open-ended label must be gone, not sitting under the error.
    expect(screen.queryByText(/INITIALIZING 3D GLOBE RADAR/)).toBeNull();
    expect(screen.queryByText(/Still starting the 3D globe/)).toBeNull();
  });
});

describe("/radar page wiring", () => {
  it("delegates the globe's loading fallback to the bounded boot screen", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const src = fs.readFileSync(
      path.join(process.cwd(), "src/app/radar/page.tsx"),
      "utf8"
    );
    expect(src).toMatch(/loading: \(\) => <RadarGlobeBoot \/>/);
    // The open-ended label must not live in the page's own inline fallback any more.
    expect(src).not.toMatch(/INITIALIZING 3D GLOBE RADAR/);
  });
});
