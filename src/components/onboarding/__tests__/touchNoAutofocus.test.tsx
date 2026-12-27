// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import JobFunctionBottomSheet from "../JobFunctionBottomSheet";
import CountryPickerModal from "../CountryPickerModal";

const setPointer = (coarse: boolean) => {
  (window as any).matchMedia = (q: string) => ({ matches: coarse && q.includes("coarse"), media: q });
};
afterEach(() => { cleanup(); delete (window as any).matchMedia; vi.useRealTimers(); });

const open = async (el: React.ReactElement) => {
  vi.useFakeTimers();
  render(el);
  await act(async () => { vi.advanceTimersByTime(200); });
};

describe("onboarding pickers: no autofocus on touch", () => {
  it("JobFunctionBottomSheet: touch keeps focus on the dialog box, not the search input", async () => {
    setPointer(true);
    await open(<JobFunctionBottomSheet isOpen onClose={() => {}} selectedRoles={[]} onToggleRole={() => {}} />);
    const input = document.querySelector('input[type="search"], input[type="text"]') as HTMLInputElement;
    expect(input).toBeTruthy();
    expect(document.activeElement).not.toBe(input);
    expect(document.activeElement?.closest('[role="dialog"]')).toBeTruthy();
  });
  it("JobFunctionBottomSheet: desktop still focuses the search input", async () => {
    setPointer(false);
    await open(<JobFunctionBottomSheet isOpen onClose={() => {}} selectedRoles={[]} onToggleRole={() => {}} />);
    const input = document.querySelector('input[type="search"], input[type="text"]') as HTMLInputElement;
    expect(document.activeElement).toBe(input);
  });
  it("CountryPickerModal: touch keeps focus on the dialog box, not the search input", async () => {
    setPointer(true);
    await open(<CountryPickerModal isOpen onClose={() => {}} selectedCountry="IN" onSelectCountry={() => {}} />);
    const input = document.querySelector("input") as HTMLInputElement;
    expect(input).toBeTruthy();
    expect(document.activeElement).not.toBe(input);
    expect(document.activeElement?.closest('[role="dialog"]')).toBeTruthy();
  });
  it("CountryPickerModal: desktop still focuses the search input", async () => {
    setPointer(false);
    await open(<CountryPickerModal isOpen onClose={() => {}} selectedCountry="IN" onSelectCountry={() => {}} />);
    expect(document.activeElement).toBe(document.querySelector("input"));
  });
});
