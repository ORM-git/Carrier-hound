// @vitest-environment jsdom
/**
 * Radar's dock does not promise monitoring it cannot do.
 *
 * Live, 20 Dec 2026, build e4e215e25a0a, Pro account: the globe's dock carried a status pill reading "Watching for new
 * roles". Nothing ever wrote to its live region - `tkTxt` appeared in this markup and nowhere else in the app - so the
 * text was the template's own, and Radar has no watch, alert or notification control anywhere. A promise the page does
 * not keep is worse than no promise: the reader waits for alerts that were never going to arrive.
 *
 * The assertions read the DOCK as parsed HTML, not the markup constant as a string. The constant carries commentary -
 * including the note that records this removal and therefore names the phrase - so a cell that greps the whole string
 * cannot tell a comment from an element, and would fail again on the next note anyone writes. HTML comments are comment
 * nodes, not text, so a reader's dock is what this reads.
 */
import { describe, expect, it } from "vitest";
import { CM_GLOBE_MARKUP } from "../cmGlobe/markup";

const dock = () => {
  const parsed = new DOMParser().parseFromString(CM_GLOBE_MARKUP, "text/html");
  const element = parsed.querySelector(".dock");
  if (!element) throw new Error("no dock in the globe markup");
  return element as HTMLElement;
};

describe("the radar globe dock", () => {
  it("does not claim to be watching for new roles", () => {
    expect(dock().textContent || "").not.toContain("Watching for new roles");
    // The live region it lived in is gone with it: nothing else ever wrote to that id.
    expect(dock().querySelector("#tkTxt")).toBeNull();
  });

  it("keeps the controls the dock is actually for", () => {
    expect(dock().querySelector("#chips")).not.toBeNull();
    expect((dock().querySelector("#chips") as HTMLElement).getAttribute("aria-label")).toBe("Filter roles");
  });
});
