// @vitest-environment jsdom
// Owner report 17 Dec, from the /jobs stacking photo: the account menu had no keyboard dismissal at all.
// The backdrop handled a click outside, but nothing handled Escape, so a menu opened from the avatar could
// only be closed with the mouse. Every other popover in the shell already closes on Escape.
// Delete the keydown listener in AccountMenu and the first case here goes red.
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("next/link", () => ({
  default: ({ href, children, ...p }: any) => (
    <a href={href} {...p}>
      {children}
    </a>
  ),
}));

import AccountMenu from "@/components/shell/AccountMenu";

const user = { id: "u1", email: "fixture@example.invalid" } as any;

const renderMenu = () =>
  render(
    <AccountMenu
      user={user}
      pathname="/jobs"
      onSignOut={() => {}}
      trigger={({ open, toggle }) => (
        <button type="button" onClick={toggle} aria-label="User avatar menu" aria-expanded={open}>
          A
        </button>
      )}
    />
  );

afterEach(cleanup);

describe("the account menu closes on Escape", () => {
  it("closes when Escape is pressed while it is open", () => {
    renderMenu();
    fireEvent.click(screen.getByLabelText("User avatar menu"));
    expect(screen.getByTestId("avatar-menu-dropdown")).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByTestId("avatar-menu-dropdown")).toBeNull();
  });

  it("puts focus back on the trigger, so the keyboard is where it started", () => {
    renderMenu();
    const trigger = screen.getByLabelText("User avatar menu");
    fireEvent.click(trigger);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(document.activeElement).toBe(trigger);
  });

  it("does nothing when the menu is closed", () => {
    renderMenu();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByTestId("avatar-menu-dropdown")).toBeNull();
  });
});
