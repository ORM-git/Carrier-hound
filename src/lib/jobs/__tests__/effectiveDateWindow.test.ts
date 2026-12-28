/**
 * Row 205: the Date posted control reads "Any time" while a saved window still filters the feed.
 *
 * The request carries the stricter of the bar's window and the reader's saved one (`service.ts:828`), so the Current
 * filters panel - which was built from the bar's own value - said nothing while the list was filtered. The reader could
 * not see the window and could not take it off from the jobs screen.
 */
import { describe, expect, it } from "vitest";
import { effectiveDateWindow } from "@/lib/jobs/dateWindowSave";

describe("effectiveDateWindow", () => {
  it("names the bar's window when there is no saved one", () => {
    expect(effectiveDateWindow("7d", null)).toEqual({ window: "7d", fromSaved: false });
  });

  it("names the saved window while the session has expressed nothing", () => {
    // The row itself: the reader's preferences hold Past 3 days and the session has said nothing yet - "" is not a
    // statement, it is the state before the reader touches the control. This is the guard on the card that made
    // "Any time" explicit: the default must survive it.
    expect(effectiveDateWindow("", "3d")).toEqual({ window: "3d", fromSaved: true });
    expect(effectiveDateWindow(null, "3d")).toEqual({ window: "3d", fromSaved: true });
  });

  it("names nothing once the reader has asked for no window", () => {
    // Owner, 20 Dec 2026 (via main): the saved window is a default, never an override, and "Any time" is a session
    // choice. Before this, this line returned { window: "3d", fromSaved: true } - the saved window outliving the
    // reader's most explicit statement - and that is the assertion this card amends.
    expect(effectiveDateWindow("all", "3d")).toEqual({ window: "", fromSaved: false });
    expect(effectiveDateWindow("any", "3d")).toEqual({ window: "", fromSaved: false });
  });

  it("names the stricter of the two, because that is the one the request applies", () => {
    expect(effectiveDateWindow("7d", "3d")).toEqual({ window: "3d", fromSaved: true });
    expect(effectiveDateWindow("24h", "3d")).toEqual({ window: "24h", fromSaved: false });
  });

  it("names nothing when neither side has a window", () => {
    expect(effectiveDateWindow("all", null)).toEqual({ window: "", fromSaved: false });
  });
});
