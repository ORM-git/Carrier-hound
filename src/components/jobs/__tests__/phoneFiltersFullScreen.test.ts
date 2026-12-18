// @vitest-environment jsdom
import React from "react";
import { describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { readFileSync } from "node:fs";
import path from "node:path";
import PhoneVideoFilters from "../PhoneVideoFilters";
import type { JobFilterValues } from "../JobFilterBar";

// Owner decision (7 Dec): the phone Preference sheet is always full screen, and iOS must not zoom on focus.
// The whole sheet is phone-only (hidden from 640px up), so desktop is not affected.
const ROOT = path.resolve(__dirname, "..", "..", "..", "..");
const css = readFileSync(path.join(ROOT, "src/components/jobs/phone-video-filters.css"), "utf8");
const base: JobFilterValues = {
  location: "",
  category: "",
  level: "",
  jobType: "",
  workModel: "",
  datePosted: "",
  sort: "match",
  hidden: false,
  excludedTitles: [],
  includedCompanies: [],
  excludedCompanies: [],
};
const openSheet = () => {
  Element.prototype.scrollTo = vi.fn();
  // createElement, not JSX: this file is a .ts so the stylesheet assertions can stay plain Node.
  return render(
    React.createElement(PhoneVideoFilters, { isOpen: true, filters: base, onApply: () => {}, onClose: () => {} })
  );
};

const rule = (selector: string): string => {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = css.match(new RegExp(`(?:^|\\n)${esc}\\s*\\{([^}]*)\\}`));
  expect(m, `rule ${selector} not found`).not.toBeNull();
  return m![1];
};

describe("phone preference sheet is full screen", () => {
  it("root covers the viewport with a dvh height and no scroll chaining", () => {
    const r = rule(".cm-vf-root");
    expect(r).toMatch(/position:\s*fixed/);
    expect(r).toMatch(/top:\s*0/);
    expect(r).toMatch(/height:\s*100vh/);
    expect(r).toMatch(/height:\s*100dvh/);
    expect(r).toMatch(/overscroll-behavior:\s*none/);
  });
  it("root ignores inherited sibling margins (Tailwind space-y added 8px on live, shifting the sheet down)", () => {
    expect(rule(".cm-vf-root")).toMatch(/margin:\s*0\s*!important/);
  });
  it("panel fills the root: no 88dvh, no rounded top, safe-area bottom padding", () => {
    const r = rule(".cm-vf-panel");
    expect(r).not.toMatch(/88dvh/);
    expect(r).toMatch(/top:\s*0/);
    expect(r).toMatch(/bottom:\s*0/);
    expect(r).toMatch(/height:\s*100%/);
    expect(r).toMatch(/border-radius:\s*0/);
    expect(r).toMatch(/padding-bottom:\s*env\(safe-area-inset-bottom\)/);
    expect(r).toMatch(/animation:\s*cm-vf-rise/);
  });
  it("header clears the notch and stays pinned, so the Update button is always visible", () => {
    const r = rule(".cm-vf-header");
    expect(r).toMatch(/padding:\s*env\(safe-area-inset-top\)/);
    expect(r).toMatch(/min-height:\s*calc\(54px \+ env\(safe-area-inset-top\)\)/);
    expect(r).toMatch(/flex-shrink:\s*0/);
    expect(rule(".cm-vf-panel")).toMatch(/flex-direction:\s*column/);
    expect(rule(".cm-vf-scroll")).toMatch(/overflow-y:\s*auto/);
    // Asserted on what renders, not on the source. The markup moved into PreferenceFilterBody when the sheet's body
    // was extracted, and a grep of PhoneVideoFilters.tsx cannot follow it - it passed only until the file it read
    // stopped holding the button. This also ties the button to the header the CSS pins, which is what "always
    // visible" means here.
    const view = openSheet();
    const update = document.querySelector(".cm-vf-update");
    expect(update).toBeTruthy();
    expect(update!.textContent).toBe("Update");
    expect(update!.closest(".cm-vf-header")).toBeTruthy();
    view.unmount();
    cleanup();
  });
  it("desktop stays hidden and the backdrop and closing animations are kept", () => {
    expect(css).toMatch(/@media \(min-width: 640px\)\s*\{\s*\.cm-phone-job-filters\s*\{\s*display:\s*none/);
    expect(css).toMatch(/\.cm-vf-root\[data-state="closing"\] \.cm-vf-panel\s*\{[^}]*cm-vf-lower/);
    expect(css).toMatch(/\.cm-vf-root\[data-state="closing"\] \.cm-vf-backdrop/);
    expect(css).toMatch(/\.cm-vf-backdrop\s*\{[^}]*animation:\s*cm-vf-fade/);
  });
});

describe("iOS zoom: text controls in the phone sheet are 16px", () => {
  it("one rule sets 16px on every non-checkbox input, select and textarea in the sheet", () => {
    const m = css.match(/\.cm-vf-root input:not\(\[type="checkbox"\]\):not\(\[type="radio"\]\),\s*\.cm-vf-root select,\s*\.cm-vf-root textarea\s*\{([^}]*)\}/);
    expect(m).not.toBeNull();
    expect(m![1]).toMatch(/font-size:\s*16px/);
  });
  it("that rule comes after every other rule that sets a font on those controls", () => {
    const at = css.lastIndexOf('.cm-vf-root input:not([type="checkbox"])');
    expect(at).toBeGreaterThan(css.indexOf('.cm-vf-root select {'));
    expect(at).toBeGreaterThan(css.indexOf(".cm-vf-inline-add input {"));
  });
  it("pinch zoom stays available", () => {
    const layout = readFileSync(path.join(ROOT, "src/app/layout.tsx"), "utf8");
    const viewport = layout.split("export const viewport")[1]?.split("};")[0] ?? "";
    expect(viewport).not.toMatch(/maximumScale|userScalable/);
  });
});
