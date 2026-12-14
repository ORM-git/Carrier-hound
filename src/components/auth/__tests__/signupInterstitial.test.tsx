// @vitest-environment jsdom
// Owner, 14 Dec: a sign-up attempt from the landing's sign-in shows one more step - View Demo or Sign up.
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import SignupInterstitial from "../SignupInterstitial";

afterEach(cleanup);

function setup(open = true) {
  const onClose = vi.fn();
  const onViewDemo = vi.fn();
  const onSignup = vi.fn();
  render(<SignupInterstitial open={open} onClose={onClose} onViewDemo={onViewDemo} onSignup={onSignup} />);
  return { onClose, onViewDemo, onSignup };
}

describe("the sign-up step", () => {
  it("is not there until it is opened", () => {
    setup(false);
    expect(screen.queryByTestId("signup-interstitial")).toBeNull();
  });

  it("offers exactly the two outcomes he named", () => {
    setup();
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.getByTestId("signup-interstitial-demo").textContent).toContain("View demo");
    expect(screen.getByTestId("signup-interstitial-signup").textContent).toContain("Sign up");
  });

  it("sends View Demo to the funnel and Sign up to the form", () => {
    const { onViewDemo, onSignup, onClose } = setup();
    fireEvent.click(screen.getByTestId("signup-interstitial-demo"));
    expect(onViewDemo).toHaveBeenCalledTimes(1);
    expect(onSignup).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("signup-interstitial-signup"));
    expect(onSignup).toHaveBeenCalledTimes(1);
  });

  it("can be dismissed without choosing either", () => {
    const { onClose, onViewDemo, onSignup } = setup();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onViewDemo).not.toHaveBeenCalled();
    expect(onSignup).not.toHaveBeenCalled();
  });

  // Card lane render, 14 Dec: on a phone there is no Escape, so the backdrop has to be a way out too.
  it("closes on a backdrop press, and not on a press inside the sheet", () => {
    const { onClose } = setup();
    fireEvent.mouseDown(screen.getByTestId("signup-interstitial"));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.mouseDown(screen.getByTestId("signup-interstitial-backdrop"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("keeps its last button clear of the phone's home indicator", () => {
    setup();
    expect(screen.getByTestId("signup-interstitial").className).toContain("safe-area-inset-bottom");
  });

  it("closes on Escape", () => {
    const { onClose } = setup();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
