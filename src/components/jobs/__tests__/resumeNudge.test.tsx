// @vitest-environment jsdom
import React from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import ResumeNudge from "../ResumeNudge";

describe("feed resume prompt", () => {
  it("is a prompt, not a block: it says what a resume adds and links to the upload step", () => {
    render(<ResumeNudge />);
    const nudge = screen.getByTestId("resume-nudge");
    expect(nudge.getAttribute("role")).toBe("status");
    expect(nudge.textContent).toMatch(/Add your resume/);
    expect(screen.getByTestId("resume-nudge-cta").getAttribute("href")).toBe("/onboarding?mode=edit");
    // No overlay or dialog: the feed behind it stays usable.
    expect(document.querySelector("[role=dialog]")).toBeNull();
  });

  it("can be dismissed for the session", () => {
    const onDismiss = vi.fn();
    render(<ResumeNudge onDismiss={onDismiss} />);
    fireEvent.click(screen.getByTestId("resume-nudge-dismiss"));
    expect(onDismiss).toHaveBeenCalledTimes(1);
    cleanup();
  });
});
