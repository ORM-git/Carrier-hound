import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * Measured on production, 19 Dec 2026: a toast sitting over "Continue to Jobs" ate the first click, and the browser
 * said so in its own words ("element was still obscured after 5s (covered by div#1.Toastify__toast...)"). The library
 * ships no pointer-events rule, so the fixed container and the toast body both take clicks. The fix lives in CSS, which
 * no component test can observe, so it is pinned here: the layer is transparent to the pointer and only the close
 * button is not.
 */
// Comments stripped first: a rule's selector text otherwise runs back to the previous `}`, so a comment sitting above
// the rule pollutes the first selector in its list and the exact-token match misses it.
const CSS = readFileSync(resolve(__dirname, "../../../app/globals.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

/**
 * The bodies of the rules whose selector list contains this selector as a whole token.
 *
 * Not a `\b`-anchored regex: a hyphen is a word boundary, so `\bToastify__toast\b` matches inside
 * ".Toastify__toast-container" and the container's rule then satisfied the body's assertion. That was a real false pass
 * in the first version of this test (review, 19 Dec): removing the body rule left all three green. The selector list is
 * split on commas and compared exactly, so each rule has to exist on its own.
 */
function ruleBodiesFor(selector: string): string[] {
  const bodies: string[] = [];
  for (const match of CSS.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    const selectors = match[1].split(",").map((part) => part.trim());
    if (selectors.includes(selector)) bodies.push(match[2]);
  }
  return bodies;
}

describe("a toast cannot swallow a click", () => {
  it("makes the toast container transparent to the pointer", () => {
    expect(ruleBodiesFor(".Toastify__toast-container").join("\n")).toContain("pointer-events: none");
  });

  it("makes the toast body transparent to the pointer", () => {
    // The body is what covered the button on production: the container alone would not have fixed it, which is why this
    // assertion has to be able to tell the two selectors apart.
    expect(ruleBodiesFor(".Toastify__toast").join("\n")).toContain("pointer-events: none");
  });

  it("keeps the close button clickable", () => {
    expect(ruleBodiesFor(".Toastify__toast .Toastify__close-button").join("\n")).toContain("pointer-events: auto");
  });
});
