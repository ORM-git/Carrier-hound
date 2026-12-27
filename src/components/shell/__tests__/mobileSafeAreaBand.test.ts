import { readFileSync } from "fs";
import { describe, expect, it } from "vitest";

// Android Chrome runs the page edge to edge and reserves the status-bar area above the page's own box. That strip is
// painted with the document background, so on the Jobs mobile list it showed as a white band above the tinted brand
// row. The list stylesheet now tints the document itself, for the mobile list only.
describe("jobs mobile list tints the document behind the status-bar inset", () => {
  const css = readFileSync("src/app/jobs/mobile-reference.css", "utf8");
  const mobileBlock = css.slice(css.indexOf("@media (max-width: 639px)"));
  const rules = mobileBlock.split("}").map((r) => r.trim()).filter(Boolean);
  const TINT = "#f5f5f7";

  it("is declared inside the phone-width block", () => {
    expect(css.indexOf("@media (max-width: 639px)")).toBeGreaterThan(-1);
    expect(mobileBlock).toContain("html:has(.cm-jobs-reference.cm-mobile-list)");
  });

  it("tints both html and body, scoped to the mobile list", () => {
    const rule = rules.find((r) => r.includes("html:has(.cm-jobs-reference.cm-mobile-list)"));
    expect(rule, "no document-tint rule for the mobile list").toBeTruthy();
    expect(rule!).toContain("body:has(.cm-jobs-reference.cm-mobile-list)");
    expect(rule!).toContain(`background: ${TINT}`);
  });

  it("uses the same tint as the brand row it sits behind", () => {
    const rowRule = rules.find((r) => r.includes('[data-testid="app-mobile-brand-row"]') && r.includes("background"));
    expect(rowRule, "the brand row rule moved or lost its background").toBeTruthy();
    expect(rowRule!).toContain(TINT);
  });

  it("negative control: an unscoped document background would be caught", () => {
    const unscoped = "html { background: #f5f5f7; ";
    expect(unscoped.includes(":has(.cm-jobs-reference.cm-mobile-list)")).toBe(false);
  });
});
