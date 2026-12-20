/**
 * Radar's dock does not promise monitoring it cannot do.
 *
 * Live, 20 Dec 2026, build e4e215e25a0a, Pro account: the globe's dock carried a status pill reading "Watching for new
 * roles". Nothing ever wrote to its live region - `tkTxt` appears in this markup and nowhere else in the app - so the
 * text was the template's own, and Radar has no watch, alert or notification control anywhere. A promise the page does
 * not keep is worse than no promise: the reader waits for alerts that were never going to arrive.
 */
import { describe, expect, it } from "vitest";
import { CM_GLOBE_MARKUP } from "../cmGlobe/markup";

describe("the radar globe dock", () => {
  it("does not claim to be watching for new roles", () => {
    expect(CM_GLOBE_MARKUP).not.toContain("Watching for new roles");
    // The live region it lived in is gone with it: nothing else ever wrote to that id.
    expect(CM_GLOBE_MARKUP).not.toContain("tkTxt");
  });

  it("keeps the controls the dock is actually for", () => {
    expect(CM_GLOBE_MARKUP).toContain('id="chips"');
    expect(CM_GLOBE_MARKUP).toContain('class="dock"');
  });
});
