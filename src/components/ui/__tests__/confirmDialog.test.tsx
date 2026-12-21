// @vitest-environment jsdom
// Row 249: the destructive controls confirm in the page, not through window.confirm. A native dialog is invisible to
// session replay, blocks the main thread while it is open, and is answered false without asking once a browser
// suppresses dialogs - so the control could read as dead and the press left no product event.
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import ConfirmDialog from "../ConfirmDialog";

afterEach(() => cleanup());

const base = { title: "Delete your account?", message: "This cannot be undone." };

describe("ConfirmDialog (row 249)", () => {
  it("renders an accessible dialog with the same words and one confirm step", () => {
    render(<ConfirmDialog open {...base} confirmLabel="Delete account" onConfirm={() => {}} onCancel={() => {}} />);
    const dialog = screen.getByRole("dialog");
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(dialog.textContent).toContain("Delete your account?");
    expect(dialog.textContent).toContain("This cannot be undone.");
    expect(screen.getByRole("button", { name: "Delete account" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
  });

  it("does not render when closed, so the page is unchanged until the reader presses the control", () => {
    render(<ConfirmDialog open={false} {...base} onConfirm={() => {}} onCancel={() => {}} />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("confirm runs the action, cancel does not", () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    render(<ConfirmDialog open {...base} confirmLabel="Delete" onConfirm={onConfirm} onCancel={onCancel} />);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("Escape and a backdrop press both cancel", () => {
    const onCancel = vi.fn();
    render(<ConfirmDialog open {...base} testId="dlg" onConfirm={() => {}} onCancel={onCancel} />);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId("dlg-backdrop"));
    expect(onCancel).toHaveBeenCalledTimes(2);
  });

  it("a busy action cannot be fired twice from the dialog", () => {
    const onConfirm = vi.fn();
    render(<ConfirmDialog open busy {...base} onConfirm={onConfirm} onCancel={() => {}} />);
    const confirm = screen.getByRole("button", { name: "Working..." }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.click(confirm);
    expect(onConfirm).not.toHaveBeenCalled();
  });
});
