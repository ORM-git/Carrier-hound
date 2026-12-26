/**
 * Row 205: the Date posted control reads "Any time" while a saved window still filters the feed.
 *
 * The request carries the stricter of the bar's window and the reader's saved one (`service.ts:828`), so the Current
 * filters panel - which was built from the bar's own value - said nothing while the list was filtered. The reader could
 * not see the window and could not take it off from the jobs screen.
 */
import { describe, expect, it } from "vitest";
import { effectiveDateWindow } from "@/lib/jobs/dateWindowSave";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

describe("effectiveDateWindow", () => {
  it("names the bar's window when there is no saved one", () => {
    expect(effectiveDateWindow("7d", null)).toEqual({ window: "7d", fromSaved: false });
  });

  it("names the saved window when the bar says Any time", () => {
    // The row itself: the reader's preferences hold Past 3 days and the bar reads Any time.
    expect(effectiveDateWindow("all", "3d")).toEqual({ window: "3d", fromSaved: true });
    expect(effectiveDateWindow("", "3d")).toEqual({ window: "3d", fromSaved: true });
  });

  it("names the stricter of the two, because that is the one the request applies", () => {
    expect(effectiveDateWindow("7d", "3d")).toEqual({ window: "3d", fromSaved: true });
    expect(effectiveDateWindow("24h", "3d")).toEqual({ window: "24h", fromSaved: false });
  });

  it("names nothing when neither side has a window", () => {
    expect(effectiveDateWindow("all", null)).toEqual({ window: "", fromSaved: false });
  });
});

describe("the jobs page names that window and can clear it", () => {
  const PAGE = readFileSync(resolve(__dirname, "../../../app/jobs/page.tsx"), "utf8");

  it("builds the Posted row from the applied window, not from the bar's own value", () => {
    expect(PAGE).toContain("effectiveDateWindow(");
    expect(PAGE).toContain("value: appliedDateWindow.window ? filterValueLabel(DATE_POSTED_FILTER_LABELS, appliedDateWindow.window) : \"\"");
    // The saved half is removable, through the same handler the bar's "Any time" uses.
    expect(PAGE).toContain("onRemove: appliedDateWindow.fromSaved ? () => handleChange({ datePosted: \"all\" }) : undefined");
  });
});
