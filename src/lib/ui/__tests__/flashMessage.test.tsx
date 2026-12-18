// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import React from "react";
import { consumeFlashMessage, setFlashMessage } from "../flashMessage";
import FlashMessage from "@/components/ui/FlashMessage";

/**
 * Review, 18 Dec 2026: the deletion outcomes were distinguished correctly and then the exit discarded the distinction -
 * the toast died with the document that hardNavigate replaced. The sentence is carried in sessionStorage now, shown once
 * on the page the reader lands on, and cleared on read so a refresh does not repeat it.
 */
beforeEach(() => sessionStorage.clear());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("a sentence that outlives the exit", () => {
  it("survives a document replace and is cleared once it has been read", () => {
    setFlashMessage("We couldn't confirm the deletion. If your account is gone, signing in again will say so.");
    // A document replace keeps sessionStorage; reading it is what the landing page does on mount.
    expect(consumeFlashMessage()).toContain("couldn't confirm the deletion");
    // Cleared on read: a refresh must not repeat it.
    expect(consumeFlashMessage()).toBeNull();
  });

  it("renders nothing when no sentence was queued", () => {
    render(<FlashMessage />);
    expect(screen.queryByTestId("cm-flash-message")).toBeNull();
  });

  it("shows the queued sentence once on the landing page", () => {
    setFlashMessage("Your account and all personal data have been permanently deleted.");
    render(<FlashMessage />);
    expect(screen.getByTestId("cm-flash-message").textContent).toContain("permanently deleted");
    // A second mount in the same tab must not show it again.
    cleanup();
    render(<FlashMessage />);
    expect(screen.queryByTestId("cm-flash-message")).toBeNull();
  });

  it("can be dismissed, and the dismissal does not bring it back", () => {
    setFlashMessage("Deleted.");
    render(<FlashMessage />);
    act(() => screen.getByRole("button", { name: "Dismiss message" }).click());
    expect(screen.queryByTestId("cm-flash-message")).toBeNull();
    expect(consumeFlashMessage()).toBeNull();
  });

  it("does not throw when storage is blocked", () => {
    const original = Object.getOwnPropertyDescriptor(window, "sessionStorage");
    Object.defineProperty(window, "sessionStorage", { configurable: true, get: () => { throw new Error("blocked"); } });
    try {
      expect(() => setFlashMessage("x")).not.toThrow();
      expect(consumeFlashMessage()).toBeNull();
    } finally {
      if (original) Object.defineProperty(window, "sessionStorage", original);
    }
  });

  it("does not throw, and does not stop the exit, when setItem itself throws", () => {
    // The blocked-storage case above blocks the accessor, so store() returns null and setItem is never called. Safari in
    // private mode and a full quota both fail the other way: the accessor works and setItem throws. This guard sits
    // between queuing a sentence and a hardNavigate, so the thing worth pinning is that the exit still happens.
    const throwing = {
      getItem: () => null,
      setItem: () => { throw new Error("QuotaExceededError: exceeded the quota"); },
      removeItem: () => {},
      clear: () => {},
      key: () => null,
      length: 0,
    } as unknown as Storage;
    const original = Object.getOwnPropertyDescriptor(window, "sessionStorage");
    Object.defineProperty(window, "sessionStorage", { configurable: true, get: () => throwing });
    try {
      const exit = vi.fn();
      expect(() => {
        setFlashMessage("We couldn't confirm the deletion. If your account is gone, signing in again will say so.");
        exit();
      }).not.toThrow();
      expect(exit).toHaveBeenCalledTimes(1);
      expect(consumeFlashMessage()).toBeNull();
    } finally {
      if (original) Object.defineProperty(window, "sessionStorage", original);
    }
  });
});
