// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { PreferenceLockedField } from "../PreferenceFilterBody";

/**
 * Live walk, 18 Dec 2026, /demo at 390: the sheet's sentence says "Filters are part of Career Monke Pro. Tap any of
 * them to see the plans", and only the small Pro pill inside the row was a button - tapping the row's own label did
 * nothing. The label and the pill are one control now.
 */
afterEach(cleanup);

describe("a locked filter row", () => {
  it("is one control: the label is inside the button, not beside it", () => {
    render(<PreferenceLockedField label="Job type" onLockedFilterTap={vi.fn()} />);
    const button = screen.getByRole("button", { name: "Job type: Pro feature" });
    expect(button.textContent).toContain("Job type");
    expect(button.textContent).toContain("Pro");
    expect(button.querySelector(".cm-vf-label")?.textContent).toBe("Job type");
  });

  it("opens the plans when the reader taps the label itself", () => {
    const onTap = vi.fn();
    render(<PreferenceLockedField label="Job type" onLockedFilterTap={onTap} />);
    fireEvent.click(screen.getByText("Job type"));
    expect(onTap).toHaveBeenCalledWith("Job type");
  });

  it("keeps a 44px tap target for the whole row", () => {
    render(<PreferenceLockedField label="Work model" onLockedFilterTap={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Work model: Pro feature" }).className).toContain("min-h-[44px]");
  });
});
